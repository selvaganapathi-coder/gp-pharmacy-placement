import { cachedJson, type D1UserRow, randomId } from "./auth";

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}

export interface D1Db {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<unknown[]>;
}

async function runBatched(db: D1Db, stmts: D1PreparedStatement[], chunkSize = 50): Promise<void> {
  for (let i = 0; i < stmts.length; i += chunkSize) {
    await db.batch(stmts.slice(i, i + chunkSize));
  }
}

const PROCTOR_THRESHOLDS = {
  tabSwitch: 3,
  fullscreenExit: 3,
  windowBlur: 5,
  copyAttempt: 3,
  ipChange: 1,
};

function clientIp(req: Request): string | null {
  return (
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    null
  );
}

function clientUa(req: Request): string | null {
  const ua = (req.headers.get("user-agent") || "").trim();
  return ua ? ua.slice(0, 220) : null;
}

type ProctorEventEntry = { at: string; event: string; ip?: string | null; detail?: string | null };

function parseProctorEvents(raw: unknown): ProctorEventEntry[] {
  if (!raw || typeof raw !== "string") return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function appendProctorEvent(raw: unknown, entry: Omit<ProctorEventEntry, "at">): string {
  const list = parseProctorEvents(raw);
  list.push({ at: new Date().toISOString(), ...entry });
  if (list.length > 50) list.splice(0, list.length - 50);
  return JSON.stringify(list);
}

function shouldFlagProctor(c: {
  tabSwitchCount: number;
  fullscreenExitCount: number;
  windowBlurCount: number;
  copyAttemptCount: number;
  ipChangeCount: number;
}): boolean {
  return (
    c.tabSwitchCount >= PROCTOR_THRESHOLDS.tabSwitch ||
    c.fullscreenExitCount >= PROCTOR_THRESHOLDS.fullscreenExit ||
    c.windowBlurCount >= PROCTOR_THRESHOLDS.windowBlur ||
    c.copyAttemptCount >= PROCTOR_THRESHOLDS.copyAttempt ||
    c.ipChangeCount >= PROCTOR_THRESHOLDS.ipChange
  );
}

function isTimeExpired(iso: unknown, nowMs = Date.now()): boolean {
  if (!iso) return false;
  const ms = new Date(String(iso)).getTime();
  return Number.isFinite(ms) && ms <= nowMs;
}

async function autoSubmitExpiredAttempts(
  db: D1Db,
  testId: string,
  availableUntil: string | null | undefined
): Promise<void> {
  const nowMs = Date.now();
  const windowClosed = isTimeExpired(availableUntil, nowMs);
  const inProg = await db
    .prepare(`SELECT id, endsAt FROM TestAttempt WHERE testId = ? AND status = 'IN_PROGRESS'`)
    .bind(testId)
    .all<{ id: string; endsAt: string | null }>();

  const expired = inProg.results.filter((a) => windowClosed || isTimeExpired(a.endsAt, nowMs));
  if (expired.length === 0) return;

  const qRows = await db
    .prepare(`SELECT id, marks FROM Question WHERE testId = ?`)
    .bind(testId)
    .all<{ id: string; marks: number }>();
  let totalMarks = 0;
  const marksByQ = new Map<string, number>();
  for (const q of qRows.results) {
    const m = Number(q.marks ?? 1);
    totalMarks += m;
    marksByQ.set(q.id, m);
  }

  const placeholders = expired.map(() => "?").join(",");
  const ansRows = await db
    .prepare(
      `SELECT sa.attemptId, sa.questionId, o.isCorrect
       FROM StudentAnswer sa
       LEFT JOIN Option o ON o.id = sa.optionId
       WHERE sa.attemptId IN (${placeholders})`
    )
    .bind(...expired.map((a) => a.id))
    .all<{ attemptId: string; questionId: string; isCorrect: number | null }>();

  const correctByAttempt = new Map<string, Set<string>>();
  for (const r of ansRows.results) {
    if (r.isCorrect === 1) {
      const set = correctByAttempt.get(r.attemptId) ?? new Set<string>();
      set.add(r.questionId);
      correctByAttempt.set(r.attemptId, set);
    }
  }

  const stmts: D1PreparedStatement[] = [];
  for (const a of expired) {
    const corr = correctByAttempt.get(a.id);
    let score = 0;
    if (corr) {
      for (const qid of corr) score += marksByQ.get(qid) ?? 1;
    }
    const percentage = totalMarks > 0 ? Math.round((score / totalMarks) * 10000) / 100 : 0;
    stmts.push(
      db
        .prepare(
          `UPDATE TestAttempt
           SET status = 'AUTO_SUBMITTED',
               submittedAt = COALESCE(endsAt, CURRENT_TIMESTAMP),
               endedAt = CURRENT_TIMESTAMP,
               openLock = NULL,
               score = ?,
               percentage = ?
           WHERE id = ? AND status = 'IN_PROGRESS'`
        )
        .bind(Math.round(score), percentage, a.id)
    );
  }
  if (stmts.length) await runBatched(db, stmts);
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}

export function isStaffOrAdmin(role: string): boolean {
  return role === "ADMIN" || role === "SUPER_ADMIN" || role === "STAFF" || role === "FACULTY";
}

function batchYearOf(level: number | null | undefined): number | null {
  if (level == null || !Number.isFinite(level)) return null;
  if (level >= 2000 && level <= 2100) return level;
  if (level >= 1 && level <= 12) {
    const now = new Date();
    const admissionYear = now.getMonth() >= 5 ? now.getFullYear() : now.getFullYear() - 1;
    return admissionYear - (level - 1);
  }
  return null;
}

function testTargetsStudent(
  test: { program?: unknown; levelType?: unknown; level?: unknown; section?: unknown },
  student: D1UserRow
): boolean {
  const testProgram = test.program ? String(test.program).trim().toUpperCase() : "";
  if (!testProgram) return true; // All students
  const stuProgram = student.program ? String(student.program).trim().toUpperCase() : "";
  if (!stuProgram || testProgram !== stuProgram) return false;

  const testSec = test.section ? String(test.section).trim().toUpperCase() : "";
  const stuSec = student.section ? String(student.section).trim().toUpperCase() : "";

  const testLevel = test.level != null && test.level !== "" ? Number(test.level) : null;
  if (testLevel == null || !test.levelType) {
    if (testSec && testSec !== stuSec) return false;
    return true;
  }

  if (student.level == null) return false;
  const testBatch = batchYearOf(testLevel);
  const stuBatch = batchYearOf(Number(student.level));
  if (testBatch != null && stuBatch != null) {
    if (testBatch !== stuBatch) return false;
  } else if (testLevel !== Number(student.level)) {
    return false;
  }

  if (testSec && testSec !== stuSec) return false;
  return true;
}

export async function handlePhase2Routes(
  request: Request,
  pathname: string,
  db: D1Db,
  user: D1UserRow
): Promise<Response | null> {
  const method = request.method;
  const url = new URL(request.url);

  // --- Admin / Staff Tests List ---
  if ((pathname === "/api/admin/tests" || pathname === "/api/staff/tests") && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const pageParam = Number(url.searchParams.get("page") ?? 0);
    const limitParam = Number(url.searchParams.get("limit") ?? 0);
    const limit = limitParam > 0 ? Math.min(200, limitParam) : 100;
    const page = pageParam > 0 ? pageParam : 1;
    const offset = (page - 1) * limit;

    const [rows, countRow] = await Promise.all([
      db
        .prepare(
          `SELECT t.*,
                  u.name AS createdByName,
                  u.email AS createdByEmail,
                  (SELECT COUNT(*) FROM Question q WHERE q.testId = t.id) AS questionCount,
                  (SELECT COUNT(*) FROM TestAttempt a WHERE a.testId = t.id) AS attemptCount
           FROM Test t
           LEFT JOIN User u ON u.id = t.createdById
           ORDER BY t.createdAt DESC
           LIMIT ? OFFSET ?`
        )
        .bind(limit, offset)
        .all<Record<string, unknown>>(),
      db.prepare(`SELECT COUNT(*) AS c FROM Test`).first<{ c: number }>(),
    ]);
    const total = Number(countRow?.c ?? 0);

    const tests = rows.results.map((r) => ({
      ...r,
      isPublished: Boolean(r.isPublished),
      resultsPublished: Boolean(r.resultsPublished),
      allowRetake: Boolean(r.allowRetake),
      negativeMarking: Boolean(r.negativeMarking),
      _count: {
        questions: Number(r.questionCount ?? 0),
        attempts: Number(r.attemptCount ?? 0),
      },
      createdBy: r.createdByEmail
        ? { name: String(r.createdByName ?? ""), email: String(r.createdByEmail) }
        : undefined,
    }));
    return json({
      tests,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  }

  // --- Create Test (Admin / Staff) ---
  if ((pathname === "/api/admin/tests" || pathname === "/api/staff/tests") && method === "POST") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const body = await readJson<Record<string, unknown>>(request);
    const title = String(body.title ?? "").trim();
    if (!title) return json({ error: "Title is required." }, 400);

    const testId = randomId();
    const questions = Array.isArray(body.questions) ? (body.questions as Record<string, unknown>[]) : [];
    const durationMin = Math.max(1, Number(body.durationMin ?? 30));
    const questionTimeSec =
      body.questionTimeSec != null && Number(body.questionTimeSec) > 0
        ? Math.round(Number(body.questionTimeSec))
        : null;
    const totalMarks = questions.reduce((s, q) => s + Number(q.marks ?? 1), 0) || Number(body.maxScore ?? 100);

    await db
      .prepare(
        `INSERT INTO Test (id, title, description, durationMin, questionTimeSec, passPercentage, negativeMarking, maxAttempts, totalMarks, isPublished, resultsPublished, allowRetake, availableFrom, availableUntil, program, levelType, level, section, assessmentType, maxScore, createdById, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
      )
      .bind(
        testId,
        title,
        body.description ?? null,
        durationMin,
        questionTimeSec,
        body.passPercentage ?? null,
        body.negativeMarking ? 1 : 0,
        body.maxAttempts ?? 1,
        totalMarks,
        body.allowRetake ? 1 : 0,
        body.availableFrom ?? null,
        body.availableUntil ?? null,
        body.program ?? null,
        body.levelType ?? null,
        body.level ?? null,
        body.section ?? null,
        String(body.assessmentType ?? "APTITUDE"),
        Number(body.maxScore ?? totalMarks),
        user.id
      )
      .run();

    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i]!;
      const qId = randomId();
      const timeLimitSec =
        q.timeLimitSec != null && Number(q.timeLimitSec) > 0 ? Math.round(Number(q.timeLimitSec)) : null;
      stmts.push(
        db
          .prepare(
            `INSERT INTO Question (id, testId, prompt, questionType, topic, difficulty, marks, timeLimitSec, explanation, "order", createdAt, updatedAt)
             VALUES (?, ?, ?, 'SINGLE_MCQ', ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
          )
          .bind(
            qId,
            testId,
            String(q.prompt ?? ""),
            q.topic ?? null,
            q.difficulty ?? null,
            Number(q.marks ?? 1),
            timeLimitSec,
            q.explanation ?? null,
            i + 1
          )
      );

      const opts = Array.isArray(q.options) ? (q.options as unknown[]) : [];
      const correctIdx = Number(q.correctIndex ?? 0);
      for (let oi = 0; oi < opts.length; oi++) {
        const rawOpt = opts[oi];
        const text = typeof rawOpt === "string" ? rawOpt : String((rawOpt as { text?: string })?.text ?? "");
        const isCorrect =
          typeof rawOpt === "object" && rawOpt !== null && "isCorrect" in rawOpt
            ? Boolean((rawOpt as { isCorrect?: boolean }).isCorrect)
            : oi === correctIdx;
        stmts.push(
          db
            .prepare(`INSERT INTO Option (id, questionId, text, isCorrect) VALUES (?, ?, ?, ?)`)
            .bind(randomId(), qId, text, isCorrect ? 1 : 0)
        );
      }
    }
    if (stmts.length) await runBatched(db, stmts);

    return json({ test: { id: testId, title, isPublished: false, _count: { questions: questions.length, attempts: 0 } } }, 201);
  }

  // --- Bulk Publish Results ---
  if ((pathname === "/api/staff/tests/publish-results-bulk" || pathname === "/api/admin/tests/publish-results-bulk") && method === "POST") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const body = await readJson<{ testIds?: string[]; resultsPublished?: boolean }>(request);
    const ids = Array.isArray(body.testIds) ? body.testIds : [];
    const val = body.resultsPublished === false ? 0 : 1;
    let updated = 0;
    for (const id of ids) {
      await db
        .prepare(`UPDATE Test SET resultsPublished = ?, resultsPublishedAt = CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP ELSE NULL END WHERE id = ?`)
        .bind(val, val, id)
        .run();
      updated++;
    }
    return json({ ok: true, updated });
  }

  // --- Live Tracking (Admin / Staff) ---
  const liveStudentMatch = pathname.match(/^\/api\/(?:admin|staff)\/tests\/([^/]+)\/live\/students\/([^/]+)$/);
  if (liveStudentMatch && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const testId = liveStudentMatch[1]!;
    const studentId = liveStudentMatch[2]!;
    const test = await db.prepare(`SELECT id, title, durationMin, questionTimeSec, availableUntil FROM Test WHERE id = ? LIMIT 1`).bind(testId).first<Record<string, unknown>>();
    if (!test) return json({ error: "Test not found" }, 404);
    await autoSubmitExpiredAttempts(db, testId, test.availableUntil as string | null);
    const student = await db
      .prepare(`SELECT id, name, email, rollNo, program, level, section FROM User WHERE id = ? LIMIT 1`)
      .bind(studentId)
      .first<Record<string, unknown>>();
    if (!student) return json({ error: "Student not found" }, 404);

    const attempt = await db
      .prepare(`SELECT * FROM TestAttempt WHERE testId = ? AND userId = ? ORDER BY attemptNumber DESC LIMIT 1`)
      .bind(testId, studentId)
      .first<Record<string, unknown>>();

    const qRows = await db
      .prepare(`SELECT id, "order", prompt, topic, marks, timeLimitSec FROM Question WHERE testId = ? ORDER BY "order" ASC`)
      .bind(testId)
      .all<Record<string, unknown>>();

    const answeredByQ = new Map<string, string>();
    if (attempt) {
      const ansRows = await db
        .prepare(`SELECT questionId, optionId FROM StudentAnswer WHERE attemptId = ? AND optionId IS NOT NULL`)
        .bind(attempt.id)
        .all<{ questionId: string; optionId: string }>();
      for (const a of ansRows.results) answeredByQ.set(a.questionId, a.optionId);
    }

    const allOptRows = await db
      .prepare(
        `SELECT o.id, o.questionId, o.text, o.isCorrect
         FROM Option o
         JOIN Question q ON q.id = o.questionId
         WHERE q.testId = ?`
      )
      .bind(testId)
      .all<{ id: string; questionId: string; text: string; isCorrect: number }>();
    const optsByQ = new Map<string, { id: string; text: string; isCorrect: number }[]>();
    for (const o of allOptRows.results) {
      const list = optsByQ.get(o.questionId) ?? [];
      list.push({ id: o.id, text: o.text, isCorrect: o.isCorrect });
      optsByQ.set(o.questionId, list);
    }

    const questions = [];
    for (const q of qRows.results) {
      const qid = String(q.id);
      const selectedOptionId = answeredByQ.get(qid) ?? null;
      const optList = optsByQ.get(qid) ?? [];
      const selectedOpt = selectedOptionId
        ? optList.find((o) => o.id === selectedOptionId) ?? null
        : null;
      const correctOpt = optList.find((o) => o.isCorrect === 1) ?? null;
      questions.push({
        id: qid,
        order: Number(q.order ?? 0),
        prompt: String(q.prompt ?? ""),
        topic: (q.topic as string | null) ?? null,
        marks: Number(q.marks ?? 1),
        timeLimitSec: q.timeLimitSec != null ? Number(q.timeLimitSec) : null,
        completed: selectedOptionId !== null,
        selectedOptionId,
        selectedOptionText: selectedOpt?.text ?? null,
        correctOptionText: correctOpt?.text ?? null,
        isCorrect: selectedOpt ? selectedOpt.isCorrect === 1 : null,
        options: optList.map((o) => ({
          id: o.id,
          text: o.text,
          isCorrect: o.isCorrect === 1,
          selected: o.id === selectedOptionId,
        })),
      });
    }
    const answeredCount = questions.filter((q) => q.completed).length;

    return json({
      test: {
        ...test,
        examEnded: isTimeExpired(test.availableUntil),
      },
      student,
      attempt: attempt
        ? {
            id: attempt.id,
            status: attempt.status,
            startedAt: attempt.startedAt,
            endsAt: attempt.endsAt,
            submittedAt: attempt.submittedAt,
            tabSwitchCount: Number(attempt.tabSwitchCount ?? 0),
            fullscreenExitCount: Number(attempt.fullscreenExitCount ?? 0),
            windowBlurCount: Number(attempt.windowBlurCount ?? 0),
            copyAttemptCount: Number(attempt.copyAttemptCount ?? 0),
            ipChangeCount: Number(attempt.ipChangeCount ?? 0),
            startIp: (attempt.startIp as string | null) ?? null,
            lastIp: (attempt.lastIp as string | null) ?? null,
            userAgent: (attempt.userAgent as string | null) ?? null,
            proctorFlagged: Boolean(attempt.proctorFlagged),
            proctorEvents: parseProctorEvents(attempt.proctorEvents),
          }
        : null,
      summary: {
        answeredCount,
        unansweredCount: questions.length - answeredCount,
        totalQuestions: questions.length,
      },
      questions,
    });
  }

  const liveMatch = pathname.match(/^\/api\/(?:admin|staff)\/tests\/([^/]+)\/live$/);
  if (liveMatch && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const testId = liveMatch[1]!;
    const test = await db.prepare(`SELECT * FROM Test WHERE id = ? LIMIT 1`).bind(testId).first<Record<string, unknown>>();
    if (!test) return json({ error: "Test not found" }, 404);
    await autoSubmitExpiredAttempts(db, testId, test.availableUntil as string | null);

    const qCountRow = await db.prepare(`SELECT COUNT(*) AS c FROM Question WHERE testId = ?`).bind(testId).first<{ c: number }>();
    const totalQuestions = Number(qCountRow?.c ?? 0);

    let studentSql = `SELECT id, name, email, rollNo, program, levelType, level, section FROM User WHERE role = 'STUDENT' AND isActive = 1`;
    const studentBinds: unknown[] = [];
    const testProg = test.program ? String(test.program).trim().toUpperCase() : "";
    if (testProg && testProg !== "ALL") {
      studentSql += ` AND UPPER(TRIM(program)) = ?`;
      studentBinds.push(testProg);
    }
    studentSql += ` ORDER BY rollNo ASC, name ASC`;
    const studentRows = await db
      .prepare(studentSql)
      .bind(...studentBinds)
      .all<D1UserRow>();
    const assigned = studentRows.results.filter((s) => testTargetsStudent(test, s));

    const attemptRows = await db
      .prepare(`SELECT * FROM TestAttempt WHERE testId = ? ORDER BY attemptNumber DESC`)
      .bind(testId)
      .all<Record<string, unknown>>();
    const latestByUser = new Map<string, Record<string, unknown>>();
    for (const a of attemptRows.results) {
      const uid = String(a.userId);
      if (!latestByUser.has(uid)) latestByUser.set(uid, a);
    }

    const ansCountRows = await db
      .prepare(
        `SELECT sa.attemptId, COUNT(*) AS cnt
         FROM StudentAnswer sa
         JOIN TestAttempt a ON a.id = sa.attemptId
         WHERE a.testId = ? AND sa.optionId IS NOT NULL
         GROUP BY sa.attemptId`
      )
      .bind(testId)
      .all<{ attemptId: string; cnt: number }>();
    const ansCountByAttempt = new Map(ansCountRows.results.map((r) => [r.attemptId, Number(r.cnt)]));

    let inProgressCount = 0;
    let completedCount = 0;
    let notStartedCount = 0;
    let proctorFlaggedCount = 0;

    const students = assigned.map((s) => {
      const a = latestByUser.get(s.id);
      const rawStatus = a ? String(a.status) : "NOT_STARTED";
      const status =
        rawStatus === "IN_PROGRESS"
          ? "IN_PROGRESS"
          : rawStatus === "SUBMITTED" || rawStatus === "AUTO_SUBMITTED"
            ? "COMPLETED"
            : "NOT_STARTED";
      if (status === "IN_PROGRESS") inProgressCount++;
      else if (status === "COMPLETED") completedCount++;
      else notStartedCount++;
      const proctorFlagged = Boolean(a?.proctorFlagged);
      if (proctorFlagged) proctorFlaggedCount++;

      const answeredCount = a ? ansCountByAttempt.get(String(a.id)) ?? 0 : 0;
      return {
        userId: s.id,
        name: s.name,
        email: s.email,
        rollNo: s.rollNo ?? null,
        program: s.program ?? null,
        level: s.level ?? null,
        section: s.section ?? null,
        status,
        attemptId: a ? String(a.id) : null,
        startedAt: a ? (a.startedAt as string | null) : null,
        submittedAt: a ? (a.submittedAt as string | null) : null,
        answeredCount,
        unansweredCount: Math.max(0, totalQuestions - answeredCount),
        totalQuestions,
        tabSwitchCount: a ? Number(a.tabSwitchCount ?? 0) : 0,
        fullscreenExitCount: a ? Number(a.fullscreenExitCount ?? 0) : 0,
        windowBlurCount: a ? Number(a.windowBlurCount ?? 0) : 0,
        copyAttemptCount: a ? Number(a.copyAttemptCount ?? 0) : 0,
        ipChangeCount: a ? Number(a.ipChangeCount ?? 0) : 0,
        startIp: a ? ((a.startIp as string | null) ?? null) : null,
        lastIp: a ? ((a.lastIp as string | null) ?? null) : null,
        userAgent: a ? ((a.userAgent as string | null) ?? null) : null,
        proctorFlagged,
      };
    });

    return json({
      test: {
        id: test.id,
        title: test.title,
        durationMin: Number(test.durationMin ?? 30),
        questionTimeSec: test.questionTimeSec != null ? Number(test.questionTimeSec) : null,
        isPublished: Boolean(test.isPublished),
        availableUntil: test.availableUntil ?? null,
        examEnded: isTimeExpired(test.availableUntil),
      },
      summary: {
        totalStudents: students.length,
        inProgressCount,
        completedCount,
        notStartedCount,
        proctorFlaggedCount,
        totalQuestions,
      },
      students,
      serverNowIso: new Date().toISOString(),
    });
  }

  // Admin: allow/revoke retake for a particular student on a particular exam
  const retakeMatch = pathname.match(/^\/api\/admin\/tests\/([^/]+)\/students\/([^/]+)\/allow-retake$/);
  if (retakeMatch && method === "POST") {
    if (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN") {
      return json({ error: "Only administrators can grant student retakes." }, 403);
    }
    const testId = retakeMatch[1]!;
    const studentId = retakeMatch[2]!;
    const body = await readJson<{ allow?: boolean }>(request);
    const allow = body.allow !== false;

    const latest = await db
      .prepare(`SELECT id FROM TestAttempt WHERE testId = ? AND userId = ? ORDER BY attemptNumber DESC LIMIT 1`)
      .bind(testId, studentId)
      .first<{ id: string }>();
    if (!latest) {
      return json({ error: "No existing attempt found for this student on this exam." }, 404);
    }
    await db
      .prepare(`UPDATE TestAttempt SET retakeAllowed = ? WHERE id = ?`)
      .bind(allow ? 1 : 0, latest.id)
      .run();
    return json({ ok: true, attemptId: latest.id, retakeAllowed: allow });
  }

  // --- Single Test Get / Patch / Delete / Publish / Results / Attempt Review ---
  const attemptReviewMatch = pathname.match(/^\/api\/(?:admin|staff)\/tests\/([^/]+)\/attempts\/([^/]+)$/);
  if (attemptReviewMatch && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const testId = attemptReviewMatch[1]!;
    const attemptId = attemptReviewMatch[2]!;
    const test = await db.prepare(`SELECT * FROM Test WHERE id = ? LIMIT 1`).bind(testId).first<Record<string, unknown>>();
    const attempt = await db.prepare(`SELECT * FROM TestAttempt WHERE id = ? AND testId = ? LIMIT 1`).bind(attemptId, testId).first<Record<string, unknown>>();
    if (!test || !attempt) return json({ error: "Attempt not found" }, 404);

    const stu = await db
      .prepare(`SELECT id, name, email, program, levelType, level FROM User WHERE id = ? LIMIT 1`)
      .bind(attempt.userId)
      .first<Record<string, unknown>>();

    const qRows = await db.prepare(`SELECT * FROM Question WHERE testId = ? ORDER BY "order" ASC`).bind(testId).all<Record<string, unknown>>();
    const ansRows = await db.prepare(`SELECT questionId, optionId FROM StudentAnswer WHERE attemptId = ?`).bind(attemptId).all<{ questionId: string; optionId: string | null }>();
    const chosenByQ = new Map(ansRows.results.map((a) => [a.questionId, a.optionId]));

    const allOpts = await db
      .prepare(
        `SELECT o.id, o.questionId, o.text, o.isCorrect
         FROM Option o
         JOIN Question q ON q.id = o.questionId
         WHERE q.testId = ?`
      )
      .bind(testId)
      .all<{ id: string; questionId: string; text: string; isCorrect: number }>();
    const optsByQ = new Map<string, { id: string; text: string; isCorrect: number }[]>();
    for (const o of allOpts.results) {
      const list = optsByQ.get(o.questionId) ?? [];
      list.push({ id: o.id, text: o.text, isCorrect: o.isCorrect });
      optsByQ.set(o.questionId, list);
    }

    const questions = qRows.results.map((q) => {
      const optList = optsByQ.get(String(q.id)) ?? [];
      const chosenId = chosenByQ.get(String(q.id)) ?? null;
      const chosenOpt = chosenId ? optList.find((o) => o.id === chosenId) : undefined;
      const correctOpt = optList.find((o) => o.isCorrect === 1);
      return {
        id: q.id,
        prompt: q.prompt,
        marks: Number(q.marks ?? 1),
        explanation: q.explanation ?? null,
        chosenText: chosenOpt?.text ?? null,
        correctText: correctOpt?.text ?? "",
        isCorrect: Boolean(chosenOpt && chosenOpt.isCorrect === 1),
      };
    });

    const maxScore = Number(test.maxScore ?? questions.length);
    const passMark = Number(test.passPercentage ?? 50);
    const pct = attempt.percentage != null ? Number(attempt.percentage) : null;

    return json({
      attempt: {
        ...attempt,
        proctorFlagged: Boolean(attempt.proctorFlagged),
      },
      test: {
        id: test.id,
        title: test.title,
        passPercentage: test.passPercentage ?? null,
      },
      maxScore,
      passed: pct != null ? pct >= passMark : null,
      student: stu ?? { id: attempt.userId, name: "Student", email: "", program: null, levelType: null, level: null },
      questions,
    });
  }

  const testMatch = pathname.match(/^\/api\/(?:admin|staff)\/tests\/([^/]+)(?:\/(publish|results|results\/publish|publish-results))?$/);
  if (testMatch) {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const testId = testMatch[1]!;
    const sub = testMatch[2];

    if (sub === "publish" && method === "POST") {
      const body = await readJson<{
        isPublished?: boolean;
        availableFrom?: string | null;
        availableUntil?: string | null;
        program?: string | null;
        levelType?: string | null;
        level?: number | null;
        section?: string | null;
      }>(request);
      if (body.isPublished === false) {
        await db.prepare(`UPDATE Test SET isPublished = 0 WHERE id = ?`).bind(testId).run();
        return json({ ok: true, isPublished: false });
      }
      if ("program" in body) {
        await db
          .prepare(
            `UPDATE Test
             SET isPublished = 1,
                 availableFrom = ?,
                 availableUntil = ?,
                 program = ?,
                 levelType = ?,
                 level = ?,
                 section = ?
             WHERE id = ?`
          )
          .bind(
            body.availableFrom ?? null,
            body.availableUntil ?? null,
            body.program || null,
            body.levelType || null,
            body.level != null && body.level !== ("" as unknown) ? Number(body.level) : null,
            body.section || null,
            testId
          )
          .run();
      } else {
        await db
          .prepare(
            `UPDATE Test
             SET isPublished = 1,
                 availableFrom = COALESCE(?, availableFrom),
                 availableUntil = COALESCE(?, availableUntil)
             WHERE id = ?`
          )
          .bind(body.availableFrom ?? null, body.availableUntil ?? null, testId)
          .run();
      }
      return json({ ok: true, isPublished: true });
    }

    if ((sub === "results/publish" || sub === "publish-results") && method === "POST") {
      const body = await readJson<{ publish?: boolean; resultsPublished?: boolean }>(request);
      const flag = body.resultsPublished ?? body.publish;
      const val = flag === false ? 0 : 1;
      await db
        .prepare(`UPDATE Test SET resultsPublished = ?, resultsPublishedAt = CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP ELSE NULL END WHERE id = ?`)
        .bind(val, val, testId)
        .run();
      return json({ ok: true, resultsPublished: Boolean(val) });
    }

    if (sub === "results" && method === "GET") {
      const test = await db.prepare(`SELECT * FROM Test WHERE id = ? LIMIT 1`).bind(testId).first<Record<string, unknown>>();
      if (!test) return json({ error: "Test not found" }, 404);
      await autoSubmitExpiredAttempts(db, testId, test.availableUntil as string | null);
      const qCountRow = await db.prepare(`SELECT COUNT(*) AS c FROM Question WHERE testId = ?`).bind(testId).first<{ c: number }>();
      const maxScore = Number(test.maxScore ?? qCountRow?.c ?? 100);
      const passMark = Number(test.passPercentage ?? 50);

      const attemptRows = await db
        .prepare(
          `SELECT a.*, u.name AS studentName, u.email AS studentEmail, u.rollNo AS studentRollNo, u.program AS studentProgram, u.levelType AS studentLevelType, u.level AS studentLevel, u.section AS studentSection
           FROM TestAttempt a
           JOIN User u ON u.id = a.userId
           WHERE a.testId = ?
           ORDER BY COALESCE(a.score, -1) DESC, a.submittedAt DESC`
        )
        .bind(testId)
        .all<Record<string, unknown>>();

      const attempts = attemptRows.results.map((a, idx) => {
        const pct = a.percentage != null ? Number(a.percentage) : null;
        return {
          ...a,
          proctorFlagged: Boolean(a.proctorFlagged),
          retakeAllowed: Boolean(a.retakeAllowed),
          rank: idx + 1,
          cohortSize: attemptRows.results.length,
          passed: pct != null ? pct >= passMark : null,
          user: {
            name: String(a.studentName ?? ""),
            email: String(a.studentEmail ?? ""),
            program: a.studentProgram ?? null,
            levelType: a.studentLevelType ?? null,
            level: a.studentLevel ?? null,
          },
        };
      });

      return json({
        test: {
          ...test,
          isPublished: Boolean(test.isPublished),
          resultsPublished: Boolean(test.resultsPublished),
          attempts,
        },
        maxScore,
        attempts,
        rosterByDepartment: [],
      });
    }

    if (!sub && method === "GET") {
      const test = await db.prepare(`SELECT * FROM Test WHERE id = ? LIMIT 1`).bind(testId).first<Record<string, unknown>>();
      if (!test) return json({ error: "Test not found" }, 404);
      const qRows = await db
        .prepare(`SELECT * FROM Question WHERE testId = ? ORDER BY "order" ASC`)
        .bind(testId)
        .all<Record<string, unknown>>();
      const allOpts = await db
        .prepare(
          `SELECT o.id, o.questionId, o.text, o.isCorrect
           FROM Option o
           JOIN Question q ON q.id = o.questionId
           WHERE q.testId = ?`
        )
        .bind(testId)
        .all<{ id: string; questionId: string; text: string; isCorrect: number }>();
      const optsByQ = new Map<string, { id: string; text: string; isCorrect: boolean }[]>();
      for (const o of allOpts.results) {
        const list = optsByQ.get(o.questionId) ?? [];
        list.push({ id: o.id, text: o.text, isCorrect: Boolean(o.isCorrect) });
        optsByQ.set(o.questionId, list);
      }
      const questions = qRows.results.map((q) => ({
        ...q,
        options: optsByQ.get(String(q.id)) ?? [],
      }));
      return json({
        test: {
          ...test,
          isPublished: Boolean(test.isPublished),
          resultsPublished: Boolean(test.resultsPublished),
          allowRetake: Boolean(test.allowRetake),
          negativeMarking: Boolean(test.negativeMarking),
          questions,
          _count: { questions: questions.length, attempts: 0 },
        },
        canEdit: true,
      });
    }

    if (!sub && method === "PATCH") {
      const body = await readJson<Record<string, unknown>>(request);
      if (typeof body.isPublished === "boolean") {
        await db.prepare(`UPDATE Test SET isPublished = ? WHERE id = ?`).bind(body.isPublished ? 1 : 0, testId).run();
      }
      if (typeof body.resultsPublished === "boolean") {
        await db
          .prepare(`UPDATE Test SET resultsPublished = ?, resultsPublishedAt = CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP ELSE NULL END WHERE id = ?`)
          .bind(body.resultsPublished ? 1 : 0, body.resultsPublished ? 1 : 0, testId)
          .run();
      }
      if (typeof body.title === "string") {
        const questionTimeSec =
          body.questionTimeSec != null && Number(body.questionTimeSec) > 0
            ? Math.round(Number(body.questionTimeSec))
            : null;
        await db
          .prepare(
            `UPDATE Test
             SET title = ?,
                 description = ?,
                 durationMin = ?,
                 questionTimeSec = ?,
                 allowRetake = COALESCE(?, allowRetake),
                 questionsPerAttempt = ?,
                 topic = ?,
                 difficulty = ?,
                 assessmentType = COALESCE(?, assessmentType),
                 negativeMarking = COALESCE(?, negativeMarking),
                 maxScore = COALESCE(?, maxScore),
                 program = ?,
                 levelType = ?,
                 level = ?,
                 section = ?,
                 lastEditedById = ?,
                 lastEditedAt = CURRENT_TIMESTAMP
             WHERE id = ?`
          )
          .bind(
            body.title,
            body.description ?? null,
            Number(body.durationMin ?? 30),
            body.questionTimeSec != null && Number(body.questionTimeSec) > 0 ? Math.round(Number(body.questionTimeSec)) : null,
            typeof body.allowRetake === "boolean" ? (body.allowRetake ? 1 : 0) : null,
            body.questionsPerAttempt != null && body.questionsPerAttempt !== "" ? Number(body.questionsPerAttempt) : null,
            body.topic ?? null,
            body.difficulty ?? null,
            typeof body.assessmentType === "string" ? body.assessmentType : null,
            typeof body.negativeMarking === "boolean" ? (body.negativeMarking ? 1 : 0) : null,
            body.maxScore != null ? Number(body.maxScore) : null,
            body.program || null,
            body.levelType || null,
            body.level != null && body.level !== "" ? Number(body.level) : null,
            body.section || null,
            user.id,
            testId
          )
          .run();
      }
      if (Array.isArray(body.questions)) {
        const ansCountRow = await db
          .prepare(
            `SELECT COUNT(*) AS c FROM StudentAnswer sa JOIN Question q ON q.id = sa.questionId WHERE q.testId = ?`
          )
          .bind(testId)
          .first<{ c: number }>();
        const hasAnswers = Number(ansCountRow?.c ?? 0) > 0;
        const questions = body.questions as Record<string, unknown>[];

        if (!hasAnswers) {
          await db.prepare(`DELETE FROM Question WHERE testId = ?`).bind(testId).run();
          for (let i = 0; i < questions.length; i++) {
            const q = questions[i]!;
            const qId = randomId();
            await db
              .prepare(
                `INSERT INTO Question (id, testId, prompt, questionType, topic, difficulty, marks, explanation, "order", createdAt, updatedAt)
                 VALUES (?, ?, ?, 'SINGLE_MCQ', ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
              )
              .bind(
                qId,
                testId,
                String(q.prompt ?? ""),
                q.topic ?? null,
                q.difficulty ?? null,
                Number(q.marks ?? 1),
                q.explanation ?? null,
                i + 1
              )
              .run();
            const opts = Array.isArray(q.options) ? (q.options as unknown[]) : [];
            const correctIdx = Number(q.correctIndex ?? 0);
            for (let oi = 0; oi < opts.length; oi++) {
              const rawOpt = opts[oi];
              const text = typeof rawOpt === "string" ? rawOpt : String((rawOpt as { text?: string })?.text ?? "");
              const isCorrect =
                typeof rawOpt === "object" && rawOpt !== null && "isCorrect" in rawOpt
                  ? Boolean((rawOpt as { isCorrect?: boolean }).isCorrect)
                  : oi === correctIdx;
              await db
                .prepare(`INSERT INTO Option (id, questionId, text, isCorrect) VALUES (?, ?, ?, ?)`)
                .bind(randomId(), qId, text, isCorrect ? 1 : 0)
                .run();
            }
          }
        } else {
          // Test already has student answers: update existing questions in-place to preserve FK integrity
          const existingQs = await db
            .prepare(`SELECT id FROM Question WHERE testId = ? ORDER BY "order" ASC`)
            .bind(testId)
            .all<{ id: string }>();
          const existingIds = new Set(existingQs.results.map((r) => r.id));

          for (let i = 0; i < questions.length; i++) {
            const q = questions[i]!;
            const maybeId = typeof q.id === "string" && existingIds.has(q.id) ? q.id : null;
            const qId = maybeId ?? existingQs.results[i]?.id ?? null;

            if (qId && existingIds.has(qId)) {
              await db
                .prepare(
                  `UPDATE Question SET prompt = ?, topic = ?, difficulty = ?, marks = ?, explanation = ?, "order" = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = ?`
                )
                .bind(
                  String(q.prompt ?? ""),
                  q.topic ?? null,
                  q.difficulty ?? null,
                  Number(q.marks ?? 1),
                  q.explanation ?? null,
                  i + 1,
                  qId
                )
                .run();
              const existingOpts = await db
                .prepare(`SELECT id FROM Option WHERE questionId = ?`)
                .bind(qId)
                .all<{ id: string }>();
              const opts = Array.isArray(q.options) ? (q.options as unknown[]) : [];
              const correctIdx = Number(q.correctIndex ?? 0);
              for (let oi = 0; oi < opts.length; oi++) {
                const rawOpt = opts[oi];
                const text = typeof rawOpt === "string" ? rawOpt : String((rawOpt as { text?: string })?.text ?? "");
                const isCorrect =
                  typeof rawOpt === "object" && rawOpt !== null && "isCorrect" in rawOpt
                    ? Boolean((rawOpt as { isCorrect?: boolean }).isCorrect)
                    : oi === correctIdx;
                const optId = existingOpts.results[oi]?.id;
                if (optId) {
                  await db
                    .prepare(`UPDATE Option SET text = ?, isCorrect = ? WHERE id = ?`)
                    .bind(text, isCorrect ? 1 : 0, optId)
                    .run();
                } else {
                  await db
                    .prepare(`INSERT INTO Option (id, questionId, text, isCorrect) VALUES (?, ?, ?, ?)`)
                    .bind(randomId(), qId, text, isCorrect ? 1 : 0)
                    .run();
                }
              }
            } else {
              const newQId = randomId();
              await db
                .prepare(
                  `INSERT INTO Question (id, testId, prompt, questionType, topic, difficulty, marks, explanation, "order", createdAt, updatedAt)
                   VALUES (?, ?, ?, 'SINGLE_MCQ', ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
                )
                .bind(
                  newQId,
                  testId,
                  String(q.prompt ?? ""),
                  q.topic ?? null,
                  q.difficulty ?? null,
                  Number(q.marks ?? 1),
                  q.explanation ?? null,
                  i + 1
                )
                .run();
              const opts = Array.isArray(q.options) ? (q.options as unknown[]) : [];
              const correctIdx = Number(q.correctIndex ?? 0);
              for (let oi = 0; oi < opts.length; oi++) {
                const rawOpt = opts[oi];
                const text = typeof rawOpt === "string" ? rawOpt : String((rawOpt as { text?: string })?.text ?? "");
                const isCorrect =
                  typeof rawOpt === "object" && rawOpt !== null && "isCorrect" in rawOpt
                    ? Boolean((rawOpt as { isCorrect?: boolean }).isCorrect)
                    : oi === correctIdx;
                await db
                  .prepare(`INSERT INTO Option (id, questionId, text, isCorrect) VALUES (?, ?, ?, ?)`)
                  .bind(randomId(), newQId, text, isCorrect ? 1 : 0)
                  .run();
              }
            }
          }
        }
      }
      return json({ ok: true });
    }

    if (!sub && method === "DELETE") {
      await db.prepare(`DELETE FROM TestAttempt WHERE testId = ?`).bind(testId).run();
      await db.prepare(`DELETE FROM Test WHERE id = ?`).bind(testId).run();
      return json({ ok: true });
    }
  }

  // --- Student Routes ---
  if (pathname === "/api/student/tests" && method === "GET") {
    const rows = await db
      .prepare(
        `SELECT t.*,
                (SELECT COUNT(*) FROM Question q WHERE q.testId = t.id) AS questionCount
         FROM Test t
         WHERE t.isPublished = 1
         ORDER BY t.createdAt DESC`
      )
      .all<Record<string, unknown>>();

    const userAttempts = await db
      .prepare(
        `SELECT id, testId, status, score, percentage, startedAt, submittedAt, retakeAllowed
         FROM TestAttempt
         WHERE userId = ?
         ORDER BY attemptNumber DESC`
      )
      .bind(user.id)
      .all<Record<string, unknown>>();
    const latestByTest = new Map<string, Record<string, unknown>>();
    for (const a of userAttempts.results) {
      const tid = String(a.testId);
      if (!latestByTest.has(tid)) latestByTest.set(tid, a);
    }

    const nowMs = Date.now();
    const tests = [];
    const upcoming = [];
    for (const t of rows.results) {
      if (!testTargetsStudent(t, user)) continue;
      const fromMs = t.availableFrom ? new Date(String(t.availableFrom)).getTime() : null;
      const untilMs = t.availableUntil ? new Date(String(t.availableUntil)).getTime() : null;

      if (fromMs != null && Number.isFinite(fromMs) && fromMs > nowMs) {
        upcoming.push({
          ...t,
          isPublished: true,
          resultsPublished: Boolean(t.resultsPublished),
          _count: { questions: Number(t.questionCount ?? 0) },
        });
        continue;
      }

      const latest = latestByTest.get(String(t.id)) ?? null;

      if (untilMs != null && Number.isFinite(untilMs) && untilMs < nowMs && !latest) {
        continue;
      }

      tests.push({
        ...t,
        isPublished: true,
        resultsPublished: Boolean(t.resultsPublished),
        allowRetake: Boolean(t.allowRetake),
        _count: { questions: Number(t.questionCount ?? 0) },
        latestAttempt: latest ? { ...latest, retakeAllowed: Boolean(latest.retakeAllowed) } : null,
      });
    }
    return json({ tests, upcoming });
  }

  if (pathname === "/api/student/attempts" && method === "GET") {
    const rows = await db
      .prepare(
        `SELECT a.*, t.title AS testTitle, t.maxScore AS testMaxScore, t.resultsPublished AS testResultsPublished, t.assessmentType AS testAssessmentType
         FROM TestAttempt a
         JOIN Test t ON t.id = a.testId
         WHERE a.userId = ?
         ORDER BY a.startedAt DESC`
      )
      .bind(user.id)
      .all<Record<string, unknown>>();
    const attempts = rows.results.map((a) => ({
      ...a,
      score: a.testResultsPublished ? a.score : null,
      percentage: a.testResultsPublished ? a.percentage : null,
      test: {
        id: a.testId,
        title: a.testTitle,
        maxScore: a.testMaxScore,
        resultsPublished: Boolean(a.testResultsPublished),
        assessmentType: a.testAssessmentType,
      },
    }));
    return json({ attempts });
  }

  if (pathname === "/api/student/notifications" && method === "GET") {
    return cachedJson(`${url.origin}/__cache/student-notifications`, 120, async () => {
      const announcements = await db
        .prepare(`SELECT id, title, body, createdAt, expiresAt FROM CampusAnnouncement WHERE active = 1 ORDER BY createdAt DESC LIMIT 10`)
        .all();
      return { items: [], announcements: announcements.results };
    });
  }

  // Open / resume exam session
  const sessionMatch = pathname.match(/^\/api\/student\/tests\/([^/]+)\/session$/);
  if (sessionMatch && method === "GET") {
    const testId = sessionMatch[1]!;
    const test = await db.prepare(`SELECT * FROM Test WHERE id = ? AND isPublished = 1 LIMIT 1`).bind(testId).first<Record<string, unknown>>();
    if (!test) return json({ error: "Test not found or not published." }, 404);

    const nowMs = Date.now();
    const fromMs = test.availableFrom ? new Date(String(test.availableFrom)).getTime() : null;
    const untilMs = test.availableUntil ? new Date(String(test.availableUntil)).getTime() : null;
    if (fromMs != null && Number.isFinite(fromMs) && fromMs > nowMs) {
      return json({ error: "This test has not opened yet." }, 403);
    }

    await autoSubmitExpiredAttempts(db, testId, test.availableUntil as string | null);

    const existing = await db
      .prepare(`SELECT * FROM TestAttempt WHERE testId = ? AND userId = ? ORDER BY attemptNumber DESC LIMIT 1`)
      .bind(testId, user.id)
      .first<Record<string, unknown>>();

    if ((!existing || existing.status !== "IN_PROGRESS") && untilMs != null && Number.isFinite(untilMs) && untilMs <= nowMs) {
      if (!existing) {
        return json({ error: "This test window has closed." }, 403);
      }
    }

    const qRows = await db
      .prepare(`SELECT id, prompt, topic, timeLimitSec FROM Question WHERE testId = ? ORDER BY "order" ASC`)
      .bind(testId)
      .all<{ id: string; prompt: string; topic: string | null; timeLimitSec: number | null }>();

    const canRetake = Boolean(test.allowRetake) || Boolean(existing?.retakeAllowed);
    if (existing && existing.status !== "IN_PROGRESS" && !canRetake) {
      return json({
        status: "submitted",
        test: {
          id: test.id,
          title: test.title,
          questionCount: qRows.results.length,
          resultsPublished: Boolean(test.resultsPublished),
        },
        attempt: {
          id: existing.id,
          submittedAt: existing.submittedAt ?? existing.endedAt,
          score: test.resultsPublished ? existing.score : null,
          maxScore: Number(test.maxScore ?? qRows.results.length),
        },
      });
    }

    const durationEndMs = nowMs + Number(test.durationMin ?? 30) * 60_000;
    const clampedEndMs =
      untilMs != null && Number.isFinite(untilMs) ? Math.min(durationEndMs, untilMs) : durationEndMs;
    let attemptId = existing?.status === "IN_PROGRESS" ? String(existing.id) : "";
    let startedAt = existing?.status === "IN_PROGRESS" ? String(existing.startedAt) : new Date(nowMs).toISOString();
    let endsAt =
      existing?.status === "IN_PROGRESS" && existing.endsAt
        ? String(existing.endsAt)
        : new Date(clampedEndMs).toISOString();

    const reqIp = clientIp(request);
    const reqUa = clientUa(request);
    if (!attemptId) {
      attemptId = randomId();
      const attemptNumber = existing ? Number(existing.attemptNumber ?? 1) + 1 : 1;
      const initEvents = reqIp
        ? JSON.stringify([{ at: new Date(nowMs).toISOString(), event: "SESSION_START", ip: reqIp }])
        : null;
      await db
        .prepare(
          `INSERT INTO TestAttempt (id, testId, userId, startedAt, endsAt, status, attemptNumber, openLock, startIp, lastIp, userAgent, proctorEvents)
           VALUES (?, ?, ?, ?, ?, 'IN_PROGRESS', ?, ?, ?, ?, ?, ?)`
        )
        .bind(attemptId, testId, user.id, startedAt, endsAt, attemptNumber, `${user.id}:${testId}`, reqIp, reqIp, reqUa, initEvents)
        .run();
    } else if (reqIp && existing?.lastIp && String(existing.lastIp) !== reqIp) {
      const nextIpChanges = Number(existing.ipChangeCount ?? 0) + 1;
      const nextEvents = appendProctorEvent(existing.proctorEvents, {
        event: "IP_CHANGE",
        ip: reqIp,
        detail: `${String(existing.lastIp)} -> ${reqIp}`,
      });
      await db
        .prepare(
          `UPDATE TestAttempt
           SET lastIp = ?, ipChangeCount = ?, proctorFlagged = 1, proctorEvents = ?
           WHERE id = ?`
        )
        .bind(reqIp, nextIpChanges, nextEvents, attemptId)
        .run();
    } else if (reqIp && !existing?.startIp) {
      await db
        .prepare(`UPDATE TestAttempt SET startIp = COALESCE(startIp, ?), lastIp = COALESCE(lastIp, ?), userAgent = COALESCE(userAgent, ?) WHERE id = ?`)
        .bind(reqIp, reqIp, reqUa, attemptId)
        .run();
    }

    const allOpts = await db
      .prepare(
        `SELECT o.id, o.questionId, o.text
         FROM Option o
         JOIN Question q ON q.id = o.questionId
         WHERE q.testId = ?`
      )
      .bind(testId)
      .all<{ id: string; questionId: string; text: string }>();
    const optsByQ = new Map<string, { id: string; text: string }[]>();
    for (const o of allOpts.results) {
      const list = optsByQ.get(o.questionId) ?? [];
      list.push({ id: o.id, text: o.text });
      optsByQ.set(o.questionId, list);
    }
    const questions = qRows.results.map((q) => ({
      ...q,
      options: optsByQ.get(q.id) ?? [],
    }));

    const savedRows = await db
      .prepare(`SELECT questionId, optionId FROM StudentAnswer WHERE attemptId = ?`)
      .bind(attemptId)
      .all<{ questionId: string; optionId: string | null }>();
    const savedAnswers: Record<string, string> = {};
    for (const s of savedRows.results) {
      if (s.optionId) savedAnswers[s.questionId] = s.optionId;
    }

    return json({
      status: "in_progress",
      test: {
        id: test.id,
        title: test.title,
        durationMin: Number(test.durationMin ?? 30),
        questionTimeSec: test.questionTimeSec != null ? Number(test.questionTimeSec) : null,
        questions,
      },
      attempt: { id: attemptId, startedAt, endsAt },
      deadlineIso: endsAt,
      serverNowIso: new Date().toISOString(),
      savedAnswers,
      markedQuestionIds: [],
    });
  }

  // Save answers
  const ansMatch = pathname.match(/^\/api\/student\/attempts\/([^/]+)\/answers$/);
  if (ansMatch && method === "PATCH") {
    const attemptId = ansMatch[1]!;
    const attempt = await db
      .prepare(`SELECT id, userId, status FROM TestAttempt WHERE id = ? AND userId = ? LIMIT 1`)
      .bind(attemptId, user.id)
      .first<{ id: string; userId: string; status: string }>();
    if (!attempt || attempt.status !== "IN_PROGRESS") return json({ error: "Attempt is closed." }, 400);
    const body = await readJson<{ answers?: Record<string, string>; auto?: boolean }>(request);
    const submitStatus = body.auto ? "AUTO_SUBMITTED" : "SUBMITTED";
    const answers = body.answers ?? {};
    const ansStmts = Object.entries(answers).map(([questionId, optionId]) =>
      db
        .prepare(
          `INSERT INTO StudentAnswer (id, attemptId, questionId, optionId)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(attemptId, questionId) DO UPDATE SET optionId = excluded.optionId`
        )
        .bind(randomId(), attemptId, questionId, optionId || null)
    );
    if (ansStmts.length) await runBatched(db, ansStmts);
    return json({ ok: true });
  }

  // Proctor event
  const proctorMatch = pathname.match(/^\/api\/student\/attempts\/([^/]+)\/proctor$/);
  if (proctorMatch && method === "POST") {
    const attemptId = proctorMatch[1]!;
    const attempt = await db
      .prepare(
        `SELECT id, status, tabSwitchCount, fullscreenExitCount, windowBlurCount, copyAttemptCount, ipChangeCount, lastIp, proctorEvents
         FROM TestAttempt WHERE id = ? AND userId = ? LIMIT 1`
      )
      .bind(attemptId, user.id)
      .first<{
        id: string;
        status: string;
        tabSwitchCount: number;
        fullscreenExitCount: number;
        windowBlurCount: number;
        copyAttemptCount: number;
        ipChangeCount: number;
        lastIp: string | null;
        proctorEvents: string | null;
      }>();
    if (!attempt || attempt.status !== "IN_PROGRESS") {
      return json({ error: "Attempt is closed." }, 400);
    }

    const body = await readJson<{ event?: string; detail?: string }>(request);
    const ev = String(body.event ?? "").trim().toUpperCase();
    const reqIp = clientIp(request);

    let tabSwitchCount = Number(attempt.tabSwitchCount ?? 0);
    let fullscreenExitCount = Number(attempt.fullscreenExitCount ?? 0);
    let windowBlurCount = Number(attempt.windowBlurCount ?? 0);
    let copyAttemptCount = Number(attempt.copyAttemptCount ?? 0);
    let ipChangeCount = Number(attempt.ipChangeCount ?? 0);
    let eventsJson = attempt.proctorEvents;
    let nextLastIp = attempt.lastIp;

    if (reqIp && attempt.lastIp && attempt.lastIp !== reqIp) {
      ipChangeCount++;
      eventsJson = appendProctorEvent(eventsJson, {
        event: "IP_CHANGE",
        ip: reqIp,
        detail: `${attempt.lastIp} -> ${reqIp}`,
      });
      nextLastIp = reqIp;
    } else if (reqIp && !attempt.lastIp) {
      nextLastIp = reqIp;
    }

    if (ev === "TAB_SWITCH") tabSwitchCount++;
    else if (ev === "FULLSCREEN_EXIT") fullscreenExitCount++;
    else if (ev === "WINDOW_BLUR") windowBlurCount++;
    else if (
      ev === "COPY_ATTEMPT" ||
      ev === "PASTE_ATTEMPT" ||
      ev === "RIGHT_CLICK" ||
      ev === "DEVTOOLS_SHORTCUT" ||
      ev === "DEVTOOLS_OPEN" ||
      ev === "PRINT_SCREEN"
    ) {
      copyAttemptCount++;
    }

    if (ev) {
      eventsJson = appendProctorEvent(eventsJson, {
        event: ev,
        ip: reqIp,
        detail: body.detail ? String(body.detail).slice(0, 120) : null,
      });
    }

    const proctorFlagged = shouldFlagProctor({
      tabSwitchCount,
      fullscreenExitCount,
      windowBlurCount,
      copyAttemptCount,
      ipChangeCount,
    });

    await db
      .prepare(
        `UPDATE TestAttempt
         SET tabSwitchCount = ?, fullscreenExitCount = ?, windowBlurCount = ?, copyAttemptCount = ?,
             ipChangeCount = ?, lastIp = ?, proctorFlagged = ?, proctorEvents = ?
         WHERE id = ? AND userId = ?`
      )
      .bind(
        tabSwitchCount,
        fullscreenExitCount,
        windowBlurCount,
        copyAttemptCount,
        ipChangeCount,
        nextLastIp,
        proctorFlagged ? 1 : 0,
        eventsJson,
        attemptId,
        user.id
      )
      .run();

    return json({
      ok: true,
      tabSwitchCount,
      fullscreenExitCount,
      windowBlurCount,
      copyAttemptCount,
      ipChangeCount,
      proctorFlagged,
      thresholds: PROCTOR_THRESHOLDS,
    });
  }

  // Submit attempt & grade on server
  const submitMatch = pathname.match(/^\/api\/student\/attempts\/([^/]+)\/submit$/);
  if (submitMatch && method === "POST") {
    const attemptId = submitMatch[1]!;
    const attempt = await db
      .prepare(`SELECT id, testId, userId, status FROM TestAttempt WHERE id = ? AND userId = ? LIMIT 1`)
      .bind(attemptId, user.id)
      .first<{ id: string; testId: string; userId: string; status: string }>();
    if (!attempt) return json({ error: "Attempt not found." }, 404);

    const body = await readJson<{ answers?: Record<string, string>; auto?: boolean }>(request);
    const submitStatus = body.auto ? "AUTO_SUBMITTED" : "SUBMITTED";
    const submitStmts = Object.entries(body.answers ?? {}).map(([questionId, optionId]) =>
      db
        .prepare(
          `INSERT INTO StudentAnswer (id, attemptId, questionId, optionId)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(attemptId, questionId) DO UPDATE SET optionId = excluded.optionId`
        )
        .bind(randomId(), attemptId, questionId, optionId || null)
    );
    if (submitStmts.length) await runBatched(db, submitStmts);

    const qRows = await db
      .prepare(`SELECT id, marks FROM Question WHERE testId = ?`)
      .bind(attempt.testId)
      .all<{ id: string; marks: number }>();
    const ansRows = await db
      .prepare(
        `SELECT sa.questionId, o.isCorrect
         FROM StudentAnswer sa
         LEFT JOIN Option o ON o.id = sa.optionId
         WHERE sa.attemptId = ?`
      )
      .bind(attemptId)
      .all<{ questionId: string; isCorrect: number | null }>();

    const correctSet = new Set(ansRows.results.filter((a) => a.isCorrect === 1).map((a) => a.questionId));
    let score = 0;
    let totalMarks = 0;
    for (const q of qRows.results) {
      const m = Number(q.marks ?? 1);
      totalMarks += m;
      if (correctSet.has(q.id)) score += m;
    }
    const percentage = totalMarks > 0 ? Math.round((score / totalMarks) * 10000) / 100 : 0;

    await db
      .prepare(
        `UPDATE TestAttempt
         SET status = ?, submittedAt = CURRENT_TIMESTAMP, endedAt = CURRENT_TIMESTAMP, openLock = NULL, score = ?, percentage = ?
         WHERE id = ?`
      )
      .bind(submitStatus, Math.round(score), percentage, attemptId)
      .run();

    return json({ ok: true, attemptId, status: submitStatus });
  }

  // Fetch attempt result
  const resMatch = pathname.match(/^\/api\/student\/attempts\/([^/]+)\/result$/);
  if (resMatch && method === "GET") {
    const attemptId = resMatch[1]!;
    const attempt = await db
      .prepare(`SELECT a.*, t.title AS testTitle, t.resultsPublished, t.maxScore, t.passPercentage FROM TestAttempt a JOIN Test t ON t.id = a.testId WHERE a.id = ? AND a.userId = ? LIMIT 1`)
      .bind(attemptId, user.id)
      .first<Record<string, unknown>>();
    if (!attempt) return json({ error: "Not found" }, 404);
    if (!attempt.resultsPublished) {
      return json({
        resultsPublished: false,
        test: { id: attempt.testId, title: attempt.testTitle, resultsPublished: false },
        attempt: { id: attempt.id, submittedAt: attempt.submittedAt, startedAt: attempt.startedAt },
      });
    }

    const qRows = await db.prepare(`SELECT * FROM Question WHERE testId = ? ORDER BY "order" ASC`).bind(attempt.testId).all<Record<string, unknown>>();
    const ansRows = await db.prepare(`SELECT questionId, optionId FROM StudentAnswer WHERE attemptId = ?`).bind(attemptId).all<{ questionId: string; optionId: string | null }>();
    const chosenByQ = new Map(ansRows.results.map((a) => [a.questionId, a.optionId]));

    const allOpts = await db
      .prepare(
        `SELECT o.id, o.questionId, o.text, o.isCorrect
         FROM Option o
         JOIN Question q ON q.id = o.questionId
         WHERE q.testId = ?`
      )
      .bind(attempt.testId)
      .all<{ id: string; questionId: string; text: string; isCorrect: number }>();
    const optsByQ = new Map<string, { id: string; text: string; isCorrect: number }[]>();
    for (const o of allOpts.results) {
      const list = optsByQ.get(o.questionId) ?? [];
      list.push({ id: o.id, text: o.text, isCorrect: o.isCorrect });
      optsByQ.set(o.questionId, list);
    }

    const questions = qRows.results.map((q) => {
      const optList = optsByQ.get(String(q.id)) ?? [];
      const chosenId = chosenByQ.get(String(q.id)) ?? null;
      const chosenOpt = chosenId ? optList.find((o) => o.id === chosenId) : undefined;
      const correctOpt = optList.find((o) => o.isCorrect === 1);
      return {
        id: q.id,
        prompt: q.prompt,
        marks: Number(q.marks ?? 1),
        explanation: q.explanation ?? null,
        chosenText: chosenOpt?.text ?? null,
        correctText: correctOpt?.text ?? "",
        isCorrect: Boolean(chosenOpt && chosenOpt.isCorrect === 1),
      };
    });

    const maxScore = Number(attempt.maxScore ?? questions.length);
    const passMark = Number(attempt.passPercentage ?? 50);
    const pct = attempt.percentage != null ? Number(attempt.percentage) : null;

    return json({
      resultsPublished: true,
      test: {
        id: attempt.testId,
        title: attempt.testTitle,
        resultsPublished: true,
        maxScore,
        passPercentage: attempt.passPercentage ?? null,
      },
      maxScore,
      passed: pct != null ? pct >= passMark : null,
      attempt: {
        id: attempt.id,
        score: attempt.score,
        percentage: attempt.percentage,
        submittedAt: attempt.submittedAt ?? attempt.startedAt,
        startedAt: attempt.startedAt,
      },
      questions,
    });
  }

  return null;
}
