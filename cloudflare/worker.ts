import QRCode from "qrcode";
import {
  ACCESS_COOKIE,
  ACCESS_TTL_SEC,
  cachedJson,
  cookieHeader,
  type D1UserRow,
  generateRecoveryCodes,
  generateTotpSecret,
  hashPassword,
  parseCookies,
  purgeEdgeCache,
  randomId,
  REFRESH_COOKIE,
  SESSION_HOURS,
  SESSION_TTL_SEC,
  sha256Hex,
  signJwt,
  userPublic,
  verifyJwt,
  verifyPassword,
  verifyTotpCode,
  WARN_MINUTES,
} from "./auth";
import { handlePhase2Routes } from "./phase2";
import { handlePhase3Routes } from "./phase3";
import { handlePhase4Routes } from "./phase4";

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
    batch<T = unknown>(statements: D1PreparedStatement[]): Promise<unknown[]>;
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

  const row = await env.DB.prepare(
    `SELECT s.id AS sessionId, s.expiresAt AS sessionExpiresAt, s.revokedAt AS sessionRevokedAt,
            u.id, u.email, u.mustChangePassword, u.failedLoginCount, u.lockedUntil, u.tokenVersion,
            u.name, u.role, u.program, u.levelType, u.level, u.section, u.rollNo, u.isActive, u.totpEnabled
     FROM Session s
     JOIN User u ON u.id = s.userId
     WHERE s.id = ? AND u.id = ?
     LIMIT 1`
  )
    .bind(payload.sid, payload.sub)
    .first<
      Omit<D1UserRow, "passwordHash"> & {
        sessionId: string;
        sessionExpiresAt: string;
        sessionRevokedAt: string | null;
      }
    >();

  if (
    !row ||
    row.sessionRevokedAt ||
    new Date(row.sessionExpiresAt).getTime() <= Date.now() ||
    !row.isActive ||
    row.tokenVersion !== payload.tv
  ) {
    return null;
  }

  const user: D1UserRow = {
    ...row,
    passwordHash: "",
  };
  return { user, sessionId: row.sessionId, expiresAt: row.sessionExpiresAt };
}

function isAdminRole(role: string): boolean {
  return role === "ADMIN" || role === "SUPER_ADMIN";
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const res = await handleRequest(request, env);
      const headers = new Headers(res.headers);
      headers.set("Permissions-Policy", "display-capture=()");
      return new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers,
      });
    } catch (err) {
      return json(
        {
          error: err instanceof Error ? err.message : "Internal Worker error",
        },
        500
      );
    }
  },
};

async function handleRequest(request: Request, env: Env): Promise<Response> {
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
      return cachedJson(`${url.origin}/__cache/settings-public`, 300, async () => {
        const cs = await env.DB.prepare(`SELECT name, shortName, tagline, emailDomain, batchYears FROM CollegeSettings WHERE id = 'default' LIMIT 1`).first<{
          name: string;
          shortName: string;
          tagline: string;
          emailDomain: string;
          batchYears: string;
        }>();
        return {
          name: cs?.name ?? "G.P. Pharmacy College",
          shortName: cs?.shortName ?? "GP Pharmacy",
          tagline: cs?.tagline ?? "The Future of Pharmacy",
          emailDomain: cs?.emailDomain ?? "gppharmacy.edu",
          batchYears: (cs?.batchYears ?? "2023,2024,2025,2026,2027").split(",").filter(Boolean),
        };
      });
    }

    if ((pathname === "/api/academic-catalog" || pathname === "/api/academic/catalog") && request.method === "GET") {
      return cachedJson(`${url.origin}/__cache/academic-catalog`, 300, async () => {
        const cs = await env.DB.prepare(`SELECT batchYears FROM CollegeSettings WHERE id = 'default' LIMIT 1`).first<{
          batchYears: string;
        }>();
        const batchYears = (cs?.batchYears ?? "2023,2024,2025,2026,2027")
          .split(",")
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isFinite(n) && n > 2000);
        return {
          batchYears: batchYears.length ? batchYears : [2023, 2024, 2025, 2026, 2027],
          departments: [
            { program: "DPHARM", name: "D.Pharm", durationYears: 2, builtin: true },
            { program: "BPHARM", name: "B.Pharm", durationYears: 4, builtin: true },
            { program: "MPHARM", name: "M.Pharm", durationYears: 2, builtin: true },
            { program: "PHARMD", name: "Pharm.D", durationYears: 6, builtin: true },
          ],
        };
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

      if (user.totpEnabled && user.totpSecret) {
        const pendingToken = await signJwt(
          { sub: user.id, email: user.email, role: "2FA_PENDING", sid: user.totpSecret, tv: user.tokenVersion },
          jwtSecret(env),
          300
        );
        return json({
          status: "2FA_REQUIRED",
          code: "2FA_REQUIRED",
          pendingToken,
          email: user.email,
        });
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

    // --- 2FA (TOTP) Endpoints ---
    if (pathname === "/api/auth/2fa/enable" && request.method === "POST") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      const secret = generateTotpSecret();
      const issuer = encodeURIComponent("GP Pharmacy");
      const label = encodeURIComponent(`GP Pharmacy:${auth.user.email}`);
      const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}`;
      const svg = await QRCode.toString(otpauthUrl, { type: "svg", width: 200, margin: 1 });
      const qrDataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
      const pendingToken = await signJwt(
        { sub: auth.user.id, email: auth.user.email, role: "2FA_SETUP", sid: secret, tv: auth.user.tokenVersion },
        jwtSecret(env),
        600
      );
      return json({
        pendingToken,
        setup: { otpauthUrl, secret, qrDataUrl },
      });
    }

    if (pathname === "/api/auth/2fa/enable/confirm" && request.method === "POST") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      const body = await readJson<{ pendingToken?: string; code?: string }>(request);
      const pending = body.pendingToken ? await verifyJwt(body.pendingToken, jwtSecret(env)) : null;
      if (!pending || pending.role !== "2FA_SETUP" || pending.sub !== auth.user.id) {
        return json({ error: "Setup session expired. Please start again." }, 400);
      }
      const secret = pending.sid;
      if (!(await verifyTotpCode(secret, String(body.code ?? "")))) {
        return json({ error: "Invalid 6-digit code. Check your authenticator app." }, 400);
      }
      const recoveryCodes = generateRecoveryCodes(8);
      const hashes = await Promise.all(recoveryCodes.map((c) => sha256Hex(c)));
      await env.DB.prepare(
        `UPDATE User SET totpEnabled = 1, totpSecret = ?, totpVerifiedAt = CURRENT_TIMESTAMP, totpRecoveryHashes = ? WHERE id = ?`
      )
        .bind(secret, JSON.stringify(hashes), auth.user.id)
        .run();
      const updated = await env.DB.prepare(`SELECT * FROM User WHERE id = ? LIMIT 1`)
        .bind(auth.user.id)
        .first<D1UserRow>();
      return json({ ok: true, user: updated ? userPublic(updated) : userPublic(auth.user), recoveryCodes });
    }

    if (pathname === "/api/auth/2fa/disable" && request.method === "POST") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      const body = await readJson<{ password?: string; code?: string }>(request);
      if (!verifyPassword(String(body.password ?? ""), auth.user.passwordHash)) {
        return json({ error: "Incorrect password." }, 400);
      }
      if (auth.user.totpSecret && !(await verifyTotpCode(auth.user.totpSecret, String(body.code ?? "")))) {
        return json({ error: "Invalid 6-digit code." }, 400);
      }
      await env.DB.prepare(
        `UPDATE User SET totpEnabled = 0, totpSecret = NULL, totpVerifiedAt = NULL, totpRecoveryHashes = NULL WHERE id = ?`
      )
        .bind(auth.user.id)
        .run();
      const updated = await env.DB.prepare(`SELECT * FROM User WHERE id = ? LIMIT 1`)
        .bind(auth.user.id)
        .first<D1UserRow>();
      return json({ ok: true, user: updated ? userPublic(updated) : userPublic(auth.user) });
    }

    if (pathname === "/api/auth/2fa/verify" && request.method === "POST") {
      const body = await readJson<{ pendingToken?: string; code?: string }>(request);
      const pending = body.pendingToken ? await verifyJwt(body.pendingToken, jwtSecret(env)) : null;
      if (!pending || pending.role !== "2FA_PENDING") {
        return json({ error: "2FA session expired. Please sign in again." }, 401);
      }
      const user = await env.DB.prepare(`SELECT * FROM User WHERE id = ? LIMIT 1`)
        .bind(pending.sub)
        .first<D1UserRow>();
      if (!user || !user.totpSecret) return json({ error: "Invalid user." }, 401);
      const rawCode = String(body.code ?? "").trim().toUpperCase();
      let ok = await verifyTotpCode(user.totpSecret, rawCode);
      if (!ok && user.totpRecoveryHashes) {
        const hashes = JSON.parse(user.totpRecoveryHashes) as string[];
        const targetHash = await sha256Hex(rawCode);
        const idx = hashes.indexOf(targetHash);
        if (idx >= 0) {
          hashes.splice(idx, 1);
          await env.DB.prepare(`UPDATE User SET totpRecoveryHashes = ? WHERE id = ?`)
            .bind(JSON.stringify(hashes), user.id)
            .run();
          ok = true;
        }
      }
      if (!ok) return json({ error: "Invalid authenticator or recovery code." }, 400);

      const sessionId = randomId();
      const refreshRaw = randomId() + randomId();
      const refreshHash = await sha256Hex(refreshRaw);
      const expiresAt = new Date(Date.now() + SESSION_TTL_SEC * 1000).toISOString();
      await env.DB.prepare(
        `INSERT INTO Session (id, userId, createdAt, lastSeenAt, expiresAt, refreshTokenHash, refreshExpiresAt, userAgent, ip)
         VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?, ?, ?, ?)`
      )
        .bind(sessionId, user.id, expiresAt, refreshHash, expiresAt, request.headers.get("user-agent") ?? null, request.headers.get("cf-connecting-ip") ?? null)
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

    // --- Admin Dashboard & User Management on D1 ---
    if (pathname === "/api/admin/users" && request.method === "GET") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      if (!isAdminRole(auth.user.role)) return json({ error: "Forbidden" }, 403);

      const pageParam = Number(url.searchParams.get("page") ?? 0);
      const limitParam = Number(url.searchParams.get("limit") ?? 0);
      const search = (url.searchParams.get("search") ?? "").trim();
      const roleFilter = (url.searchParams.get("role") ?? "").trim();
      const programFilter = (url.searchParams.get("program") ?? "").trim();

      let whereSql = `WHERE 1=1`;
      const binds: unknown[] = [];
      if (roleFilter && roleFilter !== "ALL") {
        whereSql += ` AND role = ?`;
        binds.push(roleFilter);
      }
      if (programFilter && programFilter !== "ALL") {
        whereSql += ` AND program = ?`;
        binds.push(programFilter);
      }
      if (search) {
        whereSql += ` AND (name LIKE ? OR email LIKE ? OR rollNo LIKE ?)`;
        binds.push(`%${search}%`, `%${search}%`, `%${search}%`);
      }

      const usePagination = pageParam > 0 || limitParam > 0;
      const limit = usePagination ? Math.min(200, Math.max(1, limitParam || 50)) : 200;
      const page = usePagination ? Math.max(1, pageParam || 1) : 1;
      const offset = (page - 1) * limit;

      const [rows, countRow, roleStats] = await Promise.all([
        env.DB.prepare(
          `SELECT id, email, name, role, program, levelType, level, section, rollNo, isActive, createdAt
           FROM User ${whereSql} ORDER BY createdAt DESC LIMIT ? OFFSET ?`
        )
          .bind(...binds, limit, offset)
          .all<D1UserRow & { createdAt: string }>(),
        env.DB.prepare(`SELECT COUNT(*) AS c FROM User ${whereSql}`)
          .bind(...binds)
          .first<{ c: number }>(),
        env.DB.prepare(`SELECT role, COUNT(*) AS cnt FROM User GROUP BY role`).all<{
          role: string;
          cnt: number;
        }>(),
      ]);

      const total = Number(countRow?.c ?? 0);
      const users = rows.results.map((u) => ({
        ...u,
        isActive: Boolean(u.isActive),
      }));
      const stats = roleStats.results.map((r) => ({
        role: r.role,
        _count: { role: Number(r.cnt ?? 0) },
      }));
      return json({
        users,
        stats,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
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

    if (pathname === "/api/admin/notifications" && request.method === "GET") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      return json({ items: [] });
    }

    if (pathname === "/api/admin/audit-logs" && request.method === "GET") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      if (!isAdminRole(auth.user.role)) return json({ error: "Forbidden" }, 403);
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 50)));
      const page = Math.max(1, Number(url.searchParams.get("page") ?? 1));
      const offset = (page - 1) * limit;
      const [logs, countRow] = await Promise.all([
        env.DB.prepare(`SELECT * FROM AuditLog ORDER BY createdAt DESC LIMIT ? OFFSET ?`).bind(limit, offset).all(),
        env.DB.prepare(`SELECT COUNT(*) AS c FROM AuditLog`).first<{ c: number }>(),
      ]);
      const total = Number(countRow?.c ?? 0);
      return json({
        logs: logs.results,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      });
    }

    // --- Phase 2 & Phase 3: Tests, Question Banks, Leaderboard, Roster, Settings, Sessions ---
    if (
      pathname.startsWith("/api/admin/") ||
      pathname.startsWith("/api/staff/") ||
      pathname.startsWith("/api/student/") ||
      pathname.startsWith("/api/question-banks") ||
      pathname.startsWith("/api/skills") ||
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
      const p4 = await handlePhase4Routes(request, pathname, env.DB, auth.user);
      if (p4) return p4;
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
      await purgeEdgeCache([`${url.origin}/__cache/student-notifications`]);
      return json({ ok: true, id }, 201);
    }

    if (pathname.startsWith("/api/admin/announcements/") && request.method === "DELETE") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      if (!isAdminRole(auth.user.role)) return json({ error: "Forbidden" }, 403);
      const id = pathname.replace("/api/admin/announcements/", "");
      await env.DB.prepare(`DELETE FROM CampusAnnouncement WHERE id = ?`).bind(id).run();
      await purgeEdgeCache([`${url.origin}/__cache/student-notifications`]);
      return json({ ok: true });
    }

    // --- 2FA (TOTP) Endpoints ---
    if (pathname === "/api/auth/2fa/enable" && request.method === "POST") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      const secret = generateTotpSecret();
      const issuer = encodeURIComponent("GP Pharmacy");
      const label = encodeURIComponent(`GP Pharmacy:${auth.user.email}`);
      const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}`;
      const svg = await QRCode.toString(otpauthUrl, { type: "svg", width: 200, margin: 1 });
      const qrDataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
      const pendingToken = await signJwt(
        { sub: auth.user.id, email: auth.user.email, role: "2FA_SETUP", sid: secret, tv: auth.user.tokenVersion },
        jwtSecret(env),
        600
      );
      return json({
        pendingToken,
        setup: { otpauthUrl, secret, qrDataUrl },
      });
    }

    if (pathname === "/api/auth/2fa/enable/confirm" && request.method === "POST") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      const body = await readJson<{ pendingToken?: string; code?: string }>(request);
      const pending = body.pendingToken ? await verifyJwt(body.pendingToken, jwtSecret(env)) : null;
      if (!pending || pending.role !== "2FA_SETUP" || pending.sub !== auth.user.id) {
        return json({ error: "Setup session expired. Please start again." }, 400);
      }
      const secret = pending.sid;
      if (!(await verifyTotpCode(secret, String(body.code ?? "")))) {
        return json({ error: "Invalid 6-digit code. Check your authenticator app." }, 400);
      }
      const recoveryCodes = generateRecoveryCodes(8);
      const hashes = await Promise.all(recoveryCodes.map((c) => sha256Hex(c)));
      await env.DB.prepare(
        `UPDATE User SET totpEnabled = 1, totpSecret = ?, totpVerifiedAt = CURRENT_TIMESTAMP, totpRecoveryHashes = ? WHERE id = ?`
      )
        .bind(secret, JSON.stringify(hashes), auth.user.id)
        .run();
      const updated = await env.DB.prepare(`SELECT * FROM User WHERE id = ? LIMIT 1`)
        .bind(auth.user.id)
        .first<D1UserRow>();
      return json({ ok: true, user: updated ? userPublic(updated) : userPublic(auth.user), recoveryCodes });
    }

    if (pathname === "/api/auth/2fa/disable" && request.method === "POST") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      const body = await readJson<{ password?: string; code?: string }>(request);
      if (!verifyPassword(String(body.password ?? ""), auth.user.passwordHash)) {
        return json({ error: "Incorrect password." }, 400);
      }
      if (auth.user.totpSecret && !(await verifyTotpCode(auth.user.totpSecret, String(body.code ?? "")))) {
        return json({ error: "Invalid 6-digit code." }, 400);
      }
      await env.DB.prepare(
        `UPDATE User SET totpEnabled = 0, totpSecret = NULL, totpVerifiedAt = NULL, totpRecoveryHashes = NULL WHERE id = ?`
      )
        .bind(auth.user.id)
        .run();
      const updated = await env.DB.prepare(`SELECT * FROM User WHERE id = ? LIMIT 1`)
        .bind(auth.user.id)
        .first<D1UserRow>();
      return json({ ok: true, user: updated ? userPublic(updated) : userPublic(auth.user) });
    }

    if (pathname === "/api/auth/2fa/verify" && request.method === "POST") {
      const body = await readJson<{ pendingToken?: string; code?: string }>(request);
      const pending = body.pendingToken ? await verifyJwt(body.pendingToken, jwtSecret(env)) : null;
      if (!pending || pending.role !== "2FA_PENDING") {
        return json({ error: "2FA session expired. Please sign in again." }, 401);
      }
      const user = await env.DB.prepare(`SELECT * FROM User WHERE id = ? LIMIT 1`)
        .bind(pending.sub)
        .first<D1UserRow>();
      if (!user || !user.totpSecret) return json({ error: "Invalid user." }, 401);
      const rawCode = String(body.code ?? "").trim().toUpperCase();
      let ok = await verifyTotpCode(user.totpSecret, rawCode);
      if (!ok && user.totpRecoveryHashes) {
        const hashes = JSON.parse(user.totpRecoveryHashes) as string[];
        const targetHash = await sha256Hex(rawCode);
        const idx = hashes.indexOf(targetHash);
        if (idx >= 0) {
          hashes.splice(idx, 1);
          await env.DB.prepare(`UPDATE User SET totpRecoveryHashes = ? WHERE id = ?`)
            .bind(JSON.stringify(hashes), user.id)
            .run();
          ok = true;
        }
      }
      if (!ok) return json({ error: "Invalid authenticator or recovery code." }, 400);

      const sessionId = randomId();
      const refreshRaw = randomId() + randomId();
      const refreshHash = await sha256Hex(refreshRaw);
      const expiresAt = new Date(Date.now() + SESSION_TTL_SEC * 1000).toISOString();
      await env.DB.prepare(
        `INSERT INTO Session (id, userId, createdAt, lastSeenAt, expiresAt, refreshTokenHash, refreshExpiresAt, userAgent, ip)
         VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?, ?, ?, ?)`
      )
        .bind(sessionId, user.id, expiresAt, refreshHash, expiresAt, request.headers.get("user-agent") ?? null, request.headers.get("cf-connecting-ip") ?? null)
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
}
