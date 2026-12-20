import { cachedJson, type D1UserRow, randomId } from "./auth";
import { type D1Db, isStaffOrAdmin } from "./phase2";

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

function csvCell(val: unknown): string {
  let s = String(val ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export async function handlePhase4Routes(
  request: Request,
  pathname: string,
  db: D1Db,
  user: D1UserRow
): Promise<Response | null> {
  const method = request.method;
  const url = new URL(request.url);

  // --- Staff Roster / Assignments / Branch Scopes ---
  const staffRosterMatch = pathname.match(/^\/api\/admin\/staff\/([^/]+)\/roster$/);
  if (staffRosterMatch && method === "GET") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const staffId = staffRosterMatch[1]!;
    const assignments = await db
      .prepare(
        `SELECT sa.id, sa.studentId, u.name, u.email, u.program, u.level, u.section, u.rollNo
         FROM StaffAssignment sa JOIN User u ON u.id = sa.studentId WHERE sa.staffId = ?`
      )
      .bind(staffId)
      .all();
    const scopes = await db
      .prepare(`SELECT * FROM StaffBranchScope WHERE staffId = ?`)
      .bind(staffId)
      .all();
    return json({ assignments: assignments.results, scopes: scopes.results });
  }

  if (pathname === "/api/admin/assignments" && method === "POST") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const body = await readJson<{ staffId?: string; studentIds?: string[]; studentId?: string }>(request);
    const staffId = String(body.staffId ?? "");
    const ids = Array.isArray(body.studentIds) ? body.studentIds : body.studentId ? [body.studentId] : [];
    let added = 0;
    for (const sid of ids) {
      await db
        .prepare(`INSERT OR IGNORE INTO StaffAssignment (id, staffId, studentId, createdAt) VALUES (?, ?, ?, CURRENT_TIMESTAMP)`)
        .bind(randomId(), staffId, sid)
        .run();
      added++;
    }
    return json({ ok: true, added }, 201);
  }

  if (pathname.startsWith("/api/admin/assignments/") && method === "DELETE") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const id = pathname.replace("/api/admin/assignments/", "");
    await db.prepare(`DELETE FROM StaffAssignment WHERE id = ?`).bind(id).run();
    return json({ ok: true });
  }

  if ((pathname === "/api/admin/branch-scopes" || pathname === "/api/admin/assign-branch") && method === "POST") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const body = await readJson<{ staffId?: string; program?: string; levelType?: string; level?: number; section?: string }>(request);
    const staffId = String(body.staffId ?? "");
    const program = String(body.program ?? "");
    if (!staffId || !program) return json({ error: "staffId and program are required." }, 400);
    const scopeKey = `${program}:${body.levelType ?? ""}:${body.level ?? ""}:${body.section ?? ""}`;
    await db
      .prepare(
        `INSERT OR IGNORE INTO StaffBranchScope (id, staffId, program, levelType, level, section, scopeKey, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
      )
      .bind(randomId(), staffId, program, body.levelType ?? null, body.level ?? null, body.section ?? null, scopeKey)
      .run();
    return json({ ok: true }, 201);
  }

  if (pathname.startsWith("/api/admin/branch-scopes/") && method === "DELETE") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const id = pathname.replace("/api/admin/branch-scopes/", "");
    await db.prepare(`DELETE FROM StaffBranchScope WHERE id = ?`).bind(id).run();
    return json({ ok: true });
  }

  // --- Student Promote ---
  if (pathname === "/api/admin/students/promote/preview" && method === "GET") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const program = url.searchParams.get("program") ?? "";
    const level = Number(url.searchParams.get("level") ?? 1);
    const rows = await db
      .prepare(`SELECT id, name, email, program, level, section, rollNo FROM User WHERE role = 'STUDENT' AND program = ? AND level = ? AND isActive = 1`)
      .bind(program, level)
      .all();
    return json({ count: rows.results.length, students: rows.results });
  }

  if (pathname === "/api/admin/students/promote" && method === "POST") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const body = await readJson<{ program?: string; fromLevel?: number; toLevel?: number }>(request);
    await db
      .prepare(`UPDATE User SET level = ? WHERE role = 'STUDENT' AND program = ? AND level = ?`)
      .bind(Number(body.toLevel ?? 2), String(body.program ?? ""), Number(body.fromLevel ?? 1))
      .run();
    return json({ ok: true });
  }

  // --- Academic Batch Delete & Departments ---
  if (pathname.startsWith("/api/admin/academic/batches/") && method === "DELETE") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const year = Number(pathname.replace("/api/admin/academic/batches/", ""));
    const cs = await db.prepare(`SELECT batchYears FROM CollegeSettings WHERE id = 'default' LIMIT 1`).first<{ batchYears: string }>();
    const next = (cs?.batchYears ?? "").split(",").map((s) => Number(s.trim())).filter((n) => n && n !== year);
    await db.prepare(`UPDATE CollegeSettings SET batchYears = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = 'default'`).bind(next.join(",")).run();
    return json({ batchYears: next });
  }

  if (pathname === "/api/admin/academic/departments" && method === "POST") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    return json({
      departments: [
        { program: "DPHARM", name: "D.Pharm", durationYears: 2, builtin: true },
        { program: "BPHARM", name: "B.Pharm", durationYears: 4, builtin: true },
        { program: "MPHARM", name: "M.Pharm", durationYears: 2, builtin: true },
        { program: "PHARMD", name: "Pharm.D", durationYears: 6, builtin: true },
      ],
    });
  }

  // --- Reports & CSV Exports ---
  if ((pathname === "/api/admin/reports" || pathname === "/api/staff/reports") && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const rows = await db
      .prepare(
        `SELECT a.id, a.score, a.percentage, a.submittedAt, u.name, u.email, u.program, u.level, u.section, u.rollNo, t.title AS testTitle, t.maxScore
         FROM TestAttempt a
         JOIN User u ON u.id = a.userId
         JOIN Test t ON t.id = a.testId
         WHERE a.status IN ('SUBMITTED', 'AUTO_SUBMITTED')
         ORDER BY a.submittedAt DESC LIMIT 200`
      )
      .all();
    return json({ rows: rows.results });
  }

  const csvMatch = pathname.match(/^\/api\/(?:admin|staff)\/tests\/([^/]+)\/(?:results\.csv|results\/export\.csv)$/);
  if (csvMatch && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const testId = csvMatch[1]!;
    const programFilter = url.searchParams.get("program") ?? "";
    const yearFilter = url.searchParams.get("year");
    const minScore = url.searchParams.get("minScore");
    const maxScore = url.searchParams.get("maxScore");

    const rows = await db
      .prepare(
        `SELECT u.name, u.email, u.program, u.level, u.section, u.rollNo, a.score, a.percentage, a.submittedAt
         FROM TestAttempt a JOIN User u ON u.id = a.userId WHERE a.testId = ? ORDER BY a.score DESC`
      )
      .bind(testId)
      .all<Record<string, unknown>>();

    const filtered = rows.results.filter((r) => {
      if (programFilter && r.program !== programFilter) return false;
      if (yearFilter && Number(r.level) !== Number(yearFilter)) return false;
      if (minScore != null && minScore !== "" && Number(r.score ?? 0) < Number(minScore)) return false;
      if (maxScore != null && maxScore !== "" && Number(r.score ?? 0) > Number(maxScore)) return false;
      return true;
    });

    const lines = ["Name,Email,Program,Year,Section,RollNo,Score,Percentage,SubmittedAt"];
    for (const r of filtered) {
      lines.push(
        [
          csvCell(r.name),
          csvCell(r.email),
          csvCell(r.program),
          csvCell(r.level),
          csvCell(r.section),
          csvCell(r.rollNo),
          csvCell(r.score),
          csvCell(r.percentage),
          csvCell(r.submittedAt),
        ].join(",")
      );
    }
    return new Response(lines.join("\n"), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="test-${testId}-results.csv"`,
      },
    });
  }

  const stuCsvMatch = pathname.match(/^\/api\/(?:admin|staff)\/reports\/students\/([^/]+)\.csv$/);
  if (stuCsvMatch && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const studentId = stuCsvMatch[1]!;
    const stu = await db
      .prepare(`SELECT name, email, program, level, section, rollNo FROM User WHERE id = ? LIMIT 1`)
      .bind(studentId)
      .first<Record<string, unknown>>();
    if (!stu) return json({ error: "Student not found" }, 404);

    const rows = await db
      .prepare(
        `SELECT t.title, t.assessmentType, t.maxScore, a.score, a.percentage, a.submittedAt
         FROM TestAttempt a JOIN Test t ON t.id = a.testId
         WHERE a.userId = ? AND a.status IN ('SUBMITTED', 'AUTO_SUBMITTED')
         ORDER BY a.submittedAt DESC`
      )
      .bind(studentId)
      .all<Record<string, unknown>>();

    const lines = ["Student,Email,Program,Year,Section,RollNo,Assessment,Type,Score,MaxScore,Percentage,SubmittedAt"];
    for (const r of rows.results) {
      lines.push(
        [
          csvCell(stu.name),
          csvCell(stu.email),
          csvCell(stu.program),
          csvCell(stu.level),
          csvCell(stu.section),
          csvCell(stu.rollNo),
          csvCell(r.title),
          csvCell(r.assessmentType),
          csvCell(r.score),
          csvCell(r.maxScore),
          csvCell(r.percentage),
          csvCell(r.submittedAt),
        ].join(",")
      );
    }
    return new Response(lines.join("\n"), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="student-marks-${studentId}.csv"`,
      },
    });
  }

  if ((pathname === "/api/admin/reports/department.csv" || pathname === "/api/staff/reports/department.csv") && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const programFilter = url.searchParams.get("program") ?? "";
    const levelFilter = url.searchParams.get("level") ?? url.searchParams.get("year") ?? "";

    const rows = await db
      .prepare(
        `SELECT u.name, u.email, u.program, u.level, u.section, u.rollNo,
                t.title AS testTitle, t.maxScore, a.score, a.percentage, a.submittedAt
         FROM TestAttempt a
         JOIN User u ON u.id = a.userId
         JOIN Test t ON t.id = a.testId
         WHERE a.status IN ('SUBMITTED', 'AUTO_SUBMITTED')
         ORDER BY u.program ASC, u.level ASC, u.rollNo ASC, a.submittedAt DESC`
      )
      .all<Record<string, unknown>>();

    const filtered = rows.results.filter((r) => {
      if (programFilter && r.program !== programFilter) return false;
      if (levelFilter && Number(r.level) !== Number(levelFilter)) return false;
      return true;
    });

    const lines = ["Name,Email,Program,Year,Section,RollNo,Assessment,Score,MaxScore,Percentage,SubmittedAt"];
    for (const r of filtered) {
      lines.push(
        [
          csvCell(r.name),
          csvCell(r.email),
          csvCell(r.program),
          csvCell(r.level),
          csvCell(r.section),
          csvCell(r.rollNo),
          csvCell(r.testTitle),
          csvCell(r.score),
          csvCell(r.maxScore),
          csvCell(r.percentage),
          csvCell(r.submittedAt),
        ].join(",")
      );
    }
    return new Response(lines.join("\n"), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="department-marks.csv"',
      },
    });
  }

  // --- Faculty Score Entry & Student Self-Assess ---
  const scoreMatch = pathname.match(/^\/api\/(?:admin|staff)\/tests\/([^/]+)\/scores$/);
  if (scoreMatch && method === "POST") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const testId = scoreMatch[1]!;
    const body = await readJson<{ email?: string; studentId?: string; score?: number; note?: string }>(request);
    const target = body.studentId
      ? await db.prepare(`SELECT id FROM User WHERE id = ? LIMIT 1`).bind(body.studentId).first<{ id: string }>()
      : await db.prepare(`SELECT id FROM User WHERE email = ? LIMIT 1`).bind(String(body.email ?? "").trim().toLowerCase()).first<{ id: string }>();
    if (!target) return json({ error: "Student not found." }, 404);
    const test = await db.prepare(`SELECT maxScore FROM Test WHERE id = ? LIMIT 1`).bind(testId).first<{ maxScore: number }>();
    const maxScore = Number(test?.maxScore ?? 100);
    const score = Number(body.score ?? 0);
    const pct = maxScore > 0 ? Math.round((score / maxScore) * 10000) / 100 : 0;
    await db
      .prepare(
        `INSERT INTO TestAttempt (id, testId, userId, startedAt, endedAt, submittedAt, status, score, percentage, scoreNote, scoredById)
         VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'SUBMITTED', ?, ?, ?, ?)`
      )
      .bind(randomId(), testId, target.id, score, pct, body.note ?? null, user.id)
      .run();
    return json({ ok: true });
  }

  const selfAssessMatch = pathname.match(/^\/api\/student\/tests\/([^/]+)\/self-assess$/);
  if (selfAssessMatch && method === "POST") {
    const testId = selfAssessMatch[1]!;
    const body = await readJson<{ score?: number; note?: string }>(request);
    const test = await db.prepare(`SELECT maxScore FROM Test WHERE id = ? LIMIT 1`).bind(testId).first<{ maxScore: number }>();
    const maxScore = Number(test?.maxScore ?? 100);
    const score = Number(body.score ?? 0);
    const pct = maxScore > 0 ? Math.round((score / maxScore) * 10000) / 100 : 0;
    await db
      .prepare(
        `INSERT INTO TestAttempt (id, testId, userId, startedAt, endedAt, submittedAt, status, score, percentage, scoreNote)
         VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'SUBMITTED', ?, ?, ?)`
      )
      .bind(randomId(), testId, user.id, score, pct, body.note ?? null)
      .run();
    return json({ ok: true });
  }

  // --- Question Bank Clone / Merge / Smart Pick ---
  const qbExtraMatch = pathname.match(/^\/api\/question-banks\/([^/]+)\/(clone|merge|smart-pick)$/);
  if (qbExtraMatch && method === "POST") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const bankId = qbExtraMatch[1]!;
    const action = qbExtraMatch[2]!;
    if (action === "smart-pick") {
      const body = await readJson<{ count?: number }>(request);
      const limit = Math.min(200, Math.max(1, Number(body.count ?? 10)));
      const qs = await db.prepare(`SELECT * FROM BankQuestion WHERE bankId = ? AND status = 'ACTIVE' LIMIT ?`).bind(bankId, limit).all();
      return json({ questions: qs.results });
    }
    if (action === "clone") {
      const orig = await db.prepare(`SELECT * FROM QuestionBank WHERE id = ? LIMIT 1`).bind(bankId).first<Record<string, unknown>>();
      if (!orig) return json({ error: "Bank not found" }, 404);
      const newId = randomId();
      await db
        .prepare(`INSERT INTO QuestionBank (id, name, description, program, status, version, parentBankId, createdById, createdAt, updatedAt) VALUES (?, ?, ?, ?, 'ACTIVE', 1, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
        .bind(newId, `${orig.name} (Copy)`, orig.description ?? null, orig.program ?? null, bankId, user.id)
        .run();
      return json({ bank: { id: newId, name: `${orig.name} (Copy)` } }, 201);
    }
    if (action === "merge") {
      return json({ ok: true, merged: 0 });
    }
  }

  // --- Skills Module ---
  if (pathname === "/api/skills/categories" && method === "GET") {
    return cachedJson(`${url.origin}/__cache/skills-categories`, 300, async () => {
      const rows = await db.prepare(`SELECT * FROM SkillCategory ORDER BY sortOrder ASC`).all();
      return { categories: rows.results };
    });
  }

  if (pathname === "/api/skills" && method === "GET") {
    return cachedJson(`${url.origin}/__cache/skills`, 300, async () => {
      const rows = await db.prepare(`SELECT * FROM Skill ORDER BY name ASC`).all();
      return { skills: rows.results };
    });
  }

  // --- Student Detail (Admin & Staff) ---
  const stuDetailMatch = pathname.match(/^\/api\/(?:admin\/students-roster|staff\/students)\/([^/]+)$/);
  if (stuDetailMatch && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const studentId = stuDetailMatch[1]!;
    const stu = await db
      .prepare(`SELECT id, name, email, rollNo, program, level, section FROM User WHERE id = ? LIMIT 1`)
      .bind(studentId)
      .first<Record<string, unknown>>();
    if (!stu) return json({ error: "Student not found" }, 404);

    const parts: string[] = [];
    if (stu.program) parts.push(String(stu.program));
    if (stu.level != null) parts.push(`Y${stu.level}`);
    if (stu.section) parts.push(`Sec ${stu.section}`);
    const classLabel = parts.join(" · ") || "—";

    const attemptRows = await db
      .prepare(
        `SELECT a.id AS attemptId, a.testId, a.submittedAt, a.score, a.percentage,
                t.title, t.maxScore, t.resultsPublished, t.passPercentage
         FROM TestAttempt a
         JOIN Test t ON t.id = a.testId
         WHERE a.userId = ? AND a.status IN ('SUBMITTED', 'AUTO_SUBMITTED')
         ORDER BY a.submittedAt DESC`
      )
      .bind(studentId)
      .all<Record<string, unknown>>();

    const attempts = attemptRows.results.map((a) => ({
      attemptId: String(a.attemptId),
      testId: String(a.testId),
      title: String(a.title ?? ""),
      submittedAt: (a.submittedAt as string | null) ?? null,
      score: a.score != null ? Number(a.score) : null,
      maxScore: Number(a.maxScore ?? 100),
      percent: a.percentage != null ? Math.round(Number(a.percentage) * 10) / 10 : null,
      resultsPublished: Boolean(a.resultsPublished),
    }));

    const scored = attempts.filter((a) => a.percent != null);
    const avg = scored.length
      ? Math.round((scored.reduce((s, a) => s + (a.percent ?? 0), 0) / scored.length) * 10) / 10
      : null;
    const best = scored.length ? Math.max(...scored.map((a) => a.percent ?? 0)) : null;
    const passedCount = scored.filter((a) => (a.percent ?? 0) >= 50).length;

    return json({
      student: {
        id: String(stu.id),
        name: String(stu.name ?? ""),
        email: String(stu.email ?? ""),
        rollNo: (stu.rollNo as string | null) ?? null,
        classLabel,
      },
      summary: {
        submitted: attempts.length,
        scored: scored.length,
        averagePercent: avg,
        bestPercent: best,
        passRate: scored.length ? Math.round((passedCount / scored.length) * 100) : null,
        passMark: 50,
      },
      scoreDistribution: [],
      attempts,
    });
  }

  return null;
}
