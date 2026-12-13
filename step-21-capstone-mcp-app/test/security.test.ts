import { describe, expect, it } from "vitest";
import { fetchClientMetadataResource, isAllowedMetadataUrl } from "../src/cimd-fetch";
import { errorSummary } from "../src/log";
import { hashPassword, verifyPassword } from "../src/password";

describe("password hashing (PBKDF2 via WebCrypto)", () => {
  it("verifies the right password and rejects a wrong one", async () => {
    const hash = await hashPassword("correct-horse-battery-staple");
    expect(hash).toMatch(/^pbkdf2-sha256\$100000\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
    expect(await verifyPassword({ hash, password: "correct-horse-battery-staple" })).toBe(true);
    expect(await verifyPassword({ hash, password: "correct-horse-battery-stapl" })).toBe(false);
  });

  it("salts every hash, so two users with the same password get different hashes", async () => {
    expect(await hashPassword("same-password-123")).not.toBe(await hashPassword("same-password-123"));
  });

  it("rejects malformed or unknown hash formats instead of throwing", async () => {
    for (const hash of ["", "plain-text", "scrypt$1$aa$bb", "pbkdf2-sha256$999999999$aa$bb"]) {
      expect(await verifyPassword({ hash, password: "x" })).toBe(false);
    }
  });
});

describe("logged errors hide secrets", () => {
  it("masks emails, tokens, connection passwords and long secrets, and stays short", () => {
    const summary = errorSummary(new Error("connect postgres://neondb_owner:s3cret@ep.example/neondb failed for sana@example.test bearer eyJhbGciOi.eyJzdWIi.sig and npg_live_key"));
    expect(summary).not.toContain("s3cret");
    expect(summary).not.toContain("sana@example.test");
    expect(summary).not.toContain("eyJhbGciOi");
    expect(summary).not.toContain("npg_live_key");
    expect(summary.length).toBeLessThanOrEqual(200);
  });
});

describe("CIMD metadata fetch guard (SSRF)", () => {
  it("allows only public HTTPS domain names", () => {
    const ok = ["https://claude.ai/oauth/mcp-oauth-client-metadata", "https://chatgpt.com/.well-known/client.json"];
    const blocked = [
      "http://claude.ai/client.json", // not HTTPS
      "https://127.0.0.1/client.json", // IP literal
      "https://[::1]/client.json",
      "https://169.254.169.254/latest/meta-data", // cloud metadata address
      "https://localhost/client.json",
      "https://printer.local/client.json",
      "https://intranet/client.json", // no dot: an internal name
      "https://user:pass@example.com/client.json",
      "https://example.com:8443/client.json",
    ];
    for (const url of ok) expect(isAllowedMetadataUrl(new URL(url)), url).toBe(true);
    for (const url of blocked) expect(isAllowedMetadataUrl(new URL(url)), url).toBe(false);
  });

  it("refuses to fetch a blocked URL before any network call", async () => {
    await expect(fetchClientMetadataResource("https://127.0.0.1/client.json")).rejects.toThrow(/only public HTTPS/);
  });
});
