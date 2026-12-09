/**
 * Test helpers that drive the REAL sign-in: a person signs up in a "browser"
 * (a cookie jar), an MCP client registers with Dynamic Client Registration,
 * runs the OAuth authorization-code flow with PKCE, picks a company, consents,
 * and gets an access token, exactly as Claude or ChatGPT would.
 */
import { exports } from "cloudflare:workers";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect } from "vitest";

export const BASE = "http://localhost";
export const RESOURCE = `${BASE}/mcp`;
const REDIRECT_URI = "https://client.example.test/callback";
const PASSWORD = "correct-horse-battery-staple";

/** Sends a request straight into our Worker, with the Host header a real client sends. */
export function workerFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  request.headers.set("host", "localhost");
  return exports.default.fetch(request);
}

/** A tiny browser: keeps cookies and sends the page's Origin, as a real one would. */
export class Browser {
  private cookies = new Map<string, string>();
  // Each test "person" gets their own IP, as Cloudflare would report it, so
  // the per-IP sign-in rate limits behave as in production.
  private ip = `203.0.113.${Math.floor(Math.random() * 250) + 1}`;

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("origin", BASE);
    headers.set("cf-connecting-ip", this.ip);
    if (this.cookies.size) headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const res = await workerFetch(new URL(path, BASE), { redirect: "manual", ...init, headers });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const eq = pair!.indexOf("=");
      const name = pair!.slice(0, eq).trim();
      const value = pair!.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  async post<T = Record<string, unknown>>(path: string, body: unknown): Promise<T> {
    const res = await this.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = (await res.json()) as T;
    if (!res.ok) throw new Error(`${path} failed (${res.status}): ${JSON.stringify(data)}`);
    return data;
  }
}

export interface TestUser {
  browser: Browser;
  userId: string;
  email: string;
  name: string;
}

/** Signs a new person up. A unique email each time, so tests never collide. */
export async function signUp(name: string, email = `${name.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}@example.test`): Promise<TestUser> {
  const browser = new Browser();
  const data = await browser.post<{ user: { id: string } }>("/api/auth/sign-up/email", { name, email, password: PASSWORD });
  return { browser, userId: data.user.id, email, name };
}

/** The user's companies, as the /select-company page lists them. */
export async function companiesOf(user: TestUser): Promise<Array<{ id: string; name: string }>> {
  const res = await user.browser.request("/api/auth/organization/list");
  return (await res.json()) as Array<{ id: string; name: string }>;
}

let registeredClientId: string | undefined;

/** Registers a test MCP client once (Dynamic Client Registration, a public client with PKCE). */
export async function registerClient(): Promise<string> {
  if (registeredClientId) return registeredClientId;
  const res = await workerFetch(`${BASE}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test MCP client",
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  const data = (await res.json()) as { client_id?: string };
  expect(res.status, JSON.stringify(data)).toBe(201);
  registeredClientId = data.client_id!;
  return registeredClientId;
}

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/** Step 16: what Claude and ChatGPT ask for after the 401 challenge (src/scopes.ts). */
export const ALL_SCOPES = "openid offline_access sales:read sales:write company:admin";

export interface FlowLog {
  /** Pages the flow passed through, e.g. ["/select-company", "/consent"]. */
  pages: string[];
}

/**
 * Runs the OAuth authorization-code flow with PKCE for a signed-in user and
 * returns the access token. `orgId` is the company picked on /select-company
 * (needed only when the user belongs to more than one).
 */
export async function getAccessToken(user: TestUser, options: { orgId?: string; log?: FlowLog; scope?: string } = {}): Promise<string> {
  return (await getTokens(user, options)).access_token;
}

export interface Tokens {
  access_token: string;
  refresh_token?: string;
}

/** Trades a refresh token for new tokens, as Claude and ChatGPT do every few minutes. */
export async function refreshTokens(refreshToken: string): Promise<Response> {
  return workerFetch(`${BASE}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: await registerClient(), resource: RESOURCE }),
  });
}

/** Like getAccessToken, but returns the refresh token too. */
export async function getTokens(user: TestUser, options: { orgId?: string; log?: FlowLog; scope?: string } = {}): Promise<Tokens> {
  const clientId = await registerClient();
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: options.scope ?? ALL_SCOPES,
    state: "test-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
  });

  const authorize = await user.browser.request(`/api/auth/oauth2/authorize?${query}`);
  let next = authorize.headers.get("location");
  expect(next, `authorize answered ${authorize.status}: ${await authorize.clone().text()}`).toBeTruthy();

  for (let hop = 0; hop < 6 && next; hop++) {
    const url = new URL(next, BASE);
    if (url.href.startsWith(REDIRECT_URI)) {
      expect(url.searchParams.get("state")).toBe("test-state");
      const code = url.searchParams.get("code");
      expect(code, `no code in ${url.href}`).toBeTruthy();
      const tokenRes = await workerFetch(`${BASE}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: code!,
          redirect_uri: REDIRECT_URI,
          client_id: clientId,
          code_verifier: verifier,
          resource: RESOURCE,
        }),
      });
      const tokens = (await tokenRes.json()) as Tokens;
      expect(tokenRes.status, JSON.stringify(tokens)).toBe(200);
      return tokens;
    }

    options.log?.pages.push(url.pathname);
    const oauthQuery = url.search.slice(1);
    if (url.pathname === "/select-company") {
      if (options.orgId) await user.browser.post("/api/auth/organization/set-active", { organizationId: options.orgId });
      next = (await user.browser.post<{ url: string }>("/api/auth/oauth2/continue", { postLogin: true, oauth_query: oauthQuery })).url;
    } else if (url.pathname === "/consent") {
      next = (await user.browser.post<{ url: string }>("/api/auth/oauth2/consent", { accept: true, oauth_query: oauthQuery })).url;
    } else {
      throw new Error(`Unexpected stop in the OAuth flow: ${url.href}`);
    }
  }
  throw new Error("The OAuth flow did not finish.");
}

export type ElicitAnswer = {
  action: "accept" | "decline" | "cancel";
  content?: Record<string, string | number | boolean | string[]>;
};

/**
 * A real MCP client, signed in with `token`, whose HTTP calls go straight into
 * our Worker. Without `answerForm` it speaks the 2025 protocol and can't show
 * forms; with it, 2026-07-28 with form-mode elicitation.
 */
export async function connect(token: string, answerForm?: () => ElicitAnswer, options: { modern?: boolean } = {}): Promise<Client> {
  // `modern` (step 10): speak 2026-07-28 without forms, to see its cache fields (ttlMs, cacheScope).
  const client = new Client(
    { name: "step-18-test", version: "1.0.0" },
    answerForm || options.modern
      ? { capabilities: answerForm ? { elicitation: { form: {} } } : {}, versionNegotiation: { mode: { pin: "2026-07-28" } } }
      : undefined,
  );
  if (answerForm) client.setRequestHandler("elicitation/create", async () => answerForm());
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    fetch: (input, init) => {
      const request = new Request(input, init);
      request.headers.set("authorization", `Bearer ${token}`);
      return workerFetch(request);
    },
  });
  await client.connect(transport);
  return client;
}

/**
 * Step 16: the two-call confirmation fallback, as a model does it after the
 * user agreed: call once (nothing happens, a confirmation_token comes back),
 * then call again with that token. Returns both results.
 */
export async function callConfirmed(client: Client, name: string, args: Record<string, unknown>) {
  const first = await client.callTool({ name, arguments: args });
  const token = (first.structuredContent as { confirmation_token?: string } | undefined)?.confirmation_token;
  if (!token) return { first, second: first };
  const second = await client.callTool({ name, arguments: { ...args, confirmation_token: token } });
  return { first, second };
}

export interface RawToolResult {
  resultType?: string;
  isError?: boolean;
  content?: Array<{ text?: string }>;
  structuredContent?: Record<string, unknown>;
  inputRequests?: Record<string, { method: string; params: { message: string; requestedSchema: { properties: Record<string, unknown> } } }>;
  requestState?: string;
}

/**
 * Step 16: one tools/call sent by hand as a 2026-07-28 client that CAN show
 * forms, the way a malicious or buggy client could send it: any
 * inputResponses and any requestState, forged or replayed. Returns the HTTP
 * status and the JSON-RPC result or error.
 */
export async function rawToolCall(
  token: string,
  name: string,
  args: Record<string, unknown>,
  extra: { inputResponses?: Record<string, unknown>; requestState?: string } = {},
): Promise<{ status: number; result?: RawToolResult; error?: { code: number; message: string } }> {
  const res = await workerFetch(RESOURCE, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        ...extra,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "step-18-raw-test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
        },
      },
    }),
  });
  const raw = await res.text();
  const json = raw.trimStart().startsWith("{") ? raw : (raw.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "");
  if (!json) return { status: res.status };
  const parsed = JSON.parse(json) as { result?: RawToolResult; error?: { code: number; message: string } };
  return { status: res.status, ...parsed };
}

/** Signs a user up, gets a token for their (only) company and connects. */
export async function signedInClient(name: string) {
  const user = await signUp(name);
  const token = await getAccessToken(user);
  const [company] = await companiesOf(user);
  return { user, token, orgId: company!.id, client: await connect(token) };
}
