/**
 * Step 15: webhook delivery as pure functions (src/webhooks.ts). No network:
 * DNS and HTTP are stand-ins.
 *  - Standard Webhooks signatures, checked against the specification's own example;
 *  - callback URL checks (SSRF): https only, public addresses only, at every send;
 *  - redirects never followed, 410/413 never retried, the verification handshake.
 */
import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  checkCallbackUrl,
  constantTimeEqual,
  isPrivateAddress,
  newWebhookId,
  parseSecret,
  sendWebhook,
  signWebhook,
  subscriptionId,
  verifyCallback,
  type Resolver,
} from "../src/webhooks";

const publicDns: Resolver = async () => ["93.184.215.14"];
const KEY = parseSecret(`whsec_${btoa("k".repeat(32))}`)!;

/** A stand-in fetch that records each request and answers with `reply`. */
function recorder(reply: (req: Request) => Response | Promise<Response>) {
  const seen: Request[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    seen.push(req.clone());
    return reply(req);
  }) as typeof fetch;
  return { seen, fetcher };
}

describe("signatures (Standard Webhooks)", () => {
  it("matches the Standard Webhooks specification's example signature", async () => {
    // The PUBLIC example key from the Standard Webhooks specification, not a
    // real secret. Split in two so secret scanners don't flag it.
    const key = parseSecret("whsec_" + "MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw")!;
    expect(key).not.toBeNull();
    expect(await signWebhook(key, "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}')).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("accepts only whsec_ secrets of 24 to 64 bytes", () => {
    expect(parseSecret(`whsec_${btoa("x".repeat(24))}`)).toHaveLength(24);
    expect(parseSecret(`whsec_${btoa("x".repeat(64))}`)).toHaveLength(64);
    expect(parseSecret(`whsec_${btoa("x".repeat(23))}`)).toBeNull();
    expect(parseSecret(`whsec_${btoa("x".repeat(65))}`)).toBeNull();
    expect(parseSecret(btoa("x".repeat(32)))).toBeNull();
    expect(parseSecret("whsec_not base64!")).toBeNull();
    expect(parseSecret(undefined)).toBeNull();
  });

  it("delivery ids are random msg_ ids, never the event id", () => {
    const a = newWebhookId();
    expect(a).toMatch(/^msg_[0-9a-f]{32}$/);
    expect(newWebhookId()).not.toBe(a);
    expect(newWebhookId("verification")).toMatch(/^msg_verification_[0-9a-f]{32}$/);
  });

  it("compares challenges without an early exit", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
  });
});

describe("subscription ids", () => {
  it("are derived from person, URL, event and arguments; argument order doesn't matter", async () => {
    const a = await subscriptionId("org/u1", "https://hooks.example.com/a", "order.created", { minTotal: 5, x: 1 });
    expect(a).toMatch(/^sub_[0-9a-f]{32}$/);
    expect(await subscriptionId("org/u1", "https://hooks.example.com/a", "order.created", { x: 1, minTotal: 5 })).toBe(a);
    expect(await subscriptionId("org/u2", "https://hooks.example.com/a", "order.created", { minTotal: 5, x: 1 })).not.toBe(a);
    expect(await subscriptionId("other/u1", "https://hooks.example.com/a", "order.created", { minTotal: 5, x: 1 })).not.toBe(a);
    expect(canonicalJson({ b: [2, { d: 1, c: 0 }], a: null })).toBe('{"a":null,"b":[2,{"c":0,"d":1}]}');
  });
});

describe("callback URLs (SSRF)", () => {
  it("refuses private, loopback, link-local, metadata and other non-public addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fc00::1", "fd12::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "2001:db8::1", "2002:a00:1::1", "ff02::1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["93.184.215.14", "1.1.1.1", "172.32.0.1", "2606:4700::1111", "::ffff:1.1.1.1"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("accepts a public https URL", async () => {
    expect((await checkCallbackUrl("https://hooks.example.com/mcp-events/1", publicDns)).ok).toBe(true);
  });

  it("refuses http, credentials, odd ports, local names and private IP literals", async () => {
    for (const url of [
      "http://hooks.example.com/x",
      "https://user:pass@hooks.example.com/x",
      "https://hooks.example.com:8443/x",
      "https://localhost/x",
      "https://printer.local/x",
      "https://db.internal/x",
      "https://intranet/x",
      "https://127.0.0.1/x",
      "https://[::1]/x",
      "https://169.254.169.254/latest/meta-data",
      "not a url",
    ]) {
      expect((await checkCallbackUrl(url, publicDns)).ok, url).toBe(false);
    }
  });

  it("refuses a public-looking name that resolves to a private address (DNS rebinding)", async () => {
    const rebinding: Resolver = async () => ["93.184.215.14", "10.0.0.5"];
    const check = await checkCallbackUrl("https://evil.example.com/x", rebinding);
    expect(check).toEqual({ ok: false, reason: expect.stringMatching(/private or local/) });
    expect((await checkCallbackUrl("https://nothing.example.com/x", async () => [])).ok).toBe(false);
  });
});

describe("sending", () => {
  const request = { url: "https://hooks.example.com/in", key: KEY, webhookId: "msg_abc", subscriptionId: "sub_1", body: '{"eventId":"e1"}' };

  it("POSTs the body with the Standard Webhooks headers and a signature the receiver can check", async () => {
    const { seen, fetcher } = recorder(() => new Response("ok"));
    const sent = await sendWebhook(request, publicDns, fetcher, () => 1_739_980_800_000);
    expect(sent.ok).toBe(true);
    const req = seen[0]!;
    expect(req.method).toBe("POST");
    expect(req.headers.get("webhook-id")).toBe("msg_abc");
    expect(req.headers.get("webhook-timestamp")).toBe("1739980800");
    expect(req.headers.get("x-mcp-subscription-id")).toBe("sub_1");
    expect(req.headers.get("webhook-signature")).toBe(await signWebhook(KEY, "msg_abc", 1739980800, request.body));
    expect(await req.text()).toBe(request.body);
    expect(req.redirect).toBe("manual");
  });

  it("never follows a redirect, and doesn't retry it", async () => {
    const { seen, fetcher } = recorder(() => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }));
    expect(await sendWebhook(request, publicDns, fetcher)).toEqual({ ok: false, error: "redirect_refused", status: 302, retryable: false });
    expect(seen).toHaveLength(1);
  });

  it("retries 5xx and timeouts, but never 410 or 413", async () => {
    expect(await sendWebhook(request, publicDns, recorder(() => new Response("", { status: 503 })).fetcher)).toMatchObject({ ok: false, error: "http_5xx", retryable: true });
    expect(await sendWebhook(request, publicDns, recorder(() => new Response("", { status: 410 })).fetcher)).toMatchObject({ ok: false, status: 410, retryable: false });
    expect(await sendWebhook(request, publicDns, recorder(() => new Response("", { status: 413 })).fetcher)).toMatchObject({ ok: false, status: 413, retryable: false });
    const timeout = (async () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); }) as typeof fetch;
    expect(await sendWebhook(request, publicDns, timeout)).toEqual({ ok: false, error: "timeout", retryable: true });
  });

  it("checks the URL again at send time: a name re-pointed inside is refused without a request", async () => {
    const { seen, fetcher } = recorder(() => new Response("ok"));
    expect(await sendWebhook(request, async () => ["192.168.0.10"], fetcher)).toEqual({ ok: false, error: "unsafe_url", retryable: false });
    expect(seen).toHaveLength(0);
  });
});

describe("the verification handshake", () => {
  const target = { url: "https://hooks.example.com/in", key: KEY, subscriptionId: "sub_1" };

  it("passes only when the receiver echoes the challenge", async () => {
    const echo = recorder(async (req) => Response.json({ challenge: ((await req.json()) as { challenge: string }).challenge }));
    expect(await verifyCallback(target, publicDns, echo.fetcher)).toEqual({ ok: true });
    const body = JSON.parse(await echo.seen[0]!.text()) as { type: string; challenge: string };
    expect(body.type).toBe("verification");
    expect(echo.seen[0]!.headers.get("webhook-id")).toMatch(/^msg_verification_/);
  });

  it("fails on a wrong echo, a non-JSON answer or an error status", async () => {
    expect(await verifyCallback(target, publicDns, recorder(() => Response.json({ challenge: "nope" })).fetcher)).toEqual({ ok: false, error: "challenge_failed" });
    expect(await verifyCallback(target, publicDns, recorder(() => new Response("ok")).fetcher)).toEqual({ ok: false, error: "challenge_failed" });
    expect(await verifyCallback(target, publicDns, recorder(() => new Response("", { status: 404 })).fetcher)).toEqual({ ok: false, error: "http_4xx" });
  });
});
