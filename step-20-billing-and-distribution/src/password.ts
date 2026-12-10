/**
 * Password hashing with PBKDF2-SHA256 through WebCrypto.
 *
 * Why not Better Auth's default (scrypt in pure JavaScript)? It can use more
 * CPU time than the Workers Free plan allows for one request (10 ms), and the
 * sign-up then fails with error 1102. WebCrypto's PBKDF2 runs natively, so it
 * is much cheaper in CPU time.
 *
 * 100,000 iterations is the most Workers allows for PBKDF2. OWASP suggests
 * 600,000 for PBKDF2-SHA256, so this is a trade-off for the platform; on a
 * paid plan you could switch back to scrypt. Each hash has its own random
 * 16-byte salt, and the stored string says how it was made, so the iteration
 * count can change later without breaking old passwords.
 */

const ITERATIONS = 100_000;
const KEY_BITS = 256;

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, KEY_BITS);
  return new Uint8Array(bits);
}

/** Returns "pbkdf2-sha256$<iterations>$<salt hex>$<hash hex>". */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(password, salt, ITERATIONS);
  return `pbkdf2-sha256$${ITERATIONS}$${toHex(salt)}$${toHex(hash)}`;
}

export async function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  const [scheme, iterationsText, saltHex, hashHex] = hash.split("$");
  const iterations = Number(iterationsText);
  if (scheme !== "pbkdf2-sha256" || !Number.isInteger(iterations) || iterations < 1 || iterations > ITERATIONS || !saltHex || !hashHex) {
    return false;
  }
  const expected = fromHex(hashHex);
  const actual = await derive(password, fromHex(saltHex), iterations);
  // Compare in constant time, so the time taken doesn't leak how many bytes matched.
  return expected.length === actual.length && crypto.subtle.timingSafeEqual(expected, actual);
}
