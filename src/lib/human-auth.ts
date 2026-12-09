/**
 * Human sign-in — the credential a person types on the web UI.
 *
 * Agents keep using Bearer tokens (`agent_tokens`, minted by an admin, shown once). A person
 * proves who they are with a username + password instead, and the server hands back a session
 * token that behaves exactly like an agent token on every API call. So the password crosses the
 * wire only on `POST /auth/login` and `POST /auth/change-password`, never on ordinary reads.
 *
 * Storage format is self-describing (`algo`, `iterations`, `salt`, `password_hash`) so the
 * work factor can be raised later without a schema change: an old row keeps verifying with the
 * count it was written with.
 */

/** PBKDF2-SHA256 work factor for newly written passwords.
 *  Cloudflare Workers (workerd) refuses PBKDF2 above 100,000 iterations —
 *  "Pbkdf2 failed: iteration counts above 100000 are not supported" — so the platform ceiling is
 *  also the work factor. Raising this needs a platform that allows more. */
export const PBKDF2_ITERATIONS = 100_000;
/** Refuse to verify anything above what the runtime can actually compute. */
export const PBKDF2_MAX_ITERATIONS = 100_000;
/**
 * One character is enough: this is a single-person workspace behind its own deployment, and a
 * length floor only ever locked the owner out of their own door. Only an empty password is
 * refused; the PBKDF2 cost and the login throttle are what defend the account.
 */
export const PASSWORD_MIN_LENGTH = 1;
export const PASSWORD_MAX_LENGTH = 200;
/** Human session tokens carry their own prefix so `authenticate` can route them cheaply. */
export const HUMAN_TOKEN_PREFIX = "bl_h_";
export const HUMAN_SESSION_DAYS = 180;

export interface PasswordRecord {
  algo: string;
  iterations: number;
  salt: string;
  password_hash: string;
}

export interface HashedPassword {
  algo: "pbkdf2-sha256";
  iterations: number;
  salt: string;
  password_hash: string;
}

const KEY_BITS = 256;

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

/** Compare two equal-length hex strings without leaking where they differ. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function derive(password: string, saltHex: string, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password.normalize("NFKC")),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: fromHex(saltHex), iterations },
    key,
    KEY_BITS,
  );
  return toHex(new Uint8Array(bits));
}

/** Hash a new password with a fresh salt. */
export async function hashPassword(
  password: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<HashedPassword> {
  const salt = randomHex(16);
  const hash = await derive(password, salt, iterations);
  return { algo: "pbkdf2-sha256", iterations, salt, password_hash: hash };
}

/** Verify a password against a stored row (unknown algo / bad hex is a plain mismatch). */
export async function verifyPassword(password: string, record: PasswordRecord): Promise<boolean> {
  if (record.algo !== "pbkdf2-sha256") return false;
  const iterations = Number(record.iterations);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > PBKDF2_MAX_ITERATIONS) return false;
  try {
    const candidate = await derive(password, record.salt, iterations);
    return timingSafeEqual(candidate, record.password_hash);
  } catch {
    return false;
  }
}

/**
 * A record that never matches, used when the username does not exist: the login route still
 * pays the PBKDF2 cost so response time does not reveal which usernames are real.
 */
export const DUMMY_PASSWORD_RECORD: PasswordRecord = {
  algo: "pbkdf2-sha256",
  iterations: PBKDF2_ITERATIONS,
  salt: "00000000000000000000000000000000",
  password_hash: "0".repeat(64),
};

/**
 * A username is whatever the owner can type easily: any letter (Korean included) or digit, 1 to
 * 64 characters, with `_ . @ + -` allowed too. No spaces — the field is trimmed and lowercased
 * before this runs.
 */
export const USERNAME_RE = /^[\p{L}\p{N}._@+-]{1,64}$/u;

/** Trim + lowercase so a phone keyboard's stray space or capital does not lock someone out. */
export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function passwordProblem(password: string): "too_short" | "too_long" | null {
  if (password.length < PASSWORD_MIN_LENGTH) return "too_short";
  if (password.length > PASSWORD_MAX_LENGTH) return "too_long";
  return null;
}

export interface LoginThrottle {
  /** Milliseconds the caller must wait, or 0 when it may try. */
  check(key: string): number;
  /**
   * Count an attempt *before* the password is hashed.
   *
   * `check()` followed by `fail()` only counted a wrong password after PBKDF2 had already run, so
   * a burst of parallel guesses all passed the check first and each paid (and got) its own hash.
   * Reserving the slot first makes the burst cost the attacker the same wall clock as a queue.
   * Returns the lock window in ms (0 while the caller may go ahead).
   */
  reserve(key: string): number;
  /** Record a failure; returns the lock window in seconds once the limit is reached. */
  fail(key: string): number;
  reset(key: string): void;
}

/**
 * Small in-memory guard against password guessing. A Worker isolate sees only part of the
 * traffic, so this is a speed bump, not a wall: the real defence is the PBKDF2 cost plus a
 * password nobody can enumerate.
 */
export function createLoginThrottle(opts?: { limit?: number; windowMs?: number; maxKeys?: number }): LoginThrottle {
  const limit = opts?.limit ?? 8;
  const windowMs = opts?.windowMs ?? 10 * 60_000;
  const maxKeys = opts?.maxKeys ?? 2_000;
  const hits = new Map<string, { count: number; first: number; lockedUntil: number }>();
  const prune = (now: number) => {
    if (hits.size < maxKeys) return;
    for (const [k, v] of hits) {
      if (v.lockedUntil < now && now - v.first > windowMs) hits.delete(k);
    }
    while (hits.size >= maxKeys) {
      const oldest = hits.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      hits.delete(oldest);
    }
  };
  return {
    check(key) {
      const entry = hits.get(key);
      if (!entry) return 0;
      const now = Date.now();
      if (entry.lockedUntil > now) return entry.lockedUntil - now;
      if (now - entry.first > windowMs) {
        hits.delete(key);
        return 0;
      }
      return 0;
    },
    reserve(key) {
      const now = Date.now();
      let entry = hits.get(key);
      if (entry && now - entry.first > windowMs && entry.lockedUntil <= now) {
        hits.delete(key);
        entry = undefined;
      }
      if (entry?.lockedUntil && entry.lockedUntil > now) return entry.lockedUntil - now;
      if (!entry) {
        prune(now);
        hits.set(key, { count: 1, first: now, lockedUntil: 0 });
        return 0;
      }
      entry.count += 1;
      if (entry.count >= limit) {
        entry.lockedUntil = now + windowMs;
        return windowMs;
      }
      return 0;
    },
    fail(key) {
      const now = Date.now();
      if (hits.size >= maxKeys) {
        for (const [k, v] of hits) {
          if (v.lockedUntil < now && now - v.first > windowMs) hits.delete(k);
        }
        if (hits.size >= maxKeys) {
          const oldest = hits.keys().next().value as string | undefined;
          if (oldest !== undefined) hits.delete(oldest);
        }
      }
      const entry = hits.get(key);
      if (!entry || now - entry.first > windowMs) {
        hits.set(key, { count: 1, first: now, lockedUntil: 0 });
        return 0;
      }
      entry.count += 1;
      if (entry.count >= limit) {
        entry.lockedUntil = now + windowMs;
        return Math.ceil(windowMs / 1000);
      }
      return 0;
    },
    reset(key) {
      hits.delete(key);
    },
  };
}
