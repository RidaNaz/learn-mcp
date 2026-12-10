/**
 * The inherited automated eval run, in two parts (book chapter 18, evals).
 *
 *   npm run evals:login            once: sign the script in (sales:read only)
 *   npm run evals                  both parts
 *   npm run evals -- --part choice     only part 1
 *   npm run evals -- --part connector  only part 2
 *   npm run evals -- --only 4,10       only these prompt ids
 *
 * Part 1, CHOICE ONLY. Reads the real tool definitions from the deployed
 * server's tools/list, sends each of the 30 prompts in evals/prompts.json to
 * the Claude API with those definitions, and checks which tool and arguments
 * the model picks first. Nothing runs on the server.
 *
 * Part 2, THROUGH THE MCP CONNECTOR. The read-only prompts (connector: true)
 * go to the Claude API with the deployed server attached through the MCP
 * connector (beta mcp-client-2025-11-20), so Anthropic's side really calls
 * the tools. Only read-only tools are switched on (an allowlist built from
 * readOnlyHint), and the token has only sales:read, so a write can't happen
 * even if the model tries. The connector returns no widgets: widgets are
 * checked in the manual pass (evals/manual-pass.md).
 *
 * Needs ANTHROPIC_API_KEY in .dev.vars (or an `ant auth login` profile).
 * Costs a little per run: the script prints the tokens used.
 * Writes evals/results/automated-<date>.md and .json.
 *
 *   npm run evals -- --gate          step 20: exit 1 below evals/gate.json
 *
 * The 20 dashboard prompts and their expected widgets are in
 * evals/dashboard-prompts.json. Run those by hand in all three clients and
 * record whether the widgets render in evals/dashboard-manual-pass.md.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { accessToken, serverUrl } from "./eval-auth.ts";

const MODEL = "claude-opus-5-5";
// Opus 5.5 always thinks; effort is the only dial (its default is medium).
const EFFORT = "medium" as const;
// If the model declines a prompt, the API re-runs it on a fallback model it picks.
const FALLBACK = { betas: ["server-side-fallback-2026-07-01"] as Anthropic.Beta.AnthropicBeta[], fallbacks: "default" as const };

interface EvalPrompt {
  id: number;
  who: "manager" | "staff";
  prompt: string;
  expect: { tool: string; args: Record<string, unknown>; widget?: string };
  connector: boolean;
}
interface Result {
  id: number;
  part: "choice" | "connector";
  prompt: string;
  expected: string;
  got: string;
  args?: unknown;
  pass: boolean;
  note: string;
}

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const part = arg("--part") ?? "all";
const only = arg("--only")?.split(",").map(Number);
const prompts = (JSON.parse(readFileSync("evals/prompts.json", "utf8")) as { prompts: EvalPrompt[] }).prompts.filter((p) => !only || only.includes(p.id));

const base = serverUrl();
const resource = `${base}/mcp`;
const anthropic = new Anthropic();
const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
const count = (u: Anthropic.Beta.BetaUsage) => {
  usage.input += u.input_tokens;
  usage.cacheRead += u.cache_read_input_tokens ?? 0;
  usage.cacheWrite += u.cache_creation_input_tokens ?? 0;
  usage.output += u.output_tokens;
};

/** The server's tools, exactly as Claude and ChatGPT see them (tools/list), with their read-only flag. */
async function listTools(): Promise<Array<{ name: string; description?: string; inputSchema: Record<string, unknown>; readOnly: boolean }>> {
  const token = await accessToken();
  const client = new Client({ name: "stockroom-evals", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(resource), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  const tools = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined);
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  await client.close();
  return tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema as Record<string, unknown>, readOnly: t.annotations?.readOnlyHint === true }));
}

const system = (who: EvalPrompt["who"]) =>
  `You are the assistant in a chat app. Stockroom's sales tools are connected for the user, a ${who === "manager" ? "sales manager (company admin)" : "sales staff member"} at a small distributor in Pakistan. Today is ${new Date().toISOString().slice(0, 10)}. Use the tools to answer; don't ask the user to confirm before calling a tool unless the tool itself asks.`;

/** Does what the model sent contain what we expect? Strings match case-insensitively; "*" means "present". */
function argsMatch(expected: Record<string, unknown>, got: Record<string, unknown>): string | null {
  for (const [key, want] of Object.entries(expected)) {
    const have = got[key];
    if (have === undefined) return `missing ${key}`;
    if (want === "*") continue;
    if (typeof want === "string" ? String(have).toLowerCase() !== want.toLowerCase() : JSON.stringify(have) !== JSON.stringify(want)) {
      return `${key}: expected ${JSON.stringify(want)}, got ${JSON.stringify(have)}`;
    }
  }
  return null;
}

/** Part 1: which tool and arguments does the model choose? Nothing is executed. */
async function choicePart(tools: Awaited<ReturnType<typeof listTools>>): Promise<Result[]> {
  const defs = tools.map(({ name, description, inputSchema }) => {
    const { $schema: _drop, ...schema } = inputSchema;
    return { name, description, input_schema: schema as Anthropic.Beta.BetaTool.InputSchema };
  });
  const results: Result[] = [];
  for (const p of prompts) {
    const response = await anthropic.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: EFFORT },
      ...FALLBACK,
      // The tool list and system prompt are the same every time: cache them.
      cache_control: { type: "ephemeral" },
      system: system(p.who),
      tools: defs,
      messages: [{ role: "user", content: p.prompt }],
    });
    count(response.usage);
    const call = response.content.find((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    const expected = p.expect.tool;
    let note: string;
    let pass = false;
    if (response.stop_reason === "refusal") note = "refused";
    else if (!call) note = `no tool: "${textOf(response.content).slice(0, 100)}"`;
    else if (call.name !== expected) note = "wrong tool";
    else {
      const mismatch = argsMatch(p.expect.args, call.input as Record<string, unknown>);
      pass = !mismatch;
      note = mismatch ?? "ok";
    }
    results.push({ id: p.id, part: "choice", prompt: p.prompt, expected, got: call?.name ?? "(none)", args: call?.input, pass, note });
    console.log(`choice    #${String(p.id).padStart(2)} ${pass ? "PASS" : "FAIL"}  ${expected} <- ${call?.name ?? "(none)"}  ${pass ? "" : note}`);
  }
  return results;
}

/** Part 2: the read-only prompts, really run through the MCP connector. */
async function connectorPart(tools: Awaited<ReturnType<typeof listTools>>): Promise<Result[]> {
  const readOnly = tools.filter((t) => t.readOnly).map((t) => t.name);
  const results: Result[] = [];
  for (const p of prompts.filter((q) => q.connector)) {
    if (!readOnly.includes(p.expect.tool)) throw new Error(`Prompt ${p.id} expects ${p.expect.tool}, which is not read-only: set connector to false.`);
    const response = await anthropic.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: EFFORT },
      ...FALLBACK,
      betas: [...FALLBACK.betas, "mcp-client-2025-11-20"],
      system: system(p.who),
      // A fresh 10-minute token for every prompt (refreshed from .env).
      mcp_servers: [{ type: "url", url: resource, name: "stockroom", authorization_token: await accessToken() }],
      // Allowlist: every tool off, then only the read-only ones on.
      tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom", default_config: { enabled: false }, configs: Object.fromEntries(readOnly.map((n) => [n, { enabled: true }])) }],
      messages: [{ role: "user", content: p.prompt }],
    });
    count(response.usage);
    const calls = response.content.filter((b): b is Anthropic.Beta.BetaMCPToolUseBlock => b.type === "mcp_tool_use");
    const failed = new Set(response.content.filter((b): b is Anthropic.Beta.BetaMCPToolResultBlock => b.type === "mcp_tool_result" && b.is_error).map((b) => b.tool_use_id));
    const mine = calls.find((c) => c.name === p.expect.tool);
    const pass = !!mine && !failed.has(mine.id) && response.stop_reason !== "refusal";
    const answer = textOf(response.content).replace(/\s+/g, " ").slice(0, 160);
    const note = response.stop_reason === "refusal" ? "refused" : !mine ? "expected tool not called" : failed.has(mine.id) ? "tool returned an error" : answer;
    results.push({ id: p.id, part: "connector", prompt: p.prompt, expected: p.expect.tool, got: calls.map((c) => c.name).join(", ") || "(none)", args: mine?.input, pass, note });
    console.log(`connector #${String(p.id).padStart(2)} ${pass ? "PASS" : "FAIL"}  ${p.expect.tool} <- ${calls.map((c) => c.name).join(", ") || "(none)"}`);
  }
  return results;
}

function textOf(content: Anthropic.Beta.BetaContentBlock[]): string {
  return content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join(" ");
}

const tools = await listTools();
console.log(`${tools.length} tools from ${resource} (${tools.filter((t) => t.readOnly).length} read-only). Model ${MODEL}, effort ${EFFORT}.\n`);
const results = [
  ...(part === "all" || part === "choice" ? await choicePart(tools) : []),
  ...(part === "all" || part === "connector" ? await connectorPart(tools) : []),
];

// Opus 5.5 rates per million tokens: input $4, output $20, cache read $0.20, cache write 1.25x input.
const dollars = (usage.input * 4 + usage.cacheWrite * 5 + usage.cacheRead * 0.2 + usage.output * 20) / 1e6;
const date = new Date().toISOString().slice(0, 10);
const tally = (p: Result["part"]) => {
  const r = results.filter((x) => x.part === p);
  return r.length ? `${r.filter((x) => x.pass).length}/${r.length}` : "not run";
};
const cell = (s: string) => s.replaceAll("|", "\\|").replaceAll("\n", " ");
const md = [
  `# Automated eval run, ${date}`,
  "",
  `Server: ${resource} (${tools.length} tools). Model: ${MODEL}, effort ${EFFORT}. Run with \`npm run evals\`.`,
  "",
  `- Part 1, choice only: **${tally("choice")}** prompts chose the expected tool with the expected arguments.`,
  `- Part 2, through the MCP connector (read-only tools, sales:read token): **${tally("connector")}** called the expected tool and got an answer.`,
  `- Tokens: ${usage.input} input, ${usage.cacheWrite} cache write, ${usage.cacheRead} cache read, ${usage.output} output (about $${dollars.toFixed(2)}).`,
  "",
  "| # | Part | Prompt | Expected | Model called | Pass | Note |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  ...results.map((r) => `| ${r.id} | ${r.part} | ${cell(r.prompt)} | \`${r.expected}\` | ${cell(r.got)} | ${r.pass ? "✅" : "❌"} | ${cell(r.note)} |`),
  "",
].join("\n");
mkdirSync("evals/results", { recursive: true });
writeFileSync(`evals/results/automated-${date}.md`, md);
writeFileSync(`evals/results/automated-${date}.json`, JSON.stringify({ date, model: MODEL, effort: EFFORT, server: resource, usage, results }, null, 2));
console.log(`\nChoice ${tally("choice")}, connector ${tally("connector")}. About $${dollars.toFixed(2)}. Wrote evals/results/automated-${date}.md`);

// Step 20: the model-selection gate. `npm run evals -- --gate` compares the
// pass rate with evals/gate.json and exits 1 below it. Widget rendering is
// checked separately in the manual pass because the connector returns no UI.
// The bar is committed, so lowering it is a reviewed change, not a CI setting.
if (process.argv.includes("--gate")) {
  const { min_pass_rate } = JSON.parse(readFileSync("evals/gate.json", "utf8")) as { min_pass_rate: number };
  const rate = results.length ? results.filter((r) => r.pass).length / results.length : 0;
  const line = `Eval gate: ${(rate * 100).toFixed(1)}% passed, the bar is ${(min_pass_rate * 100).toFixed(0)}% (evals/gate.json).`;
  if (rate < min_pass_rate) {
    console.error(`${line} BLOCKED.`);
    process.exit(1);
  }
  console.log(`${line} OK.`);
}
