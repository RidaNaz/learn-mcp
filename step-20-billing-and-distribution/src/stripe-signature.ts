const encoder = new TextEncoder();
const DEFAULT_TOLERANCE_SECONDS = 300;

function hexBytes(hex: string): Uint8Array | null {
  if (!/^[\da-f]{64}$/i.test(hex)) return null;
  return Uint8Array.from({ length: 32 }, (_, i) => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16));
}

/** Verifies Stripe's signature against the exact, unparsed request body. */
export async function verifyStripeSignature(
  body: string,
  header: string | null,
  secret: string,
  nowMilliseconds: number = Date.now(),
  toleranceSeconds: number = DEFAULT_TOLERANCE_SECONDS,
): Promise<boolean> {
  if (!header || header.length > 4096 || !secret || secret.length > 256) return false;
  if (!Number.isSafeInteger(toleranceSeconds) || toleranceSeconds < 1 || toleranceSeconds > 900) {
    throw new Error("Stripe signature tolerance must be between 1 and 900 seconds.");
  }

  let timestamp: number | undefined;
  const signatures: Uint8Array[] = [];
  for (const field of header.split(",")) {
    const equals = field.indexOf("=");
    if (equals < 1) continue;
    const name = field.slice(0, equals);
    const value = field.slice(equals + 1);
    if (name === "t") {
      if (timestamp !== undefined || !/^\d{1,12}$/.test(value)) return false;
      timestamp = Number(value);
    } else if (name === "v1") {
      const signature = hexBytes(value);
      if (signature) signatures.push(signature);
    }
  }

  const nowSeconds = Math.floor(nowMilliseconds / 1000);
  if (timestamp === undefined || Math.abs(nowSeconds - timestamp) > toleranceSeconds || signatures.length === 0) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signedPayload = encoder.encode(`${timestamp}.${body}`);
  for (const signature of signatures) {
    if (await crypto.subtle.verify("HMAC", key, signature, signedPayload)) return true;
  }
  return false;
}
