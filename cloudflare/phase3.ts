import { cachedJson, type D1UserRow, hashPassword, purgeEdgeCache, randomId } from "./auth";
import { type D1Db, type D1PreparedStatement, isStaffOrAdmin } from "./phase2";

async function runBatched(db: D1Db, stmts: D1PreparedStatement[], chunkSize = 50): Promise<void> {
  for (let i = 0; i < stmts.length; i += chunkSize) {
    await db.batch(stmts.slice(i, i + chunkSize));
  }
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

function isAdmin(role: string): boolean {
  return role === "ADMIN" || role === "SUPER_ADMIN";
}

function formatClassLabel(u: {
  program?: unknown;
  level?: unknown;
  section?: unknown;
}): string {
  const parts: string[] = [];
  if (u.program) parts.push(String(u.program));
  if (u.level != null) parts.push(`Y${u.level}`);
  if (u.section) parts.push(`Sec ${u.section}`);
  return parts.join(" · ") || "—";
}

export async function handlePhase3Routes(
  request: Request,
  pathname: string,
  db: D1Db,
  user: D1UserRow,
  sessionId: string
): Promise<Response | null> {
  const method = request.method;
  const url = new URL(request.url);

  // --- Categories ---
  if (pathname === "/api/categories" && method === "GET") {
    return cachedJson(`${url.origin}/__cache/categories`, 300, async () => {
      const rows = await db
        .prepare(`SELECT id, name, description, parentId, sortOrder, active FROM QuestionCategory WHERE active = 1 ORDER BY sortOrder ASC, name ASC`)
        .all<Record<string, unknown>>();
      return { categories: rows.results };
    });
  }

  if (pathname === "/api/categories" && method === "POST") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const body = await readJson<{ name?: string; description?: string; parentId?: string | null }>(request);
    const name = String(body.name ?? "").trim();
    if (!name) return json({ error: "Category name is required." }, 400);
    const id = randomId();
    await db
      .prepare(`INSERT INTO QuestionCategory (id, name, description, parentId, sortOrder, active, createdAt) VALUES (?, ?, ?, ?, 0, 1, CURRENT_TIMESTAMP)`)
      .bind(id, name, body.description ?? null, body.parentId ?? null)
      .run();
    await purgeEdgeCache([`${url.origin}/__cache/categories`]);
    return json({ category: { id, name, description: body.description ?? null, parentId: body.parentId ?? null, active: true } }, 201);
  }

  // --- Question Banks ---
  if (pathname === "/api/question-banks" && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const showAll = url.searchParams.get("status") === "ALL";
    const rows = await db
      .prepare(
        `SELECT qb.*,
                u.name AS createdByName,
                u.email AS createdByEmail,
                (SELECT COUNT(*) FROM BankQuestion bq WHERE bq.bankId = qb.id) AS questionCount
         FROM QuestionBank qb
         LEFT JOIN User u ON u.id = qb.createdById
         ${showAll ? "" : "WHERE qb.status = 'ACTIVE'"}
         ORDER BY qb.updatedAt DESC`
      )
      .all<Record<string, unknown>>();

    const banks = rows.results.map((b) => ({
      ...b,
      _count: { questions: Number(b.questionCount ?? 0) },
      createdBy: b.createdByEmail
        ? { name: String(b.createdByName ?? ""), email: String(b.createdByEmail) }
        : undefined,
    }));
    return json({ banks });
  }

  if (pathname === "/api/question-banks" && method === "POST") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const body = await readJson<Record<string, unknown>>(request);
    const name = String(body.name ?? "").trim();
    if (!name) return json({ error: "Bank name is required." }, 400);
    const id = randomId();
    await db
      .prepare(
        `INSERT INTO QuestionBank (id, name, description, program, specialization, status, version, createdById, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, 'ACTIVE', 1, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
      )
      .bind(id, name, body.description ?? null, body.program ?? null, body.specialization ?? null, user.id)
      .run();
    return json({ bank: { id, name, status: "ACTIVE", version: 1, _count: { questions: 0 } } }, 201);
  }

  const qbMatch = pathname.match(/^\/api\/question-banks\/([^/]+)(?:\/(quality|export\.csv|questions|questions\/bulk|questions\/[^/]+))?$/);
  if (qbMatch) {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const bankId = qbMatch[1]!;
    const sub = qbMatch[2];

    if (sub === "quality" && method === "GET") {
      return json({ items: [], summary: { total: 0, flagged: 0 } });
    }

    if (sub === "export.csv" && method === "GET") {
      const qRows = await db.prepare(`SELECT * FROM BankQuestion WHERE bankId = ? ORDER BY createdAt ASC`).bind(bankId).all<Record<string, unknown>>();
      const allOpts = await db
        .prepare(
          `SELECT bo.questionId, bo.text, bo.isCorrect
           FROM BankOption bo
           JOIN BankQuestion bq ON bq.id = bo.questionId
           WHERE bq.bankId = ?`
        )
        .bind(bankId)
        .all<{ questionId: string; text: string; isCorrect: number }>();
      const optsByQ = new Map<string, { text: string; isCorrect: number }[]>();
      for (const o of allOpts.results) {
        const list = optsByQ.get(o.questionId) ?? [];
        list.push({ text: o.text, isCorrect: o.isCorrect });
        optsByQ.set(o.questionId, list);
      }
      const lines = ["Prompt,Option A,Option B,Option C,Option D,Correct,Difficulty,Marks,Topic"];
      for (const q of qRows.results) {
        const optList = optsByQ.get(String(q.id)) ?? [];
        const texts = [0, 1, 2, 3].map((idx) => `"${String(optList[idx]?.text ?? "").replace(/"/g, '""')}"`);
        const corrIdx = optList.findIndex((o) => o.isCorrect === 1);
        const corrLetter = corrIdx >= 0 ? String.fromCharCode(65 + corrIdx) : "A";
        lines.push([
          `"${String(q.prompt ?? "").replace(/"/g, '""')}"`,
          ...texts,
          corrLetter,
          String(q.difficulty ?? ""),
          String(q.marks ?? 1),
          `"${String(q.subCategory ?? "").replace(/"/g, '""')}"`,
        ].join(","));
      }
      return new Response(lines.join("\n"), {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="bank-${bankId}.csv"`,
        },
      });
    }

    if (sub === "questions/bulk" && method === "POST") {
      const body = await readJson<{ ids?: string[]; patch?: Record<string, unknown> }>(request);
      const ids = Array.isArray(body.ids) ? body.ids : [];
      const patch = body.patch ?? {};
      const stmts: D1PreparedStatement[] = [];
      for (const qid of ids) {
        if (typeof patch.status === "string") {
          stmts.push(db.prepare(`UPDATE BankQuestion SET status = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND bankId = ?`).bind(patch.status, qid, bankId));
        }
        if (typeof patch.difficulty === "string") {
          stmts.push(db.prepare(`UPDATE BankQuestion SET difficulty = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND bankId = ?`).bind(patch.difficulty, qid, bankId));
        }
        if (patch.marks != null) {
          stmts.push(db.prepare(`UPDATE BankQuestion SET marks = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND bankId = ?`).bind(Number(patch.marks), qid, bankId));
        }
      }
      if (stmts.length) await runBatched(db, stmts);
      return json({ updated: ids.length });
    }

    if (sub === "questions" && method === "POST") {
      const body = await readJson<{ questions?: Record<string, unknown>[]; prompt?: string; options?: unknown[]; correctIndex?: number }>(request);
      const list = Array.isArray(body.questions) ? body.questions : body.prompt ? [body as Record<string, unknown>] : [];
      const stmts: D1PreparedStatement[] = [];
      for (const q of list) {
        const qId = randomId();
        stmts.push(
          db
            .prepare(
              `INSERT INTO BankQuestion (id, bankId, prompt, questionType, categoryId, subCategory, difficulty, marks, explanation, tags, status, createdById, createdAt, updatedAt)
               VALUES (?, ?, ?, 'SINGLE_MCQ', ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
            )
            .bind(
              qId,
              bankId,
              String(q.prompt ?? ""),
              q.categoryId ?? null,
              q.topic ?? null,
              q.difficulty ?? null,
              Number(q.marks ?? 1),
              q.explanation ?? null,
              q.tags ?? null,
              user.id
            )
        );
        const opts = Array.isArray(q.options) ? q.options : [];
        const correctIdx = Number(q.correctIndex ?? 0);
        for (let i = 0; i < opts.length; i++) {
          const raw = opts[i];
          const text = typeof raw === "string" ? raw : String((raw as { text?: string })?.text ?? "");
          const isCorrect =
            typeof raw === "object" && raw !== null && "isCorrect" in raw
              ? Boolean((raw as { isCorrect?: boolean }).isCorrect)
              : i === correctIdx;
          stmts.push(
            db
              .prepare(`INSERT INTO BankOption (id, questionId, text, isCorrect) VALUES (?, ?, ?, ?)`)
              .bind(randomId(), qId, text, isCorrect ? 1 : 0)
          );
        }
      }
      if (stmts.length) await runBatched(db, stmts);
      return json({ ok: true, count: list.length }, 201);
    }

    if (sub?.startsWith("questions/") && method === "DELETE") {
      const qid = sub.replace("questions/", "");
      await db.prepare(`DELETE FROM BankQuestion WHERE id = ? AND bankId = ?`).bind(qid, bankId).run();
      return json({ ok: true });
    }

    if (!sub && method === "GET") {
      const bank = await db.prepare(`SELECT * FROM QuestionBank WHERE id = ? LIMIT 1`).bind(bankId).first<Record<string, unknown>>();
      if (!bank) return json({ error: "Question bank not found" }, 404);

      const pageParam = Number(url.searchParams.get("page") ?? 0);
      const limitParam = Number(url.searchParams.get("limit") ?? 0);
      const search = (url.searchParams.get("search") ?? "").trim();
      const diffFilter = (url.searchParams.get("difficulty") ?? "").trim();
      const statusFilter = (url.searchParams.get("status") ?? "").trim();

      let whereSql = `WHERE bankId = ?`;
      const whereBinds: unknown[] = [bankId];
      if (search) {
        whereSql += ` AND (prompt LIKE ? OR subCategory LIKE ?)`;
        whereBinds.push(`%${search}%`, `%${search}%`);
      }
      if (diffFilter) {
        whereSql += ` AND difficulty = ?`;
        whereBinds.push(diffFilter);
      }
      if (statusFilter && statusFilter !== "ALL") {
        whereSql += ` AND status = ?`;
        whereBinds.push(statusFilter);
      }

      const countRow = await db
        .prepare(`SELECT COUNT(*) AS c FROM BankQuestion ${whereSql}`)
        .bind(...whereBinds)
        .first<{ c: number }>();
      const totalQuestions = Number(countRow?.c ?? 0);

      const usePagination = pageParam > 0 || limitParam > 0;
      const limit = usePagination ? Math.min(200, Math.max(1, limitParam || 25)) : 200;
      const page = usePagination ? Math.max(1, pageParam || 1) : 1;
      const offset = (page - 1) * limit;

      const qRows = await db
        .prepare(`SELECT * FROM BankQuestion ${whereSql} ORDER BY createdAt DESC LIMIT ? OFFSET ?`)
        .bind(...whereBinds, limit, offset)
        .all<Record<string, unknown>>();

      const optsByQ = new Map<string, { id: string; text: string; isCorrect: boolean }[]>();
      if (qRows.results.length > 0) {
        const qIds = qRows.results.map((q) => String(q.id));
        const placeholders = qIds.map(() => "?").join(",");
        const allOpts = await db
          .prepare(`SELECT id, questionId, text, isCorrect FROM BankOption WHERE questionId IN (${placeholders})`)
          .bind(...qIds)
          .all<{ id: string; questionId: string; text: string; isCorrect: number }>();
        for (const o of allOpts.results) {
          const list = optsByQ.get(o.questionId) ?? [];
          list.push({ id: o.id, text: o.text, isCorrect: Boolean(o.isCorrect) });
          optsByQ.set(o.questionId, list);
        }
      }
      const questions = qRows.results.map((q) => ({
        ...q,
        options: optsByQ.get(String(q.id)) ?? [],
      }));
      return json({
        bank: { ...bank, questions },
        pagination: {
          page,
          limit,
          total: totalQuestions,
          totalPages: Math.max(1, Math.ceil(totalQuestions / limit)),
        },
      });
    }

    if (!sub && method === "PATCH") {
      const body = await readJson<Record<string, unknown>>(request);
      if (typeof body.status === "string") {
        await db.prepare(`UPDATE QuestionBank SET status = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = ?`).bind(body.status, bankId).run();
      }
      return json({ ok: true });
    }

    if (!sub && method === "DELETE") {
      await db.prepare(`DELETE FROM QuestionBank WHERE id = ?`).bind(bankId).run();
      return json({ ok: true });
    }
  }

  // --- Leaderboard ---
  if (
    (pathname === "/api/admin/leaderboard" ||
      pathname === "/api/staff/leaderboard" ||
      pathname === "/api/student/leaderboard") &&
    method === "GET"
  ) {
    const scope = url.searchParams.get("scope") || "overall";
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 100)));
    const page = Math.max(1, Number(url.searchParams.get("page") ?? 1));
    const offset = (page - 1) * limit;

    const [aggRows, countRow] = await Promise.all([
      db
        .prepare(
          `SELECT a.userId, u.name, u.email, u.rollNo, u.program, u.level, u.section,
                  COUNT(*) AS scoredTests,
                  ROUND(AVG(a.percentage), 1) AS averagePercent,
                  ROUND(MAX(a.percentage), 1) AS bestPercent
           FROM TestAttempt a
           JOIN User u ON u.id = a.userId
           JOIN Test t ON t.id = a.testId
           WHERE a.status IN ('SUBMITTED', 'AUTO_SUBMITTED') AND a.percentage IS NOT NULL AND t.resultsPublished = 1
           GROUP BY a.userId
           ORDER BY averagePercent DESC
           LIMIT ? OFFSET ?`
        )
        .bind(limit, offset)
        .all<Record<string, unknown>>(),
      db
        .prepare(
          `SELECT COUNT(DISTINCT a.userId) AS c
           FROM TestAttempt a
           JOIN Test t ON t.id = a.testId
           WHERE a.status IN ('SUBMITTED', 'AUTO_SUBMITTED') AND a.percentage IS NOT NULL AND t.resultsPublished = 1`
        )
        .first<{ c: number }>(),
    ]);
    const total = Number(countRow?.c ?? 0);

    const rows = aggRows.results.map((u, idx) => ({
      rank: offset + idx + 1,
      userId: String(u.userId),
      name: String(u.name ?? ""),
      email: String(u.email ?? ""),
      rollNo: (u.rollNo as string | null) ?? null,
      classLabel: formatClassLabel(u),
      averagePercent: Number(u.averagePercent ?? 0),
      bestPercent: Number(u.bestPercent ?? 0),
      scoredTests: Number(u.scoredTests ?? 0),
      section: (u.section as string | null) ?? null,
    }));

    return json({
      scope,
      rows,
      groups: [],
      you: rows.find((r) => r.userId === user.id) ?? null,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  }

  // --- Students & Staff Rosters ---
  if ((pathname === "/api/admin/students-roster" || pathname === "/api/staff/students") && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const q = (url.searchParams.get("q") ?? "").trim();
    const programFilter = (url.searchParams.get("program") ?? "").trim();
    const pageParam = Number(url.searchParams.get("page") ?? 0);
    const limitParam = Number(url.searchParams.get("limit") ?? 0);
    const limit = limitParam > 0 ? Math.min(200, limitParam) : 100;
    const page = pageParam > 0 ? pageParam : 1;
    const offset = (page - 1) * limit;

    let whereSql = `WHERE u.role = 'STUDENT' AND u.isActive = 1`;
    const binds: unknown[] = [];
    if (programFilter) {
      whereSql += ` AND u.program = ?`;
      binds.push(programFilter);
    }
    if (q) {
      whereSql += ` AND (u.name LIKE ? OR u.email LIKE ? OR u.rollNo LIKE ?)`;
      binds.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }

    const countRow = await db
      .prepare(`SELECT COUNT(*) AS c FROM User u ${whereSql}`)
      .bind(...binds)
      .first<{ c: number }>();
    const totalStudents = Number(countRow?.c ?? 0);

    const rosterRows = await db
      .prepare(
        `SELECT u.id, u.name, u.email, u.rollNo, u.program, u.level, u.section,
                COUNT(a.id) AS submitted,
                AVG(a.percentage) AS avgPct,
                MAX(a.percentage) AS bestPct,
                MAX(a.submittedAt) AS lastAt
         FROM User u
         LEFT JOIN TestAttempt a ON a.userId = u.id AND a.status IN ('SUBMITTED', 'AUTO_SUBMITTED')
         ${whereSql}
         GROUP BY u.id
         ORDER BY u.rollNo ASC, u.name ASC
         LIMIT ? OFFSET ?`
      )
      .bind(...binds, limit, offset)
      .all<Record<string, unknown>>();

    const students = rosterRows.results.map((s) => ({
      id: s.id,
      name: s.name,
      email: s.email,
      rollNo: s.rollNo ?? null,
      program: s.program ?? null,
      classLabel: formatClassLabel(s),
      submitted: Number(s.submitted ?? 0),
      scored: s.avgPct != null ? Number(s.submitted ?? 0) : 0,
      averagePercent: s.avgPct != null ? Math.round(Number(s.avgPct) * 10) / 10 : null,
      bestPercent: s.bestPct != null ? Math.round(Number(s.bestPct) * 10) / 10 : null,
      lastSubmittedAt: (s.lastAt as string | null) ?? null,
    }));

    return json({
      students,
      totals: {
        students: totalStudents,
        withScores: students.filter((s) => s.averagePercent != null).length,
      },
      pagination: {
        page,
        limit,
        total: totalStudents,
        totalPages: Math.max(1, Math.ceil(totalStudents / limit)),
      },
    });
  }

  if (pathname === "/api/admin/students/import" && method === "POST") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const body = await readJson<{
      students?: Record<string, unknown>[];
      defaultPassword?: string;
      mustChangePassword?: boolean;
    }>(request);
    const list = Array.isArray(body.students) ? body.students : [];
    const defaultPwd = String(body.defaultPassword ?? "TempPass1");
    if (defaultPwd.length < 8) {
      return json({ error: "Default password must be at least 8 characters." }, 400);
    }
    const defaultHash = hashPassword(defaultPwd);
    const mustChange = body.mustChangePassword === false ? 0 : 1;

    let created = 0;
    let updated = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (let i = 0; i < list.length; i++) {
      const row = list[i]!;
      const email = String(row.email ?? "").trim().toLowerCase();
      const name = String(row.name ?? "").trim();
      const role = String(row.role ?? "STUDENT").toUpperCase();
      if (!email || !name) {
        skipped++;
        errors.push(`Row ${i + 1}: missing email or name`);
        continue;
      }
      const existing = await db.prepare(`SELECT id FROM User WHERE email = ? LIMIT 1`).bind(email).first<{ id: string }>();
      if (existing) {
        await db
          .prepare(
            `UPDATE User SET name = ?, role = ?, program = ?, levelType = ?, level = ?, section = ?, rollNo = ?, isActive = 1 WHERE id = ?`
          )
          .bind(
            name,
            role,
            row.program ?? null,
            row.levelType ?? null,
            row.level ?? null,
            row.section ?? null,
            row.rollNo ?? null,
            existing.id
          )
          .run();
        updated++;
      } else {
        await db
          .prepare(
            `INSERT INTO User (id, email, passwordHash, mustChangePassword, failedLoginCount, tokenVersion, name, role, program, levelType, level, section, rollNo, isActive, totpEnabled, createdAt)
             VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, 1, 0, CURRENT_TIMESTAMP)`
          )
          .bind(
            randomId(),
            email,
            defaultHash,
            mustChange,
            name,
            role,
            row.program ?? null,
            row.levelType ?? null,
            row.level ?? null,
            row.section ?? null,
            row.rollNo ?? null
          )
          .run();
        created++;
      }
    }

    return json({ ok: true, created, updated, skipped, errors });
  }

  if (pathname === "/api/admin/students" && method === "GET") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const rows = await db.prepare(`SELECT id, email, name, program, levelType, level, section, rollNo, isActive FROM User WHERE role = 'STUDENT' ORDER BY name ASC`).all();
    return json({ students: rows.results });
  }

  if (pathname === "/api/admin/staff" && method === "GET") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const rows = await db.prepare(`SELECT id, email, name, role, program, levelType, level, section, isActive FROM User WHERE role IN ('STAFF', 'FACULTY') ORDER BY name ASC`).all();
    return json({ staff: rows.results });
  }

  if (pathname === "/api/admin/assignments" && method === "GET") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const rows = await db.prepare(`SELECT * FROM StaffAssignment ORDER BY createdAt DESC`).all();
    return json({ assignments: rows.results });
  }

  if (pathname === "/api/admin/branch-scopes" && method === "GET") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const rows = await db.prepare(`SELECT * FROM StaffBranchScope ORDER BY createdAt DESC`).all();
    return json({ scopes: rows.results });
  }

  // --- Admin User Detail / Update / Delete / Active / Unlock ---
  const userActionMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)(?:\/(set-active|unlock|tests))?$/);
  if (userActionMatch) {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const targetId = userActionMatch[1]!;
    const sub = userActionMatch[2];

    if (sub === "set-active" && method === "POST") {
      const body = await readJson<{ isActive?: boolean }>(request);
      await db.prepare(`UPDATE User SET isActive = ? WHERE id = ?`).bind(body.isActive ? 1 : 0, targetId).run();
      return json({ ok: true });
    }
    if (sub === "unlock" && method === "POST") {
      await db.prepare(`UPDATE User SET failedLoginCount = 0, lockedUntil = NULL WHERE id = ?`).bind(targetId).run();
      return json({ ok: true });
    }
    if (sub === "tests" && method === "GET") {
      const target = await db.prepare(`SELECT id, role, program, level, section FROM User WHERE id = ? LIMIT 1`).bind(targetId).first<Record<string, unknown>>();
      if (!target) return json({ error: "User not found" }, 404);

      const attRows = await db
        .prepare(
          `SELECT a.id, a.startedAt, a.submittedAt, a.score, a.retakeAllowed,
                  t.id AS testId, t.title, t.assessmentType, t.resultsPublished, t.maxScore,
                  c.id AS creatorId, c.name AS creatorName, c.role AS creatorRole
           FROM TestAttempt a
           JOIN Test t ON t.id = a.testId
           LEFT JOIN User c ON c.id = t.createdById
           WHERE a.userId = ?
           ORDER BY a.startedAt DESC`
        )
        .bind(targetId)
        .all<Record<string, unknown>>();

      const attempts = attRows.results.map((a) => ({
        id: String(a.id),
        startedAt: String(a.startedAt),
        submittedAt: (a.submittedAt as string | null) ?? null,
        score: a.score != null ? Number(a.score) : null,
        retakeAllowed: Boolean(a.retakeAllowed),
        maxScore: Number(a.maxScore ?? 100),
        test: {
          id: String(a.testId),
          title: String(a.title ?? ""),
          assessmentType: String(a.assessmentType ?? "APTITUDE"),
          resultsPublished: Boolean(a.resultsPublished),
          createdBy: {
            id: String(a.creatorId ?? ""),
            name: String(a.creatorName ?? "Admin"),
            role: String(a.creatorRole ?? "ADMIN"),
          },
        },
      }));

      const assignedRows = await db
        .prepare(
          `SELECT t.*, c.name AS creatorName, c.role AS creatorRole,
                  (SELECT COUNT(*) FROM Question q WHERE q.testId = t.id) AS questionCount
           FROM Test t
           LEFT JOIN User c ON c.id = t.createdById
           WHERE t.isPublished = 1
           ORDER BY t.createdAt DESC`
        )
        .all<Record<string, unknown>>();

      const assignedTests = assignedRows.results.map((t) => ({
        id: String(t.id),
        title: String(t.title ?? ""),
        assessmentType: String(t.assessmentType ?? "APTITUDE"),
        maxScore: Number(t.maxScore ?? 100),
        durationMin: Number(t.durationMin ?? 30),
        questionCount: Number(t.questionCount ?? 0),
        resultsPublished: Boolean(t.resultsPublished),
        availableFrom: (t.availableFrom as string | null) ?? null,
        availableUntil: (t.availableUntil as string | null) ?? null,
        audience: formatClassLabel(t),
        createdBy: {
          id: String(t.createdById ?? ""),
          name: String(t.creatorName ?? "Admin"),
          role: String(t.creatorRole ?? "ADMIN"),
        },
        latestAttempt: attempts.find((a) => a.test.id === t.id)
          ? {
              id: attempts.find((a) => a.test.id === t.id)!.id,
              startedAt: attempts.find((a) => a.test.id === t.id)!.startedAt,
              submittedAt: attempts.find((a) => a.test.id === t.id)!.submittedAt,
              score: attempts.find((a) => a.test.id === t.id)!.score,
              retakeAllowed: attempts.find((a) => a.test.id === t.id)!.retakeAllowed,
            }
          : null,
      }));

      const uploadedRows = await db
        .prepare(
          `SELECT t.*,
                  (SELECT COUNT(*) FROM Question q WHERE q.testId = t.id) AS questionCount,
                  (SELECT COUNT(*) FROM TestAttempt a WHERE a.testId = t.id) AS attemptCount
           FROM Test t WHERE t.createdById = ? ORDER BY t.createdAt DESC`
        )
        .bind(targetId)
        .all<Record<string, unknown>>();

      const uploadedTests = uploadedRows.results.map((t) => ({
        id: String(t.id),
        title: String(t.title ?? ""),
        assessmentType: String(t.assessmentType ?? "APTITUDE"),
        maxScore: Number(t.maxScore ?? 100),
        durationMin: Number(t.durationMin ?? 30),
        questionCount: Number(t.questionCount ?? 0),
        attemptCount: Number(t.attemptCount ?? 0),
        isPublished: Boolean(t.isPublished),
        resultsPublished: Boolean(t.resultsPublished),
        availableFrom: (t.availableFrom as string | null) ?? null,
        availableUntil: (t.availableUntil as string | null) ?? null,
        audience: formatClassLabel(t),
        createdAt: String(t.createdAt ?? ""),
      }));

      return json({
        role: String(target.role ?? "STUDENT"),
        attempts,
        assignedTests,
        uploadedTests,
      });
    }
    if (!sub && method === "GET") {
      const u = await db.prepare(`SELECT id, email, name, role, program, levelType, level, section, rollNo, isActive, createdAt FROM User WHERE id = ? LIMIT 1`).bind(targetId).first<Record<string, unknown>>();
      if (!u) return json({ error: "User not found" }, 404);
      return json({ user: { ...u, isActive: Boolean(u.isActive) } });
    }
    if (!sub && (method === "PATCH" || method === "PUT")) {
      const body = await readJson<Record<string, unknown>>(request);
      const existing = await db
        .prepare(`SELECT id, email, name, role, program, levelType, level, section, rollNo FROM User WHERE id = ? LIMIT 1`)
        .bind(targetId)
        .first<Record<string, unknown>>();
      if (!existing) return json({ error: "User not found" }, 404);

      const nextEmail =
        typeof body.email === "string" && body.email.trim()
          ? body.email.trim().toLowerCase()
          : String(existing.email);
      if (nextEmail !== String(existing.email)) {
        const dup = await db
          .prepare(`SELECT id FROM User WHERE email = ? AND id != ? LIMIT 1`)
          .bind(nextEmail, targetId)
          .first<{ id: string }>();
        if (dup) return json({ error: "Another account already uses this email." }, 409);
      }

      const nextName =
        typeof body.name === "string" && body.name.trim()
          ? body.name.trim()
          : String(existing.name);
      const nextRole =
        typeof body.role === "string" && body.role.trim()
          ? body.role.trim()
          : String(existing.role);
      const nextProgram =
        "program" in body ? (body.program ? String(body.program) : null) : (existing.program ?? null);
      const nextLevelType =
        "levelType" in body ? (body.levelType ? String(body.levelType) : null) : (existing.levelType ?? null);
      const nextLevel =
        "level" in body
          ? body.level !== null && body.level !== ""
            ? Number(body.level)
            : null
          : (existing.level ?? null);
      const nextSection =
        "section" in body ? (body.section ? String(body.section).trim() : null) : (existing.section ?? null);
      const nextRollNo =
        "rollNo" in body
          ? typeof body.rollNo === "string"
            ? body.rollNo.trim() || null
            : null
          : (existing.rollNo ?? null);

      await db
        .prepare(
          `UPDATE User
           SET name = ?, email = ?, role = ?, program = ?, levelType = ?, level = ?, section = ?, rollNo = ?
           WHERE id = ?`
        )
        .bind(nextName, nextEmail, nextRole, nextProgram, nextLevelType, nextLevel, nextSection, nextRollNo, targetId)
        .run();

      if (typeof body.password === "string" && body.password.trim()) {
        if (body.password.length < 8) {
          return json({ error: "Password must be at least 8 characters." }, 400);
        }
        await db
          .prepare(`UPDATE User SET passwordHash = ? WHERE id = ?`)
          .bind(hashPassword(body.password), targetId)
          .run();
      }

      const updated = await db
        .prepare(`SELECT id, email, name, role, program, levelType, level, section, rollNo, isActive, createdAt FROM User WHERE id = ? LIMIT 1`)
        .bind(targetId)
        .first<Record<string, unknown>>();
      return json({
        ok: true,
        user: updated ? { ...updated, isActive: Boolean(updated.isActive) } : null,
      });
    }
    if (!sub && method === "DELETE") {
      if (targetId === user.id) return json({ error: "Cannot delete your own admin account." }, 400);
      await db.prepare(`DELETE FROM TestAttempt WHERE userId = ?`).bind(targetId).run();
      await db.prepare(`DELETE FROM User WHERE id = ?`).bind(targetId).run();
      return json({ ok: true });
    }
  }

  // --- Staff Dashboard Summary / Analytics / Notifications ---
  if (pathname === "/api/staff/dashboard-summary" && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const drafts = await db.prepare(`SELECT COUNT(*) AS c FROM Test WHERE isPublished = 0`).first<{ c: number }>();
    const awaiting = await db.prepare(`SELECT COUNT(*) AS c FROM Test WHERE isPublished = 1 AND resultsPublished = 0`).first<{ c: number }>();
    const subs = await db.prepare(`SELECT COUNT(*) AS c FROM TestAttempt WHERE status IN ('SUBMITTED', 'AUTO_SUBMITTED')`).first<{ c: number }>();
    const cohorts = user.program
      ? [{ program: user.program, levelType: user.levelType, level: user.level, section: user.section, wholeProgram: !user.level }]
      : [];
    return json({
      draftTests: Number(drafts?.c ?? 0),
      publishedAwaitingResults: Number(awaiting?.c ?? 0),
      testsWithPendingAttempts: 0,
      pendingSubmissions: Number(subs?.c ?? 0),
      managedPrograms: user.program ? [user.program] : [],
      managedCohorts: cohorts,
    });
  }

  if ((pathname === "/api/staff/analytics" || pathname === "/api/admin/analytics") && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const testIdFilter = url.searchParams.get("testId") ?? "";
    const programFilter = url.searchParams.get("program") ?? "";
    const passRatio = Math.min(1, Math.max(0.01, Number(url.searchParams.get("passRatio") ?? 0.5) || 0.5));
    const passPct = passRatio * 100;

    const attRows = await db
      .prepare(
        `SELECT a.id, a.testId, a.percentage, a.proctorFlagged,
                t.title AS testTitle,
                u.program, u.level, u.section
         FROM TestAttempt a
         JOIN Test t ON t.id = a.testId
         JOIN User u ON u.id = a.userId
         WHERE a.status IN ('SUBMITTED', 'AUTO_SUBMITTED')`
      )
      .all<Record<string, unknown>>();

    const filtered = attRows.results.filter((r) => {
      if (testIdFilter && r.testId !== testIdFilter) return false;
      if (programFilter && r.program !== programFilter) return false;
      return true;
    });

    const scored = filtered.filter((r) => r.percentage != null);
    const averagePercent = scored.length
      ? Math.round((scored.reduce((s, r) => s + Number(r.percentage ?? 0), 0) / scored.length) * 10) / 10
      : null;
    const passRate = scored.length
      ? Math.round((scored.filter((r) => Number(r.percentage ?? 0) >= passPct).length / scored.length) * 1000) / 10
      : null;
    const flaggedAttempts = filtered.filter((r) => Boolean(r.proctorFlagged)).length;

    const byTestMap = new Map<string, { title: string; rows: Record<string, unknown>[] }>();
    const classMap = new Map<string, { label: string; rows: Record<string, unknown>[] }>();

    for (const r of filtered) {
      const tid = String(r.testId);
      const tEntry = byTestMap.get(tid) ?? { title: String(r.testTitle ?? ""), rows: [] };
      tEntry.rows.push(r);
      byTestMap.set(tid, tEntry);

      const cKey = `${r.program ?? "NONE"}:${r.level ?? ""}:${r.section ?? ""}`;
      const cLabel = formatClassLabel(r);
      const cEntry = classMap.get(cKey) ?? { label: cLabel, rows: [] };
      cEntry.rows.push(r);
      classMap.set(cKey, cEntry);
    }

    const byTest = Array.from(byTestMap.entries()).map(([testId, entry]) => {
      const s = entry.rows.filter((r) => r.percentage != null);
      const avg = s.length ? Math.round((s.reduce((sum, r) => sum + Number(r.percentage ?? 0), 0) / s.length) * 10) / 10 : 0;
      const pr = s.length ? Math.round((s.filter((r) => Number(r.percentage ?? 0) >= passPct).length / s.length) * 1000) / 10 : 0;
      return {
        testId,
        title: entry.title,
        attempts: entry.rows.length,
        averagePercent: avg,
        passRate: pr,
        flaggedAttempts: entry.rows.filter((r) => Boolean(r.proctorFlagged)).length,
      };
    });

    const classAverages = Array.from(classMap.entries()).map(([key, entry]) => {
      const s = entry.rows.filter((r) => r.percentage != null);
      const avg = s.length ? Math.round((s.reduce((sum, r) => sum + Number(r.percentage ?? 0), 0) / s.length) * 10) / 10 : 0;
      const pr = s.length ? Math.round((s.filter((r) => Number(r.percentage ?? 0) >= passPct).length / s.length) * 1000) / 10 : 0;
      return {
        key,
        label: entry.label,
        attempts: entry.rows.length,
        averagePercent: avg,
        passRate: pr,
      };
    });

    const bands = [
      { label: "0–39%", min: 0, max: 39, count: 0 },
      { label: "40–59%", min: 40, max: 59, count: 0 },
      { label: "60–79%", min: 60, max: 79, count: 0 },
      { label: "80–100%", min: 80, max: 100, count: 0 },
    ];
    for (const r of scored) {
      const p = Number(r.percentage ?? 0);
      const band = bands.find((b) => p >= b.min && p <= b.max) ?? bands[3]!;
      band.count++;
    }

    return json({
      passRatio,
      summary: {
        submittedAttempts: filtered.length,
        averagePercent,
        passRate,
        flaggedAttempts,
        testsIncluded: byTest.length,
      },
      classAverages,
      weakTopics: [],
      byTest,
      scoreDistribution: bands,
    });
  }

  if (pathname === "/api/student/analytics" && method === "GET") {
    const rows = await db
      .prepare(
        `SELECT a.id, a.testId, a.score, a.percentage, a.submittedAt, t.title, t.maxScore, t.passPercentage
         FROM TestAttempt a
         JOIN Test t ON t.id = a.testId
         WHERE a.userId = ? AND a.status IN ('SUBMITTED', 'AUTO_SUBMITTED') AND t.resultsPublished = 1 AND a.percentage IS NOT NULL
         ORDER BY a.submittedAt ASC`
      )
      .bind(user.id)
      .all<Record<string, unknown>>();

    const list = rows.results;
    const pcts = list.map((r) => Number(r.percentage ?? 0));
    const avg = pcts.length ? Math.round((pcts.reduce((s, p) => s + p, 0) / pcts.length) * 10) / 10 : null;
    const bestRow = list.reduce<Record<string, unknown> | null>(
      (best, cur) => (!best || Number(cur.percentage ?? 0) > Number(best.percentage ?? 0) ? cur : best),
      null
    );
    const passCount = list.filter((r) => Number(r.percentage ?? 0) >= Number(r.passPercentage ?? 50)).length;

    return json({
      summary: {
        scoredTests: list.length,
        averagePercent: avg,
        bestPercent: bestRow ? Math.round(Number(bestRow.percentage ?? 0) * 10) / 10 : null,
        bestTitle: bestRow ? String(bestRow.title ?? "") : null,
        passRate: list.length ? Math.round((passCount / list.length) * 100) : null,
        passMark: 50,
      },
      trend: list.map((r) => ({
        id: String(r.id),
        label: String(r.title ?? ""),
        percent: Math.round(Number(r.percentage ?? 0)),
        submittedAt: String(r.submittedAt ?? ""),
      })),
      byTest: list.map((r) => ({
        id: String(r.id),
        testId: String(r.testId),
        title: String(r.title ?? ""),
        percent: Math.round(Number(r.percentage ?? 0)),
        score: Number(r.score ?? 0),
        maxScore: Number(r.maxScore ?? 100),
      })),
      scoreDistribution: [],
    });
  }

  if (pathname === "/api/staff/notifications" && method === "GET") {
    return json({ items: [] });
  }

  // --- College Settings & Academic Admin ---
  if (pathname === "/api/college-settings" && method === "GET") {
    return cachedJson(`${url.origin}/__cache/college-settings`, 300, async () => {
      const cs = await db.prepare(`SELECT * FROM CollegeSettings WHERE id = 'default' LIMIT 1`).first<Record<string, unknown>>();
      return {
        settings: cs ?? {
          id: "default",
          name: "G.P. Pharmacy College",
          shortName: "GP Pharmacy",
          tagline: "The Future of Pharmacy",
          emailDomain: "gppharmacy.edu",
          batchYears: "2023,2024,2025,2026,2027",
        },
      };
    });
  }

  if (pathname === "/api/college-settings" && (method === "PUT" || method === "PATCH")) {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const body = await readJson<Record<string, unknown>>(request);
    await db
      .prepare(
        `UPDATE CollegeSettings SET name = ?, shortName = ?, tagline = ?, emailDomain = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = 'default'`
      )
      .bind(
        String(body.name ?? "G.P. Pharmacy College"),
        String(body.shortName ?? "GP Pharmacy"),
        String(body.tagline ?? "The Future of Pharmacy"),
        String(body.emailDomain ?? "gppharmacy.edu")
      )
      .run();
    await purgeEdgeCache([
      `${url.origin}/__cache/college-settings`,
      `${url.origin}/__cache/settings-public`,
      `${url.origin}/__cache/academic-catalog`,
    ]);
    const cs = await db.prepare(`SELECT * FROM CollegeSettings WHERE id = 'default' LIMIT 1`).first();
    return json({ settings: cs });
  }

  if (pathname === "/api/admin/academic/summary" && method === "GET") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const program = url.searchParams.get("program") ?? "";
    const year = Number(url.searchParams.get("year") ?? 0);
    // Batch joining year maps to level (e.g. currentYear - joiningYear + 1) or matches all students in program if level is null
    const currentYear = new Date().getFullYear();
    const estimatedLevel = year > 2000 ? Math.max(1, currentYear - year + 1) : null;

    const stuRows = await db
      .prepare(
        estimatedLevel
          ? `SELECT id, isActive FROM User WHERE role = 'STUDENT' AND program = ? AND (level = ? OR level IS NULL)`
          : `SELECT id, isActive FROM User WHERE role = 'STUDENT' AND program = ?`
      )
      .bind(...(estimatedLevel ? [program, estimatedLevel] : [program]))
      .all<{ id: string; isActive: number }>();

    const students = stuRows.results.length;
    const activeStudents = stuRows.results.filter((s) => s.isActive === 1).length;

    const testRow = await db
      .prepare(`SELECT COUNT(*) AS c FROM Test WHERE program = ? OR program IS NULL`)
      .bind(program)
      .first<{ c: number }>();

    const stuIds = stuRows.results.map((s) => s.id);
    let submittedAttempts = 0;
    let passedAttempts = 0;
    let averagePercent: number | null = null;
    if (stuIds.length > 0) {
      const placeholders = stuIds.map(() => "?").join(",");
      const attRows = await db
        .prepare(
          `SELECT a.percentage, t.passPercentage
           FROM TestAttempt a JOIN Test t ON t.id = a.testId
           WHERE a.userId IN (${placeholders}) AND a.status IN ('SUBMITTED', 'AUTO_SUBMITTED')`
        )
        .bind(...stuIds)
        .all<{ percentage: number | null; passPercentage: number | null }>();
      submittedAttempts = attRows.results.length;
      const scored = attRows.results.filter((a) => a.percentage != null);
      if (scored.length > 0) {
        averagePercent =
          Math.round((scored.reduce((s, a) => s + Number(a.percentage ?? 0), 0) / scored.length) * 10) / 10;
        passedAttempts = scored.filter(
          (a) => Number(a.percentage ?? 0) >= Number(a.passPercentage ?? 50)
        ).length;
      }
    }

    return json({
      students,
      activeStudents,
      tests: Number(testRow?.c ?? 0),
      submittedAttempts,
      averagePercent,
      passedAttempts,
    });
  }

  if (pathname === "/api/admin/academic/batches" && method === "POST") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const body = await readJson<{ year?: number }>(request);
    const year = Number(body.year);
    const cs = await db.prepare(`SELECT batchYears FROM CollegeSettings WHERE id = 'default' LIMIT 1`).first<{ batchYears: string }>();
    const set = new Set((cs?.batchYears ?? "2023,2024,2025,2026,2027").split(",").map((s) => Number(s.trim())).filter(Boolean));
    if (Number.isFinite(year) && year > 2000) set.add(year);
    const sorted = Array.from(set).sort((a, b) => a - b);
    await db.prepare(`UPDATE CollegeSettings SET batchYears = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = 'default'`).bind(sorted.join(",")).run();
    return json({ batchYears: sorted });
  }

  // --- Sessions ---
  if (pathname === "/api/auth/sessions" && method === "GET") {
    const rows = await db
      .prepare(`SELECT id, createdAt, lastSeenAt, expiresAt, userAgent, ip FROM Session WHERE userId = ? AND revokedAt IS NULL ORDER BY lastSeenAt DESC`)
      .bind(user.id)
      .all<Record<string, unknown>>();
    return json({
      sessions: rows.results.map((s) => ({ ...s, current: s.id === sessionId })),
    });
  }

  if (pathname === "/api/auth/sessions/revoke-others" && method === "POST") {
    await db
      .prepare(`UPDATE Session SET revokedAt = CURRENT_TIMESTAMP, revokeReason = 'REVOKE_OTHERS' WHERE userId = ? AND id != ? AND revokedAt IS NULL`)
      .bind(user.id, sessionId)
      .run();
    return json({ ok: true, revoked: 1 });
  }

  if (pathname.startsWith("/api/auth/sessions/") && method === "DELETE") {
    const sid = pathname.replace("/api/auth/sessions/", "");
    await db
      .prepare(`UPDATE Session SET revokedAt = CURRENT_TIMESTAMP, revokeReason = 'USER_REVOKED' WHERE id = ? AND userId = ?`)
      .bind(sid, user.id)
      .run();
    return json({ ok: true, signedOut: sid === sessionId });
  }

  return null;
}
