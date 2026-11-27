import {
  ACCESS_COOKIE,
  ACCESS_TTL_SEC,
  cookieHeader,
  type D1UserRow,
  hashPassword,
  parseCookies,
  randomId,
  REFRESH_COOKIE,
  SESSION_HOURS,
  SESSION_TTL_SEC,
  sha256Hex,
  signJwt,
  userPublic,
  verifyJwt,
  verifyPassword,
  WARN_MINUTES,
} from "./auth";
import { handlePhase2Routes } from "./phase2";
import { handlePhase3Routes } from "./phase3";

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}

export interface Env {
  ASSETS: {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  };
  DB: {
    prepare(query: string): D1PreparedStatement;
  };
  STORAGE?: {
    get(key: string): Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string } } | null>;
    put(
      key: string,
      value: ReadableStream | ArrayBuffer | string,
      options?: { httpMetadata?: { contentType?: string } }
    ): Promise<unknown>;
    delete(key: string): Promise<void>;
    list(options?: { prefix?: string; limit?: number }): Promise<{
      objects: { key: string; size: number; uploaded: Date }[];
    }>;
  };
  JWT_SECRET?: string;
  API_ORIGIN?: string;
}

const DEFAULT_JWT_SECRET = "gp-pharmacy-cloudflare-workers-jwt-secret-min-32";

function jwtSecret(env: Env): string {
  return env.JWT_SECRET?.trim() || DEFAULT_JWT_SECRET;
}

function json(data: unknown, status = 200, extraHeaders?: Headers): Response {
  const headers = new Headers(extraHeaders);
  headers.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(data), { status, headers });
}

async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}

async function authenticate(req: Request, env: Env): Promise<{ user: D1UserRow; sessionId: string; expiresAt: string } | null> {
  const cookies = parseCookies(req);
  const token = cookies[ACCESS_COOKIE];
  if (!token) return null;
  const payload = await verifyJwt(token, jwtSecret(env));
  if (!payload) return null;

  const session = await env.DB.prepare(
    `SELECT id, userId, expiresAt, revokedAt FROM Session WHERE id = ? LIMIT 1`
  )
    .bind(payload.sid)
    .first<{ id: string; userId: string; expiresAt: string; revokedAt: string | null }>();
  if (!session || session.revokedAt || new Date(session.expiresAt).getTime() <= Date.now()) {
    return null;
  }

  const user = await env.DB.prepare(`SELECT * FROM User WHERE id = ? LIMIT 1`)
    .bind(payload.sub)
    .first<D1UserRow>();
  if (!user || !user.isActive || user.tokenVersion !== payload.tv) {
    return null;
  }
  return { user, sessionId: session.id, expiresAt: session.expiresAt };
}

function isAdminRole(role: string): boolean {
  return role === "ADMIN" || role === "SUPER_ADMIN";
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const isHttps = url.protocol === "https:";

    if (pathname === "/api/health" || pathname === "/api/ready") {
      let d1Ok = false;
      try {
        await env.DB.prepare("SELECT 1 AS ok").first();
        d1Ok = true;
      } catch {
        d1Ok = false;
      }
      return json({
        ok: true,
        runtime: "cloudflare-workers",
        d1: d1Ok ? "connected" : "error",
        r2: env.STORAGE ? "bound" : "unbound",
      });
    }

    // --- Public branding & academic catalog ---
    if (pathname === "/api/settings/public" && request.method === "GET") {
      const cs = await env.DB.prepare(`SELECT * FROM CollegeSettings WHERE id = 'default' LIMIT 1`).first<{
        name: string;
        shortName: string;
        tagline: string;
        emailDomain: string;
        batchYears: string;
        extraDepartments: string;
      }>();
      return json({
        name: cs?.name ?? "G.P. Pharmacy College",
        shortName: cs?.shortName ?? "GP Pharmacy",
        tagline: cs?.tagline ?? "The Future of Pharmacy",
        emailDomain: cs?.emailDomain ?? "gppharmacy.edu",
        batchYears: (cs?.batchYears ?? "2023,2024,2025,2026,2027").split(",").filter(Boolean),
      });
    }

    if ((pathname === "/api/academic-catalog" || pathname === "/api/academic/catalog") && request.method === "GET") {
      const cs = await env.DB.prepare(`SELECT batchYears FROM CollegeSettings WHERE id = 'default' LIMIT 1`).first<{
        batchYears: string;
      }>();
      const batchYears = (cs?.batchYears ?? "2023,2024,2025,2026,2027")
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 2000);
      return json({
        batchYears: batchYears.length ? batchYears : [2023, 2024, 2025, 2026, 2027],
        departments: [
          { program: "DPHARM", name: "D.Pharm", durationYears: 2, builtin: true },
          { program: "BPHARM", name: "B.Pharm", durationYears: 4, builtin: true },
          { program: "MPHARM", name: "M.Pharm", durationYears: 2, builtin: true },
          { program: "PHARMD", name: "Pharm.D", durationYears: 6, builtin: true },
        ],
      });
    }

    // --- Auth routes ---
    if (pathname === "/api/auth/login" && request.method === "POST") {
      const body = await readJson<{ email?: string; password?: string }>(request);
      const email = String(body.email ?? "").trim().toLowerCase();
      const password = String(body.password ?? "");
      if (!email || !password) {
        return json({ error: "Email and password are required." }, 400);
      }

      const user = await env.DB.prepare(`SELECT * FROM User WHERE email = ? LIMIT 1`)
        .bind(email)
        .first<D1UserRow>();

      if (!user || !verifyPassword(password, user.passwordHash)) {
        return json({ error: "Invalid email or password." }, 401);
      }
      if (!user.isActive) {
        return json({ error: "Your account is inactive. Contact administrator.", code: "ACCOUNT_INACTIVE" }, 403);
      }

      const sessionId = randomId();
      const refreshRaw = randomId() + randomId();
      const refreshHash = await sha256Hex(refreshRaw);
      const expiresAt = new Date(Date.now() + SESSION_TTL_SEC * 1000).toISOString();

      await env.DB.prepare(
        `INSERT INTO Session (id, userId, createdAt, lastSeenAt, expiresAt, refreshTokenHash, refreshExpiresAt, userAgent, ip)
         VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?, ?, ?, ?)`
      )
        .bind(
          sessionId,
          user.id,
          expiresAt,
          refreshHash,
          expiresAt,
          request.headers.get("user-agent") ?? null,
          request.headers.get("cf-connecting-ip") ?? null
        )
        .run();

      const accessJwt = await signJwt(
        { sub: user.id, email: user.email, role: user.role, sid: sessionId, tv: user.tokenVersion },
        jwtSecret(env)
      );

      const headers = new Headers();
      headers.append("Set-Cookie", cookieHeader(ACCESS_COOKIE, accessJwt, ACCESS_TTL_SEC, isHttps));
      headers.append("Set-Cookie", cookieHeader(REFRESH_COOKIE, refreshRaw, SESSION_TTL_SEC, isHttps));

      return json(
        {
          status: "OK",
          user: userPublic(user),
          session: {
            expiresAt,
            idleHours: SESSION_HOURS,
            warnMinutes: WARN_MINUTES,
            accessTokenMinutes: Math.floor(ACCESS_TTL_SEC / 60),
          },
        },
        200,
        headers
      );
    }

    if (pathname === "/api/auth/me" && request.method === "GET") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized", code: "UNAUTHORIZED" }, 401);
      return json({
        user: userPublic(auth.user),
        session: {
          expiresAt: auth.expiresAt,
          idleHours: SESSION_HOURS,
          warnMinutes: WARN_MINUTES,
          accessTokenMinutes: Math.floor(ACCESS_TTL_SEC / 60),
        },
      });
    }

    if (pathname === "/api/auth/refresh" && request.method === "POST") {
      const cookies = parseCookies(request);
      const refreshRaw = cookies[REFRESH_COOKIE];
      if (!refreshRaw) return json({ error: "No refresh session", code: "SESSION_EXPIRED" }, 401);
      const hash = await sha256Hex(refreshRaw);
      const session = await env.DB.prepare(
        `SELECT id, userId, expiresAt, revokedAt FROM Session WHERE refreshTokenHash = ? LIMIT 1`
      )
        .bind(hash)
        .first<{ id: string; userId: string; expiresAt: string; revokedAt: string | null }>();
      if (!session || session.revokedAt || new Date(session.expiresAt).getTime() <= Date.now()) {
        return json({ error: "Session expired", code: "SESSION_EXPIRED" }, 401);
      }
      const user = await env.DB.prepare(`SELECT * FROM User WHERE id = ? LIMIT 1`)
        .bind(session.userId)
        .first<D1UserRow>();
      if (!user || !user.isActive) {
        return json({ error: "Account inactive", code: "ACCOUNT_INACTIVE" }, 403);
      }

      const nextRefresh = randomId() + randomId();
      const nextHash = await sha256Hex(nextRefresh);
      const nextExpires = new Date(Date.now() + SESSION_TTL_SEC * 1000).toISOString();
      await env.DB.prepare(
        `UPDATE Session SET refreshTokenHash = ?, refreshExpiresAt = ?, expiresAt = ?, lastSeenAt = CURRENT_TIMESTAMP WHERE id = ?`
      )
        .bind(nextHash, nextExpires, nextExpires, session.id)
        .run();

      const accessJwt = await signJwt(
        { sub: user.id, email: user.email, role: user.role, sid: session.id, tv: user.tokenVersion },
        jwtSecret(env)
      );
      const headers = new Headers();
      headers.append("Set-Cookie", cookieHeader(ACCESS_COOKIE, accessJwt, ACCESS_TTL_SEC, isHttps));
      headers.append("Set-Cookie", cookieHeader(REFRESH_COOKIE, nextRefresh, SESSION_TTL_SEC, isHttps));
      return json({ ok: true }, 200, headers);
    }

    if (pathname === "/api/auth/session/touch" && request.method === "POST") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized", code: "SESSION_EXPIRED" }, 401);
      const expiresAt = new Date(Date.now() + SESSION_TTL_SEC * 1000).toISOString();
      await env.DB.prepare(`UPDATE Session SET expiresAt = ?, lastSeenAt = CURRENT_TIMESTAMP WHERE id = ?`)
        .bind(expiresAt, auth.sessionId)
        .run();
      return json({
        ok: true,
        expiresAt,
        idleHours: SESSION_HOURS,
        warnMinutes: WARN_MINUTES,
      });
    }

    if (pathname === "/api/auth/logout" && request.method === "POST") {
      const cookies = parseCookies(request);
      const token = cookies[ACCESS_COOKIE];
      if (token) {
        const payload = await verifyJwt(token, jwtSecret(env));
        if (payload?.sid) {
          await env.DB.prepare(`UPDATE Session SET revokedAt = CURRENT_TIMESTAMP, revokeReason = 'LOGOUT' WHERE id = ?`)
            .bind(payload.sid)
            .run();
        }
      }
      const headers = new Headers();
      headers.append("Set-Cookie", cookieHeader(ACCESS_COOKIE, "", 0, isHttps));
      headers.append("Set-Cookie", cookieHeader(REFRESH_COOKIE, "", 0, isHttps));
      return json({ ok: true }, 200, headers);
    }

    if (pathname === "/api/auth/change-password" && request.method === "POST") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      const body = await readJson<{ currentPassword?: string; newPassword?: string }>(request);
      const current = String(body.currentPassword ?? "");
      const next = String(body.newPassword ?? "");
      if (!verifyPassword(current, auth.user.passwordHash)) {
        return json({ error: "Current password is incorrect." }, 400);
      }
      if (next.length < 8) {
        return json({ error: "New password must be at least 8 characters." }, 400);
      }
      const nextHash = hashPassword(next);
      await env.DB.prepare(`UPDATE User SET passwordHash = ?, mustChangePassword = 0 WHERE id = ?`)
        .bind(nextHash, auth.user.id)
        .run();
      return json({ ok: true });
    }

    // --- Admin Dashboard & User Management on D1 ---
    if (pathname === "/api/admin/users" && request.method === "GET") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      if (!isAdminRole(auth.user.role)) return json({ error: "Forbidden" }, 403);
      const rows = await env.DB.prepare(
        `SELECT id, email, name, role, program, levelType, level, section, rollNo, isActive, createdAt FROM User ORDER BY createdAt DESC`
      ).all<D1UserRow & { createdAt: string }>();
      const users = rows.results.map((u) => ({
        ...u,
        isActive: Boolean(u.isActive),
      }));
      const counts = new Map<string, number>();
      for (const u of users) counts.set(u.role, (counts.get(u.role) ?? 0) + 1);
      const stats = Array.from(counts.entries()).map(([role, count]) => ({
        role,
        _count: { role: count },
      }));
      return json({
        users,
        stats,
      });
    }

    if (pathname === "/api/admin/users" && request.method === "POST") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      if (!isAdminRole(auth.user.role)) return json({ error: "Forbidden" }, 403);
      const body = await readJson<Record<string, unknown>>(request);
      const email = String(body.email ?? "").trim().toLowerCase();
      const name = String(body.name ?? "").trim();
      const role = String(body.role ?? "STUDENT").toUpperCase();
      const password = String(body.password ?? "");
      if (!email || !name || password.length < 8) {
        return json({ error: "Valid email, name, and password (8+ chars) are required." }, 400);
      }
      const existing = await env.DB.prepare(`SELECT id FROM User WHERE email = ? LIMIT 1`).bind(email).first();
      if (existing) return json({ error: "A user with this email already exists." }, 409);

      const id = randomId();
      await env.DB.prepare(
        `INSERT INTO User (id, email, passwordHash, mustChangePassword, failedLoginCount, tokenVersion, name, role, program, levelType, level, section, rollNo, isActive, totpEnabled, createdAt)
         VALUES (?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?, 1, 0, CURRENT_TIMESTAMP)`
      )
        .bind(
          id,
          email,
          hashPassword(password),
          name,
          role,
          body.program ?? null,
          body.levelType ?? null,
          body.level ?? null,
          body.section ?? null,
          body.rollNo ?? null
        )
        .run();
      return json({ user: { id, email, name, role, isActive: true } }, 201);
    }

    if (pathname === "/api/admin/home-ops" && request.method === "GET") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      if (!isAdminRole(auth.user.role)) return json({ error: "Forbidden" }, 403);
      const announcements = await env.DB.prepare(
        `SELECT id, title, body, createdAt, expiresAt FROM CampusAnnouncement WHERE active = 1 ORDER BY createdAt DESC LIMIT 10`
      ).all();
      const categories = await env.DB.prepare(`SELECT id, name FROM QuestionCategory WHERE active = 1`).all();
      const audit = await env.DB.prepare(
        `SELECT id, actorEmail, action, entityType, createdAt FROM AuditLog ORDER BY createdAt DESC LIMIT 10`
      ).all();
      return json({
        ops: {
          schedule: { live: [], upcoming: [], overduePublish: [], drafts: [] },
          classGaps: { unlinked: [], inactiveInActive: [] },
          bank: {
            master: null,
            emptyCategories: categories.results,
            categoryCount: categories.results.length,
          },
          readinessOverall: null,
          recentAudit: audit.results,
          announcements: announcements.results,
        },
      });
    }

    if (pathname === "/api/admin/analytics" && request.method === "GET") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      if (!isAdminRole(auth.user.role)) return json({ error: "Forbidden" }, 403);
      return json({
        summary: {
          submittedAttempts: 0,
          averagePercent: null,
          passRate: null,
          flaggedAttempts: 0,
          testsIncluded: 0,
        },
        scoreDistribution: [],
      });
    }

    if (pathname === "/api/admin/notifications" && request.method === "GET") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      return json({ items: [] });
    }

    if (pathname === "/api/admin/audit-logs" && request.method === "GET") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      const logs = await env.DB.prepare(`SELECT * FROM AuditLog ORDER BY createdAt DESC LIMIT 50`).all();
      return json({ logs: logs.results });
    }

    // --- Phase 2 & Phase 3: Tests, Question Banks, Leaderboard, Roster, Settings, Sessions ---
    if (
      pathname.startsWith("/api/admin/") ||
      pathname.startsWith("/api/staff/") ||
      pathname.startsWith("/api/student/") ||
      pathname.startsWith("/api/question-banks") ||
      pathname === "/api/categories" ||
      pathname === "/api/college-settings" ||
      pathname.startsWith("/api/auth/sessions")
    ) {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      const p2 = await handlePhase2Routes(request, pathname, env.DB, auth.user);
      if (p2) return p2;
      const p3 = await handlePhase3Routes(request, pathname, env.DB, auth.user, auth.sessionId);
      if (p3) return p3;
    }

    if (pathname === "/api/admin/announcements" && request.method === "POST") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      if (!isAdminRole(auth.user.role)) return json({ error: "Forbidden" }, 403);
      const body = await readJson<{ title?: string; body?: string }>(request);
      if (!body.title || !body.body) return json({ error: "Title and message are required." }, 400);
      const id = randomId();
      await env.DB.prepare(
        `INSERT INTO CampusAnnouncement (id, title, body, active, createdById, createdAt) VALUES (?, ?, ?, 1, ?, CURRENT_TIMESTAMP)`
      )
        .bind(id, body.title, body.body, auth.user.id)
        .run();
      return json({ ok: true, id }, 201);
    }

    if (pathname.startsWith("/api/admin/announcements/") && request.method === "DELETE") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      if (!isAdminRole(auth.user.role)) return json({ error: "Forbidden" }, 403);
      const id = pathname.replace("/api/admin/announcements/", "");
      await env.DB.prepare(`DELETE FROM CampusAnnouncement WHERE id = ?`).bind(id).run();
      return json({ ok: true });
    }

    // --- R2 Object Storage ---
    if (pathname.startsWith("/api/storage")) {
      if (!env.STORAGE) {
        return json({ error: "R2 storage bucket is not bound (STORAGE)." }, 503);
      }
      const key = decodeURIComponent(pathname.replace(/^\/api\/storage\/?/, ""));
      if (request.method === "GET" && !key) {
        const prefix = url.searchParams.get("prefix") ?? undefined;
        const listed = await env.STORAGE.list({ prefix, limit: 100 });
        return json({ objects: listed.objects });
      }
      if (!key) return json({ error: "Object key is required." }, 400);
      if (request.method === "GET") {
        const obj = await env.STORAGE.get(key);
        if (!obj) return json({ error: "Not found" }, 404);
        return new Response(obj.body, {
          headers: { "content-type": obj.httpMetadata?.contentType || "application/octet-stream" },
        });
      }
      if (request.method === "PUT") {
        const contentType = request.headers.get("content-type") || "application/octet-stream";
        await env.STORAGE.put(key, request.body ?? "", { httpMetadata: { contentType } });
        return json({ ok: true, key }, 201);
      }
      if (request.method === "DELETE") {
        await env.STORAGE.delete(key);
        return json({ ok: true, key });
      }
      return json({ error: "Method not allowed" }, 405);
    }

    if (pathname.startsWith("/api/")) {
      if (env.API_ORIGIN) {
        const target = new URL(pathname + url.search, env.API_ORIGIN);
        return fetch(new Request(target.toString(), request));
      }
      return json(
        {
          error: "Endpoint not yet migrated to D1 Worker.",
          path: pathname,
        },
        501
      );
    }

    return env.ASSETS.fetch(request);
  },
};
