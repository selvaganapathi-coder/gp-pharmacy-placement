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
  totpSecret?: string | null;
  totpRecoveryHashes?: string | null;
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
  let recoveryRemaining = 0;
  if (u.totpEnabled && u.totpRecoveryHashes) {
    try {
      const arr = JSON.parse(u.totpRecoveryHashes) as unknown;
      if (Array.isArray(arr)) recoveryRemaining = arr.length;
    } catch {
      recoveryRemaining = 0;
    }
  }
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
    totpRecoveryRemaining: recoveryRemaining,
  };
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function generateTotpSecret(bytesLen = 20): string {
  const bytes = new Uint8Array(bytesLen);
  crypto.getRandomValues(bytes);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str: string): Uint8Array {
  const clean = str.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

async function hotp(secret: string, counter: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    base32Decode(secret),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"]
  );
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setUint32(0, Math.floor(counter / 0x100000000));
  view.setUint32(4, counter >>> 0);
  const hmac = new Uint8Array(await crypto.subtle.sign("HMAC", key, buf));
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const code =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

export async function verifyTotpCode(secret: string, code: string): Promise<boolean> {
  const clean = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) return false;
  const step = Math.floor(Date.now() / 30_000);
  for (const delta of [-1, 0, 1]) {
    if ((await hotp(secret, step + delta)) === clean) return true;
  }
  return false;
}

export function generateRecoveryCodes(count = 8): string[] {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const buf = new Uint8Array(8);
    crypto.getRandomValues(buf);
    const s = Array.from(buf, (b) => chars[b % chars.length]).join("");
    codes.push(`${s.slice(0, 4)}-${s.slice(4)}`);
  }
  return codes;
}

function getEdgeCache(): Cache | null {
  try {
    return (caches as unknown as { default?: Cache }).default ?? null;
  } catch {
    return null;
  }
}

export async function cachedJson(
  cacheKey: string,
  ttlSec: number,
  producer: () => Promise<unknown>
): Promise<Response> {
  const cache = getEdgeCache();
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }
  const data = await producer();
  const res = new Response(JSON.stringify(data), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": `public, max-age=${ttlSec}`,
    },
  });
  if (cache) {
    await cache.put(cacheKey, res.clone());
  }
  return res;
}

export async function purgeEdgeCache(keys: string[]): Promise<void> {
  const cache = getEdgeCache();
  if (!cache) return;
  await Promise.all(keys.map((k) => cache.delete(k).catch(() => false)));
}
