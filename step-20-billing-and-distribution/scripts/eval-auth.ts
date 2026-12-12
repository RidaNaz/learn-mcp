/**
 * Step 17: the eval script's sign-in, shared by eval-login.ts and evals.ts.
 * Tokens live only in .env (git-ignored) and are never printed.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

/** The deployed server the evals run against (this step's own Worker unless EVAL_SERVER_URL says otherwise). */
export function serverUrl(): string {
  return (process.env.EVAL_SERVER_URL ?? "https://learn-mcp-step-20.ridanaaz.workers.dev").replace(/\/+$/, "");
}

/** Writes (or replaces) KEY=value lines in .env, leaving every other line as it was. */
export function saveEnv(values: Record<string, string>): void {
  const lines = existsSync(".env") ? readFileSync(".env", "utf8").split(/\r?\n/) : [];
  for (const [key, value] of Object.entries(values)) {
    const at = lines.findIndex((l) => l.startsWith(`${key}=`));
    if (at >= 0) lines[at] = `${key}=${value}`;
    else lines.splice(lines.length && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length, 0, `${key}=${value}`);
  }
  writeFileSync(".env", lines.join("\n").replace(/\n*$/, "\n"));
}

/**
 * A fresh access token (they last 10 minutes) from the saved refresh token.
 * The server rotates refresh tokens, so the new one is saved straight away.
 */
export async function accessToken(): Promise<string> {
  const clientId = process.env.EVAL_CLIENT_ID;
  const refresh = process.env.EVAL_REFRESH_TOKEN;
  if (!clientId || !refresh) throw new Error("No eval sign-in yet: run `npm run evals:login` first.");
  const base = serverUrl();
  const res = await fetch(`${base}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId, resource: `${base}/mcp` }),
  });
  const tokens = (await res.json()) as { access_token?: string; refresh_token?: string };
  if (!res.ok || !tokens.access_token) throw new Error(`Refreshing the eval token failed (${res.status}): run \`npm run evals:login\` again.`);
  if (tokens.refresh_token) {
    saveEnv({ EVAL_REFRESH_TOKEN: tokens.refresh_token });
    process.env.EVAL_REFRESH_TOKEN = tokens.refresh_token;
  }
  return tokens.access_token;
}
