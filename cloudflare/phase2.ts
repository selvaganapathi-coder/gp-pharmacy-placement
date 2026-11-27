import { type D1UserRow, randomId } from "./auth";

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}

export interface D1Db {
  prepare(query: string): D1PreparedStatement;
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

export async function handlePhase2Routes(
  request: Request,
  pathname: string,
  db: D1Db,
  user: D1UserRow
): Promise<Response | null> {
  const method = request.method;

  // --- Admin / Staff Tests List ---
  if ((pathname === "/api/admin/tests" || pathname === "/api/staff/tests") && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const rows = await db
      .prepare(
        `SELECT t.*,
                u.name AS createdByName,
                u.email AS createdByEmail,
                (SELECT COUNT(*) FROM Question q WHERE q.testId = t.id) AS questionCount,
                (SELECT COUNT(*) FROM TestAttempt a WHERE a.testId = t.id) AS attemptCount
         FROM Test t
         LEFT JOIN User u ON u.id = t.createdById
         ORDER BY t.createdAt DESC`
      )
      .all<Record<string, unknown>>();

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
    return json({ tests });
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
    const totalMarks = questions.reduce((s, q) => s + Number(q.marks ?? 1), 0) || Number(body.maxScore ?? 100);

    await db
      .prepare(
        `INSERT INTO Test (id, title, description, durationMin, passPercentage, negativeMarking, maxAttempts, totalMarks, isPublished, resultsPublished, allowRetake, availableFrom, availableUntil, program, levelType, level, section, assessmentType, maxScore, createdById, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
      )
      .bind(
        testId,
        title,
        body.description ?? null,
        durationMin,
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

    return json({ test: { id: testId, title, isPublished: false, _count: { questions: questions.length, attempts: 0 } } }, 201);
  }

  // --- Single Test Get / Patch / Delete / Publish / Results ---
  const testMatch = pathname.match(/^\/api\/(?:admin|staff)\/tests\/([^/]+)(?:\/(publish|results|results\/publish))?$/);
  if (testMatch) {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const testId = testMatch[1]!;
    const sub = testMatch[2];

    if (sub === "publish" && method === "POST") {
      const body = await readJson<{ availableFrom?: string | null; availableUntil?: string | null }>(request);
      await db
        .prepare(
          `UPDATE Test SET isPublished = 1, availableFrom = COALESCE(?, availableFrom), availableUntil = COALESCE(?, availableUntil) WHERE id = ?`
        )
        .bind(body.availableFrom ?? null, body.availableUntil ?? null, testId)
        .run();
      return json({ ok: true });
    }

    if (sub === "results/publish" && method === "POST") {
      await db
        .prepare(`UPDATE Test SET resultsPublished = 1, resultsPublishedAt = CURRENT_TIMESTAMP WHERE id = ?`)
        .bind(testId)
        .run();
      return json({ ok: true });
    }

    if (sub === "results" && method === "GET") {
      const test = await db.prepare(`SELECT * FROM Test WHERE id = ? LIMIT 1`).bind(testId).first<Record<string, unknown>>();
      if (!test) return json({ error: "Test not found" }, 404);
      const attempts = await db
        .prepare(
          `SELECT a.*, u.name AS studentName, u.email AS studentEmail, u.rollNo AS studentRollNo, u.program AS studentProgram, u.level AS studentLevel, u.section AS studentSection
           FROM TestAttempt a
           JOIN User u ON u.id = a.userId
           WHERE a.testId = ?
           ORDER BY a.submittedAt DESC, a.startedAt DESC`
        )
        .bind(testId)
        .all<Record<string, unknown>>();
      return json({
        test: {
          ...test,
          isPublished: Boolean(test.isPublished),
          resultsPublished: Boolean(test.resultsPublished),
        },
        maxScore: Number(test.maxScore ?? 100),
        attempts: attempts.results.map((a) => ({
          ...a,
          user: {
            id: a.userId,
            name: a.studentName,
            email: a.studentEmail,
            rollNo: a.studentRollNo,
            program: a.studentProgram,
            level: a.studentLevel,
            section: a.studentSection,
          },
        })),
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
      const questions = [];
      for (const q of qRows.results) {
        const opts = await db
          .prepare(`SELECT id, text, isCorrect FROM Option WHERE questionId = ?`)
          .bind(q.id)
          .all<{ id: string; text: string; isCorrect: number }>();
        questions.push({
          ...q,
          options: opts.results.map((o) => ({ ...o, isCorrect: Boolean(o.isCorrect) })),
        });
      }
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
        await db
          .prepare(`UPDATE Test SET title = ?, description = ?, durationMin = ? WHERE id = ?`)
          .bind(body.title, body.description ?? null, Number(body.durationMin ?? 30), testId)
          .run();
      }
      if (Array.isArray(body.questions)) {
        await db.prepare(`DELETE FROM Question WHERE testId = ?`).bind(testId).run();
        const questions = body.questions as Record<string, unknown>[];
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
           AND (t.program IS NULL OR t.program = ?)
           AND (t.level IS NULL OR t.level = ?)
           AND (t.section IS NULL OR t.section = ?)
         ORDER BY t.createdAt DESC`
      )
      .bind(user.program ?? null, user.level ?? null, user.section ?? null)
      .all<Record<string, unknown>>();

    const tests = [];
    for (const t of rows.results) {
      const latest = await db
        .prepare(`SELECT id, status, score, percentage, submittedAt FROM TestAttempt WHERE testId = ? AND userId = ? ORDER BY attemptNumber DESC LIMIT 1`)
        .bind(t.id, user.id)
        .first<Record<string, unknown>>();
      tests.push({
        ...t,
        isPublished: true,
        resultsPublished: Boolean(t.resultsPublished),
        allowRetake: Boolean(t.allowRetake),
        _count: { questions: Number(t.questionCount ?? 0) },
        latestAttempt: latest ?? null,
      });
    }
    return json({ tests, upcoming: [] });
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
    const announcements = await db
      .prepare(`SELECT id, title, body, createdAt, expiresAt FROM CampusAnnouncement WHERE active = 1 ORDER BY createdAt DESC LIMIT 10`)
      .all();
    return json({ items: [], announcements: announcements.results });
  }

  // Open / resume exam session
  const sessionMatch = pathname.match(/^\/api\/student\/tests\/([^/]+)\/session$/);
  if (sessionMatch && method === "GET") {
    const testId = sessionMatch[1]!;
    const test = await db.prepare(`SELECT * FROM Test WHERE id = ? AND isPublished = 1 LIMIT 1`).bind(testId).first<Record<string, unknown>>();
    if (!test) return json({ error: "Test not found or not published." }, 404);

    const existing = await db
      .prepare(`SELECT * FROM TestAttempt WHERE testId = ? AND userId = ? ORDER BY attemptNumber DESC LIMIT 1`)
      .bind(testId, user.id)
      .first<Record<string, unknown>>();

    const qRows = await db
      .prepare(`SELECT id, prompt, topic FROM Question WHERE testId = ? ORDER BY "order" ASC`)
      .bind(testId)
      .all<{ id: string; prompt: string; topic: string | null }>();

    if (existing && existing.status !== "IN_PROGRESS" && !test.allowRetake) {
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

    let attemptId = existing?.status === "IN_PROGRESS" ? String(existing.id) : "";
    let startedAt = existing?.status === "IN_PROGRESS" ? String(existing.startedAt) : new Date().toISOString();
    let endsAt =
      existing?.status === "IN_PROGRESS" && existing.endsAt
        ? String(existing.endsAt)
        : new Date(Date.now() + Number(test.durationMin ?? 30) * 60_000).toISOString();

    if (!attemptId) {
      attemptId = randomId();
      const attemptNumber = existing ? Number(existing.attemptNumber ?? 1) + 1 : 1;
      await db
        .prepare(
          `INSERT INTO TestAttempt (id, testId, userId, startedAt, endsAt, status, attemptNumber, openLock)
           VALUES (?, ?, ?, ?, ?, 'IN_PROGRESS', ?, ?)`
        )
        .bind(attemptId, testId, user.id, startedAt, endsAt, attemptNumber, `${user.id}:${testId}`)
        .run();
    }

    const questions = [];
    for (const q of qRows.results) {
      const opts = await db
        .prepare(`SELECT id, text FROM Option WHERE questionId = ?`)
        .bind(q.id)
        .all<{ id: string; text: string }>();
      questions.push({ ...q, options: opts.results });
    }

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
    const body = await readJson<{ answers?: Record<string, string> }>(request);
    const answers = body.answers ?? {};
    for (const [questionId, optionId] of Object.entries(answers)) {
      await db
        .prepare(
          `INSERT INTO StudentAnswer (id, attemptId, questionId, optionId)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(attemptId, questionId) DO UPDATE SET optionId = excluded.optionId`
        )
        .bind(randomId(), attemptId, questionId, optionId || null)
        .run();
    }
    return json({ ok: true });
  }

  // Proctor event
  const proctorMatch = pathname.match(/^\/api\/student\/attempts\/([^/]+)\/proctor$/);
  if (proctorMatch && method === "POST") {
    const attemptId = proctorMatch[1]!;
    const body = await readJson<{ event?: string }>(request);
    if (body.event === "TAB_SWITCH") {
      await db.prepare(`UPDATE TestAttempt SET tabSwitchCount = tabSwitchCount + 1 WHERE id = ? AND userId = ?`).bind(attemptId, user.id).run();
    } else if (body.event === "FULLSCREEN_EXIT") {
      await db.prepare(`UPDATE TestAttempt SET fullscreenExitCount = fullscreenExitCount + 1 WHERE id = ? AND userId = ?`).bind(attemptId, user.id).run();
    }
    return json({ ok: true });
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

    const body = await readJson<{ answers?: Record<string, string> }>(request);
    for (const [questionId, optionId] of Object.entries(body.answers ?? {})) {
      await db
        .prepare(
          `INSERT INTO StudentAnswer (id, attemptId, questionId, optionId)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(attemptId, questionId) DO UPDATE SET optionId = excluded.optionId`
        )
        .bind(randomId(), attemptId, questionId, optionId || null)
        .run();
    }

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
         SET status = 'SUBMITTED', submittedAt = CURRENT_TIMESTAMP, endedAt = CURRENT_TIMESTAMP, openLock = NULL, score = ?, percentage = ?
         WHERE id = ?`
      )
      .bind(Math.round(score), percentage, attemptId)
      .run();

    return json({ ok: true, attemptId, status: "SUBMITTED" });
  }

  // Fetch attempt result
  const resMatch = pathname.match(/^\/api\/student\/attempts\/([^/]+)\/result$/);
  if (resMatch && method === "GET") {
    const attemptId = resMatch[1]!;
    const attempt = await db
      .prepare(`SELECT a.*, t.title AS testTitle, t.resultsPublished, t.maxScore FROM TestAttempt a JOIN Test t ON t.id = a.testId WHERE a.id = ? AND a.userId = ? LIMIT 1`)
      .bind(attemptId, user.id)
      .first<Record<string, unknown>>();
    if (!attempt) return json({ error: "Not found" }, 404);
    if (!attempt.resultsPublished) {
      return json({
        resultsPublished: false,
        test: { id: attempt.testId, title: attempt.testTitle, resultsPublished: false },
        attempt: { id: attempt.id, submittedAt: attempt.submittedAt },
      });
    }
    return json({
      resultsPublished: true,
      test: { id: attempt.testId, title: attempt.testTitle, resultsPublished: true, maxScore: attempt.maxScore },
      attempt: {
        id: attempt.id,
        score: attempt.score,
        percentage: attempt.percentage,
        submittedAt: attempt.submittedAt,
      },
      questions: [],
    });
  }

  return null;
}
