import bcrypt from "bcryptjs";

export const ACCESS_COOKIE = "placement_at";
export const REFRESH_COOKIE = "placement_rt";
export const ACCESS_TTL_SEC = 15 * 60;
export const SESSION_HOURS = 8;
export const SESSION_TTL_SEC = SESSION_HOURS * 60 * 60;
export const WARN_MINUTES = 5;

export interface JwtPayload {
  sub: string;
  email: string;
  role: string;
  sid: string;
  tv: number;
  exp: number;
}

export interface D1UserRow {
  id: string;
  email: string;
  passwordHash: string;
  mustChangePassword: number;
  failedLoginCount: number;
  lockedUntil: string | null;
  tokenVersion: number;
  name: string;
  role: string;
  program: string | null;
  levelType: string | null;
  level: number | null;
  section: string | null;
  rollNo: string | null;
  isActive: number;
  totpEnabled: number;
}

export function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

export async function signJwt(payload: Omit<JwtPayload, "exp">, secret: string, ttlSec = ACCESS_TTL_SEC): Promise<string> {
  const header = b64urlEncode(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const fullPayload: JwtPayload = { ...payload, exp: Math.floor(Date.now() / 1000) + ttlSec };
  const body = b64urlEncode(new TextEncoder().encode(JSON.stringify(fullPayload)));
  const data = `${header}.${body}`;
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(data));
  return `${data}.${b64urlEncode(new Uint8Array(sig))}`;
}

export async function verifyJwt(token: string, secret: string): Promise<JwtPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts as [string, string, string];
  const ok = await crypto.subtle.verify(
    "HMAC",
    await hmacKey(secret),
    b64urlDecode(sig),
    new TextEncoder().encode(`${header}.${body}`)
  );
  if (!ok) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(b64urlDecode(body))) as JwtPayload;
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function verifyPassword(plain: string, hash: string): boolean {
  if (!hash || !hash.startsWith("$2")) return false;
  return bcrypt.compareSync(plain, hash);
}

export function hashPassword(plain: string): string {
  return bcrypt.hashSync(plain, 10);
}

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.get("cookie") || "";
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function cookieHeader(name: string, value: string, maxAgeSec: number, isHttps: boolean): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttps) parts.push("Secure");
  return parts.join("; ");
}

export function userPublic(u: D1UserRow) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    program: u.program ?? null,
    levelType: u.levelType ?? null,
    level: u.level ?? null,
    section: u.section ?? null,
    rollNo: u.rollNo ?? null,
    mustChangePassword: Boolean(u.mustChangePassword),
    totpEnabled: Boolean(u.totpEnabled),
    totpRequired: false,
    totpRecoveryRemaining: 0,
  };
}
