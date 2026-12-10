/**
 * bge-m3 for the Node scripts (npm run embed, npm run eval:retrieval), through
 * the Workers AI REST API. The Worker itself uses its AI binding instead.
 *
 * WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN come from the git-ignored
 * .env, read here directly, so a run against the live databases (which loads
 * .env.production) still finds them. The token is deliberately NOT named
 * CLOUDFLARE_API_TOKEN: Wrangler would pick that name up for deploys too.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Embedder, type RunModel, workersAiEmbedder } from "../src/embed.ts";

/** Reads KEY=value lines from the git-ignored .env. */
function dotEnv(): Record<string, string> {
  const file = join(import.meta.dirname, "..", ".env");
  if (!existsSync(file)) return {};
  return Object.fromEntries(
    readFileSync(file, "utf8")
      .split(/\r?\n/)
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]),
  );
}

/** bge-m3 over REST, with every vector checked like the Worker's. Throws a clear message if .env isn't set up. */
export function restEmbedder(): Embedder {
  const vars = dotEnv();
  const account = vars.WORKERS_AI_ACCOUNT_ID;
  const token = vars.WORKERS_AI_API_TOKEN;
  if (!account || !/^[0-9a-f]{32}$/.test(account)) throw new Error("Set WORKERS_AI_ACCOUNT_ID in .env (your Cloudflare account id; see .env.example).");
  if (!token || token.startsWith("replace-me")) throw new Error("Set WORKERS_AI_API_TOKEN in .env: a Cloudflare API token with Workers AI permission (see .env.example).");
  const run: RunModel = async (model, input) => {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${model}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const body = (await res.json().catch(() => ({}))) as { success?: boolean; result?: unknown; errors?: unknown };
    if (!res.ok || body.success === false) {
      throw new Error(`Workers AI refused the request (HTTP ${res.status}): ${JSON.stringify(body.errors ?? body).slice(0, 300)}`);
    }
    return body.result;
  };
  return workersAiEmbedder(run);
}
