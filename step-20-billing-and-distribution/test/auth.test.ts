import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE, RESOURCE, companiesOf, connect, getAccessToken, signUp, workerFetch, type FlowLog } from "./helpers";

const listTools = (body = { jsonrpc: "2.0", id: 1, method: "tools/list" }) => ({
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify(body),
});

describe("discovery: how Claude and ChatGPT find where to sign in", () => {
  it("answers /mcp without a token with 401 and a pointer to the resource metadata", async () => {
    const res = await workerFetch(RESOURCE, listTools());
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("publishes protected resource metadata (RFC 9728) for /mcp", async () => {
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      const res = await workerFetch(BASE + path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      const doc = (await res.json()) as { resource: string; authorization_servers: string[] };
      expect(doc.resource).toBe(RESOURCE);
      expect(doc.authorization_servers).toEqual([`${BASE}/api/auth`]);
    }
  });

  it("publishes authorization server metadata (RFC 8414) with CIMD preferred and DCR as fallback", async () => {
    const res = await workerFetch(`${BASE}/.well-known/oauth-authorization-server/api/auth`);
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Record<string, unknown>;
    expect(doc.issuer).toBe(`${BASE}/api/auth`);
    expect(doc.client_id_metadata_document_supported).toBe(true);
    expect(doc.registration_endpoint).toBe(`${BASE}/api/auth/oauth2/register`);
    expect(doc.code_challenge_methods_supported).toEqual(["S256"]);
    // Only user sign-in grants: no client_credentials, so every token belongs to a person.
    expect(doc.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
  });
});

describe("the full sign-in flow", () => {
  it("signs a new user up into a personal company where they are admin", async () => {
    const user = await signUp("Amna");
    const companies = await companiesOf(user);
    expect(companies).toHaveLength(1);
    expect(companies[0]!.name).toBe("Amna's company");
    const row = await env.DB.prepare(`SELECT role FROM member WHERE userId = ?`).bind(user.userId).first<{ role: string }>();
    expect(row?.role).toBe("admin");
  });

  it("runs authorize → consent → token and the token works on /mcp", async () => {
    const user = await signUp("Bilal");
    const log: FlowLog = { pages: [] };
    const token = await getAccessToken(user, { log });
    // One company: no company question, straight to consent.
    expect(log.pages).toEqual(["/consent"]);

    // A JWT access token bound to our /mcp resource, carrying user and company.
    const [, payload] = token.split(".");
    const claims = JSON.parse(atob(payload!.replaceAll("-", "+").replaceAll("_", "/"))) as Record<string, unknown>;
    const [company] = await companiesOf(user);
    expect(claims.aud).toContain(RESOURCE);
    expect(claims.sub).toBe(user.userId);
    expect(claims.org).toBe(company!.id);

    const client = await connect(token);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain("describe_schema");
  });
});
