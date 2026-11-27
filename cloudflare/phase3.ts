import { type D1UserRow, hashPassword, randomId } from "./auth";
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
    const rows = await db
      .prepare(`SELECT * FROM QuestionCategory WHERE active = 1 ORDER BY sortOrder ASC, name ASC`)
      .all<Record<string, unknown>>();
    return json({ categories: rows.results });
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
      const lines = ["Prompt,Option A,Option B,Option C,Option D,Correct,Difficulty,Marks,Topic"];
      for (const q of qRows.results) {
        const opts = await db.prepare(`SELECT text, isCorrect FROM BankOption WHERE questionId = ?`).bind(q.id).all<{ text: string; isCorrect: number }>();
        const texts = [0, 1, 2, 3].map((idx) => `"${String(opts.results[idx]?.text ?? "").replace(/"/g, '""')}"`);
        const corrIdx = opts.results.findIndex((o) => o.isCorrect === 1);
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
      let updated = 0;
      for (const qid of ids) {
        if (typeof patch.status === "string") {
          await db.prepare(`UPDATE BankQuestion SET status = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND bankId = ?`).bind(patch.status, qid, bankId).run();
        }
        if (typeof patch.difficulty === "string") {
          await db.prepare(`UPDATE BankQuestion SET difficulty = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND bankId = ?`).bind(patch.difficulty, qid, bankId).run();
        }
        if (patch.marks != null) {
          await db.prepare(`UPDATE BankQuestion SET marks = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND bankId = ?`).bind(Number(patch.marks), qid, bankId).run();
        }
        updated++;
      }
      return json({ updated });
    }

    if (sub === "questions" && method === "POST") {
      const body = await readJson<{ questions?: Record<string, unknown>[]; prompt?: string; options?: unknown[]; correctIndex?: number }>(request);
      const list = Array.isArray(body.questions) ? body.questions : body.prompt ? [body as Record<string, unknown>] : [];
      for (const q of list) {
        const qId = randomId();
        await db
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
          .run();
        const opts = Array.isArray(q.options) ? q.options : [];
        const correctIdx = Number(q.correctIndex ?? 0);
        for (let i = 0; i < opts.length; i++) {
          const raw = opts[i];
          const text = typeof raw === "string" ? raw : String((raw as { text?: string })?.text ?? "");
          const isCorrect =
            typeof raw === "object" && raw !== null && "isCorrect" in raw
              ? Boolean((raw as { isCorrect?: boolean }).isCorrect)
              : i === correctIdx;
          await db
            .prepare(`INSERT INTO BankOption (id, questionId, text, isCorrect) VALUES (?, ?, ?, ?)`)
            .bind(randomId(), qId, text, isCorrect ? 1 : 0)
            .run();
        }
      }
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
      const qRows = await db.prepare(`SELECT * FROM BankQuestion WHERE bankId = ? ORDER BY createdAt DESC`).bind(bankId).all<Record<string, unknown>>();
      const questions = [];
      for (const q of qRows.results) {
        const opts = await db.prepare(`SELECT id, text, isCorrect FROM BankOption WHERE questionId = ?`).bind(q.id).all<{ id: string; text: string; isCorrect: number }>();
        questions.push({ ...q, options: opts.results.map((o) => ({ ...o, isCorrect: Boolean(o.isCorrect) })) });
      }
      return json({ bank: { ...bank, questions } });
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
    const attempts = await db
      .prepare(
        `SELECT a.userId, a.percentage, u.name, u.email, u.rollNo, u.program, u.level, u.section
         FROM TestAttempt a
         JOIN User u ON u.id = a.userId
         JOIN Test t ON t.id = a.testId
         WHERE a.status IN ('SUBMITTED', 'AUTO_SUBMITTED') AND a.percentage IS NOT NULL AND t.resultsPublished = 1`
      )
      .all<Record<string, unknown>>();

    const byUser = new Map<string, { user: Record<string, unknown>; pcts: number[] }>();
    for (const r of attempts.results) {
      const uid = String(r.userId);
      const entry = byUser.get(uid) ?? { user: r, pcts: [] };
      entry.pcts.push(Number(r.percentage ?? 0));
      byUser.set(uid, entry);
    }
    const rows = Array.from(byUser.entries())
      .map(([userId, { user: u, pcts }]) => ({
        rank: 0,
        userId,
        name: String(u.name ?? ""),
        email: String(u.email ?? ""),
        rollNo: (u.rollNo as string | null) ?? null,
        classLabel: formatClassLabel(u),
        averagePercent: Math.round((pcts.reduce((s, p) => s + p, 0) / pcts.length) * 10) / 10,
        bestPercent: Math.round(Math.max(...pcts) * 10) / 10,
        scoredTests: pcts.length,
        section: (u.section as string | null) ?? null,
      }))
      .sort((a, b) => b.averagePercent - a.averagePercent)
      .map((r, idx) => ({ ...r, rank: idx + 1 }));

    return json({
      scope,
      rows,
      groups: [],
      you: rows.find((r) => r.userId === user.id) ?? null,
    });
  }

  // --- Students & Staff Rosters ---
  if ((pathname === "/api/admin/students-roster" || pathname === "/api/staff/students") && method === "GET") {
    if (!isStaffOrAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const programFilter = url.searchParams.get("program") ?? "";

    const studentRows = await db
      .prepare(`SELECT id, name, email, rollNo, program, level, section FROM User WHERE role = 'STUDENT' AND isActive = 1 ORDER BY rollNo ASC, name ASC`)
      .all<Record<string, unknown>>();

    const students = [];
    for (const s of studentRows.results) {
      if (programFilter && s.program !== programFilter) continue;
      if (
        q &&
        !String(s.name ?? "").toLowerCase().includes(q) &&
        !String(s.email ?? "").toLowerCase().includes(q) &&
        !String(s.rollNo ?? "").toLowerCase().includes(q)
      ) {
        continue;
      }
      const stats = await db
        .prepare(
          `SELECT COUNT(*) AS submitted, AVG(percentage) AS avgPct, MAX(percentage) AS bestPct, MAX(submittedAt) AS lastAt
           FROM TestAttempt WHERE userId = ? AND status IN ('SUBMITTED', 'AUTO_SUBMITTED')`
        )
        .bind(s.id)
        .first<{ submitted: number; avgPct: number | null; bestPct: number | null; lastAt: string | null }>();

      students.push({
        id: s.id,
        name: s.name,
        email: s.email,
        rollNo: s.rollNo ?? null,
        program: s.program ?? null,
        classLabel: formatClassLabel(s),
        submitted: Number(stats?.submitted ?? 0),
        scored: stats?.avgPct != null ? Number(stats.submitted ?? 0) : 0,
        averagePercent: stats?.avgPct != null ? Math.round(stats.avgPct * 10) / 10 : null,
        bestPercent: stats?.bestPct != null ? Math.round(stats.bestPct * 10) / 10 : null,
        lastSubmittedAt: stats?.lastAt ?? null,
      });
    }

    return json({
      students,
      totals: {
        students: students.length,
        withScores: students.filter((s) => s.averagePercent != null).length,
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
      const rows = await db.prepare(`SELECT a.*, t.title FROM TestAttempt a JOIN Test t ON t.id = a.testId WHERE a.userId = ? ORDER BY a.startedAt DESC`).bind(targetId).all();
      return json({ attempts: rows.results });
    }
    if (!sub && method === "GET") {
      const u = await db.prepare(`SELECT id, email, name, role, program, levelType, level, section, rollNo, isActive, createdAt FROM User WHERE id = ? LIMIT 1`).bind(targetId).first<Record<string, unknown>>();
      if (!u) return json({ error: "User not found" }, 404);
      return json({ user: { ...u, isActive: Boolean(u.isActive) } });
    }
    if (!sub && method === "PATCH") {
      const body = await readJson<Record<string, unknown>>(request);
      if (typeof body.name === "string") {
        await db
          .prepare(`UPDATE User SET name = ?, role = COALESCE(?, role), program = ?, level = ?, section = ?, rollNo = ? WHERE id = ?`)
          .bind(
            body.name,
            body.role ?? null,
            body.program ?? null,
            body.level ?? null,
            body.section ?? null,
            body.rollNo ?? null,
            targetId
          )
          .run();
      }
      if (typeof body.password === "string" && body.password.length >= 8) {
        await db.prepare(`UPDATE User SET passwordHash = ? WHERE id = ?`).bind(hashPassword(body.password), targetId).run();
      }
      return json({ ok: true });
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

  if ((pathname === "/api/staff/analytics" || pathname === "/api/student/analytics") && method === "GET") {
    return json({
      summary: { submittedAttempts: 0, averagePercent: null, passRate: null, flaggedAttempts: 0, testsIncluded: 0 },
      scoreDistribution: [],
    });
  }

  if (pathname === "/api/staff/notifications" && method === "GET") {
    return json({ items: [] });
  }

  // --- College Settings & Academic Admin ---
  if (pathname === "/api/college-settings" && method === "GET") {
    const cs = await db.prepare(`SELECT * FROM CollegeSettings WHERE id = 'default' LIMIT 1`).first<Record<string, unknown>>();
    return json({
      settings: cs ?? {
        id: "default",
        name: "G.P. Pharmacy College",
        shortName: "GP Pharmacy",
        tagline: "The Future of Pharmacy",
        emailDomain: "gppharmacy.edu",
        batchYears: "2023,2024,2025,2026,2027",
      },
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
    const cs = await db.prepare(`SELECT * FROM CollegeSettings WHERE id = 'default' LIMIT 1`).first();
    return json({ settings: cs });
  }

  if (pathname === "/api/admin/academic/summary" && method === "GET") {
    if (!isAdmin(user.role)) return json({ error: "Forbidden" }, 403);
    const program = url.searchParams.get("program") ?? "";
    const year = Number(url.searchParams.get("year") ?? 0);
    const stu = await db
      .prepare(`SELECT COUNT(*) AS c FROM User WHERE role = 'STUDENT' AND program = ? AND level = ?`)
      .bind(program, year)
      .first<{ c: number }>();
    return json({
      totalStudents: Number(stu?.c ?? 0),
      activeStudents: Number(stu?.c ?? 0),
      inactiveStudents: 0,
      staffCount: 0,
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
