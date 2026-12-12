/**
 * Step 17: signs the eval script in to the deployed server, ONCE, the way
 * Claude or ChatGPT does: it registers itself as an OAuth client (Dynamic
 * Client Registration, a public client with PKCE), opens the server's sign-in
 * page in your browser, and catches the answer on http://127.0.0.1:8976.
 *
 *   npm run evals:login
 *
 * It asks only for `sales:read`, so whatever the model does during an eval,
 * the server refuses every write tool (403 insufficient_scope), on top of the
 * allowlist in scripts/evals.ts. You pick the company on the server's page.
 *
 * The client id and refresh token go into .env (git-ignored) as
 * EVAL_CLIENT_ID and EVAL_REFRESH_TOKEN; neither is printed.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { saveEnv, serverUrl } from "./eval-auth.ts";

const PORT = 8976;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;
const SCOPE = "openid offline_access sales:read";
const base = serverUrl();
const resource = `${base}/mcp`;

const b64url = (b: Buffer) => b.toString("base64url");

const register = await fetch(`${base}/api/auth/oauth2/register`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    client_name: "Stockroom eval script",
    redirect_uris: [REDIRECT_URI],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  }),
});
if (register.status !== 201) throw new Error(`Client registration failed: ${register.status} ${await register.text()}`);
const { client_id: clientId } = (await register.json()) as { client_id: string };

const verifier = b64url(randomBytes(32));
const challenge = b64url(createHash("sha256").update(verifier).digest());
const state = b64url(randomBytes(16));
const authorize = `${base}/api/auth/oauth2/authorize?${new URLSearchParams({
  response_type: "code",
  client_id: clientId,
  redirect_uri: REDIRECT_URI,
  scope: SCOPE,
  state,
  code_challenge: challenge,
  code_challenge_method: "S256",
  resource,
})}`;

const code = await new Promise<string>((resolve, reject) => {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", REDIRECT_URI);
    if (url.pathname !== "/callback") return void res.writeHead(404).end();
    const got = url.searchParams.get("code");
    const ok = got && url.searchParams.get("state") === state;
    res.writeHead(ok ? 200 : 400, { "content-type": "text/plain" }).end(ok ? "Signed in. You can close this tab." : "Sign-in failed. Check the terminal.");
    server.close();
    ok ? resolve(got) : reject(new Error(`Sign-in failed: ${url.searchParams.get("error") ?? "state mismatch"}`));
  });
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`Sign in on the page that opens (pick the company the evals should use).\nIf no page opens, visit:\n${authorize}\n`);
    // Windows `start` needs an empty title argument before the URL.
    if (process.platform === "win32") execFile("cmd", ["/c", "start", "", authorize]);
    else execFile(process.platform === "darwin" ? "open" : "xdg-open", [authorize]);
  });
});

const token = await fetch(`${base}/api/auth/oauth2/token`, {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, client_id: clientId, code_verifier: verifier, resource }),
});
const tokens = (await token.json()) as { refresh_token?: string; scope?: string };
if (!token.ok || !tokens.refresh_token) throw new Error(`Token exchange failed (${token.status}); no refresh token came back.`);
saveEnv({ EVAL_CLIENT_ID: clientId, EVAL_REFRESH_TOKEN: tokens.refresh_token });
console.log(`Saved EVAL_CLIENT_ID and EVAL_REFRESH_TOKEN in .env (scope: ${tokens.scope ?? SCOPE}). Now run: npm run evals`);
