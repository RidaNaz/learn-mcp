import { describe, expect, it } from "vitest";
import { verifyStripeSignature } from "../src/stripe-signature";

const SECRET = "whsec_local_test_secret";
const NOW = 1_798_900_000_000;

async function signature(body: string, timestamp: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`));
  const hex = [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `t=${timestamp},v1=${hex}`;
}

describe("Stripe webhook signature verification", () => {
  it("accepts a current signature over the exact raw body and any valid v1 candidate", async () => {
    const body = '{"id":"evt_test","type":"checkout.session.completed"}';
    const signed = await signature(body, Math.floor(NOW / 1000));
    const valid = signed.slice(signed.indexOf("v1=") + 3);
    expect(await verifyStripeSignature(body, `t=${Math.floor(NOW / 1000)},v1=${"0".repeat(64)},v1=${valid}`, SECRET, NOW)).toBe(true);
  });

  it("rejects a changed body, malformed header, missing secret and stale timestamp", async () => {
    const body = '{"id":"evt_test"}';
    const signed = await signature(body, Math.floor(NOW / 1000));
    expect(await verifyStripeSignature(`${body} `, signed, SECRET, NOW)).toBe(false);
    expect(await verifyStripeSignature(body, "v1=bad", SECRET, NOW)).toBe(false);
    expect(await verifyStripeSignature(body, signed, "", NOW)).toBe(false);
    expect(await verifyStripeSignature(body, await signature(body, Math.floor(NOW / 1000) - 301), SECRET, NOW)).toBe(false);
  });

  it("refuses duplicate timestamps and unsafe tolerance settings", async () => {
    const body = "{}";
    const signed = await signature(body, Math.floor(NOW / 1000));
    expect(await verifyStripeSignature(body, `${signed},t=${Math.floor(NOW / 1000)}`, SECRET, NOW)).toBe(false);
    await expect(verifyStripeSignature(body, signed, SECRET, NOW, 0)).rejects.toThrow("tolerance");
  });
});
