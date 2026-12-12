/**
 * Step 12: background order imports with Cloudflare Queues.
 *
 *  - the CSV checks bulk_import_orders makes before queuing anything;
 *  - the whole path through MCP: start an import, the local queue delivers the
 *    messages to this Worker's queue() handler, get_import_status reports it;
 *  - the consumer, called directly with real messages: idempotent on a
 *    repeat (and a simultaneous) delivery, the tenant envelope re-checked, a
 *    removal or demotion mid-import refusing the remaining batches, another
 *    company's import never written, retries for a database that is down;
 *  - the dead-letter consumer finishing an import whose messages gave up.
 */
import { env } from "cloudflare:workers";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, describe, expect, it } from "vitest";
import { IMPORT_COLUMNS, MAX_IMPORT_ROWS, ROWS_PER_MESSAGE, ImportRejected, importMessages, parseCsv, prepareImport, type ImportMessage } from "../src/imports";
import { DEAD_LETTER_REASON, consumeImports, handleDeadLetter, handleImportMessage, retryDelay } from "../src/import-queue";
import { databaseFor } from "../src/router";
import { salesDb } from "../src/db";
import { connect, getAccessToken, signUp, signedInClient, type TestUser } from "./helpers";
import { dropCompany, owner, seedCompany } from "./neon";

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";
type Status = { imports: Array<{ import_id: string; state: string; reason: string | null; total_rows: number; imported: number; failed: number; pending: number; failures: Array<{ row: number; reason: string }>; failure_reasons: Array<{ reason: string; rows: number }> }> };

const CUSTOMER = "Al-Noor General Store";
const PRODUCT = "Black tea 950g";
const HEADER = IMPORT_COLUMNS.join(",");

/** What index.ts hands the consumers: D1 and the tenant router. */
const deps = { db: env.DB, databaseFor: (company: Parameters<typeof databaseFor>[1]) => databaseFor(env, company) };

const companies: string[] = [];
async function admin(name: string): Promise<{ client: Client; user: TestUser; orgId: string }> {
  const s = await signedInClient(name);
  companies.push(s.orgId);
  await seedCompany(s.orgId);
  return { client: s.client, user: s.user, orgId: s.orgId };
}
afterAll(() => Promise.all(companies.map((id) => dropCompany(id))));

/** An import recorded in Neon as bulk_import_orders would, plus its messages (not sent). */
async function recordedImport(orgId: string, userId: string, rows: string[][], planAtStart: ImportMessage["planAtStart"] = "free"): Promise<{ importId: string; messages: ImportMessage[] }> {
  const importId = crypto.randomUUID();
  await owner().query(`INSERT INTO public.imports (org_id, import_id, started_by, total_rows) VALUES ($1, $2, $3, $4)`, [orgId, importId, userId, rows.length]);
  return { importId, messages: importMessages({ orgId, userId, requestId: "test" }, importId, rows, planAtStart) };
}
const goodRows = (n: number, day = "2026-11-02") => Array.from({ length: n }, () => [day, CUSTOMER, PRODUCT, "2"]);
const ordersOf = async (orgId: string, importId: string) =>
  (await owner().query(`SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1 AND import_id = $2::uuid`, [orgId, importId]))[0]!.n as number;
const rowsOf = async (orgId: string, importId: string) =>
  (await owner().query(`SELECT outcome, count(*)::int AS n FROM public.import_rows WHERE org_id = $1 AND import_id = $2::uuid GROUP BY outcome ORDER BY outcome`, [orgId, importId])) as Array<{ outcome: string; n: number }>;

describe("the CSV, checked before anything is queued", () => {
  it("takes the columns in any order, quoted fields with commas and quotes, CRLF and blank lines", () => {
    const csv = `quantity,product,customer,ordered_at\r\n3,"Tea, green ""premium""",${CUSTOMER},2026-11-01\r\n\r\n1,${PRODUCT},"${CUSTOMER}",2026-11-02\n`;
    expect(prepareImport(csv).rows).toEqual([
      ["2026-11-01", CUSTOMER, 'Tea, green "premium"', "3"],
      ["2026-11-02", CUSTOMER, PRODUCT, "1"],
    ]);
    expect(parseCsv('a,"b\nc"\n')).toEqual([["a", "b\nc"]]);
  });

  it("refuses a wrong header, an empty file, too many rows and an unclosed quote, each with a reason", () => {
    expect(() => prepareImport("date,customer,product,quantity\n2026-11-01,a,b,1")).toThrow(/Missing: ordered_at\. Not allowed: date/);
    expect(() => prepareImport(`${HEADER},${"customer"}\n1,2,3,4,5`)).toThrow(/Repeated: customer/);
    expect(() => prepareImport("")).toThrow(ImportRejected);
    expect(() => prepareImport(`${HEADER}\n`)).toThrow(/no order rows/);
    expect(() => prepareImport(`${HEADER}\n` + "2026-11-01,a,b,1\n".repeat(MAX_IMPORT_ROWS + 1))).toThrow(/at most 2,000/);
    expect(() => prepareImport(`${HEADER}\n2026-11-01,"a,b,1`)).toThrow(/never closes/);
  });

  it("splits the rows into messages of 50, each with the tenant envelope and its first row number", () => {
    const envelope = { orgId: "org-1", userId: "user-1", requestId: "req-1" };
    const messages = importMessages(envelope, crypto.randomUUID(), goodRows(121));
    expect(messages.map((m) => [m.firstRow, m.rows.length])).toEqual([[1, 50], [51, 50], [101, 21]]);
    expect(messages.every((m) => m.envelope === envelope && m.kind === "order-import")).toBe(true);
    expect(ROWS_PER_MESSAGE).toBe(50);
  });
});

describe("through MCP: start an import, the queue writes it in the background, check its status", () => {
  it("imports the good rows, reports each bad row with its reason, and finishes", { timeout: 90_000 }, async () => {
    const { client, orgId } = await admin("Imran");
    const csv = [
      HEADER,
      `2026-11-01,${CUSTOMER},${PRODUCT},3`,
      `2026-11-02,orders@shaheen.example,${PRODUCT},1`, // by email
      `2026-13-40,${CUSTOMER},${PRODUCT},1`, // not a date (this one once made the whole batch retry)
      `2026-11-03,Nobody Traders,${PRODUCT},1`, // no such customer
      `2026-11-03,${CUSTOMER},Moon cheese,1`, // no such product
      `2026-11-03,${CUSTOMER},${PRODUCT},0`, // bad quantity
      `2026-11-03,${CUSTOMER},${PRODUCT}`, // a field missing
    ].join("\n");
    const started = await client.callTool({ name: "bulk_import_orders", arguments: { csv } });
    expect(started.isError, text(started)).toBeFalsy();
    const { import_id, total_rows, state } = started.structuredContent as { import_id: string; total_rows: number; state: string };
    expect([total_rows, state]).toEqual([7, "running"]);

    // The local queue delivers the messages to this Worker's queue() handler.
    let status: Status["imports"][number] | undefined;
    for (let i = 0; i < 60; i++) {
      const r = await client.callTool({ name: "get_import_status", arguments: { import_id } });
      status = (r.structuredContent as Status).imports[0];
      if (status?.state === "finished") break;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    expect(status).toMatchObject({ state: "finished", total_rows: 7, imported: 2, failed: 5, pending: 0 });
    expect(status!.failures.map((f) => f.row)).toEqual([3, 4, 5, 6, 7]);
    expect(status!.failures[0]!.reason).toMatch(/not a real date/);
    expect(status!.failures[1]!.reason).toMatch(/No customer/);
    expect(status!.failures[2]!.reason).toMatch(/No product/);
    expect(status!.failures[3]!.reason).toMatch(/quantity/);
    expect(status!.failures[4]!.reason).toMatch(/Wrong number of fields/);

    // The two orders are real: priced from the list price, one line each.
    const orders = await owner().query(
      `SELECT o.order_ref, i.quantity, i.unit_price::float8 AS price FROM public.orders o JOIN public.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
        WHERE o.org_id = $1 AND o.import_id = $2::uuid ORDER BY o.import_row`, [orgId, import_id]);
    expect(orders.map((o) => o.quantity)).toEqual([3, 1]);
    expect(new Set(orders.map((o) => o.order_ref)).size).toBe(2);
    const imported = await client.callTool({ name: "get_order", arguments: { order_ref: orders[0]!.order_ref } });
    expect(text(imported)).toContain(CUSTOMER);

    // Without an ID it lists the user's latest imports.
    const latest = await client.callTool({ name: "get_import_status", arguments: {} });
    expect((latest.structuredContent as Status).imports[0]!.import_id).toBe(import_id);
  });

  it("refuses a bad file at once, with the reason, and queues nothing", async () => {
    const { client, orgId } = await admin("Iqra");
    const r = await client.callTool({ name: "bulk_import_orders", arguments: { csv: "date,who\n2026-11-01,x" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/header must have exactly these columns/);
    const [{ n }] = (await owner().query(`SELECT count(*)::int AS n FROM public.imports WHERE org_id = $1`, [orgId])) as Array<{ n: number }>;
    expect(n).toBe(0);
  });

  it("only company admins may import; a member gets a clear refusal and nothing is recorded", async () => {
    const { orgId } = await admin("Ibrahim");
    const member = await signUp("Isha");
    await env.DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)`).bind(crypto.randomUUID(), orgId, member.userId, Date.now()).run();
    const asMember = await connect(await getAccessToken(member, { orgId }));
    const r = await asMember.callTool({ name: "bulk_import_orders", arguments: { csv: `${HEADER}\n2026-11-01,${CUSTOMER},${PRODUCT},1` } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/only company admins can import orders/);
    const [{ n }] = (await owner().query(`SELECT count(*)::int AS n FROM public.imports WHERE org_id = $1`, [orgId])) as Array<{ n: number }>;
    expect(n).toBe(0);
  });

  it("get_import_status shows only the caller's own imports: another user's ID looks like no import", async () => {
    const a = await admin("Javed");
    const b = await admin("Jamila");
    const { importId } = await recordedImport(a.orgId, a.user.userId, goodRows(1));
    const r = await b.client.callTool({ name: "get_import_status", arguments: { import_id: importId } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/No import .* that you started in this company/);
    expect(JSON.stringify(r)).not.toContain(a.orgId);
  });
});

describe("the consumer: at-least-once delivery, written once", () => {
  it("delivering the same message twice, one after the other, writes each order once", async () => {
    const { user, orgId } = await admin("Kamran");
    const { importId, messages } = await recordedImport(orgId, user.userId, goodRows(3));
    expect(await handleImportMessage(deps, messages[0])).toEqual({ kind: "written", imported: 3, failed: 0, skipped: 0 });
    expect(await handleImportMessage(deps, messages[0])).toEqual({ kind: "written", imported: 0, failed: 0, skipped: 3 });
    expect(await ordersOf(orgId, importId)).toBe(3);
    expect(await rowsOf(orgId, importId)).toEqual([{ outcome: "imported", n: 3 }]);
  });

  it("two copies of one message at the SAME moment still write each order once (the company lock, then the row check)", async () => {
    const { user, orgId } = await admin("Kinza");
    const { importId, messages } = await recordedImport(orgId, user.userId, goodRows(10));
    const outcomes = await Promise.all([handleImportMessage(deps, messages[0]), handleImportMessage(deps, messages[0])]);
    expect(outcomes.map((o) => (o.kind === "written" ? o.imported : -1)).sort()).toEqual([0, 10]);
    expect(await ordersOf(orgId, importId)).toBe(10);
  });

  it("the unique index is the backstop: the database refuses a second order for one import row", async () => {
    const { user, orgId } = await admin("Khalid");
    const { importId, messages } = await recordedImport(orgId, user.userId, goodRows(1));
    await handleImportMessage(deps, messages[0]);
    const [order] = await owner().query(`SELECT customer_id::text AS c FROM public.orders WHERE org_id = $1 AND import_id = $2::uuid`, [orgId, importId]);
    await expect(
      owner().query(`INSERT INTO public.orders (org_id, order_ref, customer_id, ordered_at, import_id, import_row) VALUES ($1, 'SO-99999', $2, '2026-11-01', $3, 1)`, [orgId, order!.c, importId]),
    ).rejects.toThrow(/orders_import_row_unique/);
  });
});

describe("the consumer: the tenant envelope and authority at run time", () => {
  it("a user REMOVED mid-import: the first batch is written, the remaining batches are refused and written nowhere", async () => {
    const { user, orgId } = await admin("Laila");
    const { importId, messages } = await recordedImport(orgId, user.userId, goodRows(120));
    expect(messages).toHaveLength(3);
    expect(await handleImportMessage(deps, messages[0])).toMatchObject({ kind: "written", imported: 50 });

    await env.DB.prepare(`DELETE FROM member WHERE userId = ? AND organizationId = ?`).bind(user.userId, orgId).run();
    expect(await handleImportMessage(deps, messages[1])).toEqual({ kind: "refused", reason: "not_member" });
    expect(await handleImportMessage(deps, messages[2])).toEqual({ kind: "refused", reason: "not_member" });

    expect(await ordersOf(orgId, importId)).toBe(50);
    const [record] = await owner().query(`SELECT status, status_reason FROM public.imports WHERE org_id = $1 AND import_id = $2`, [orgId, importId]);
    expect(record!.status).toBe("refused");
    expect(record!.status_reason).toMatch(/can no longer act for the company/);
  });

  it("a user DEMOTED to member mid-import: the remaining batches are refused (only admins may import)", async () => {
    const { user, orgId, client } = await admin("Lubna");
    const { importId, messages } = await recordedImport(orgId, user.userId, goodRows(60));
    await handleImportMessage(deps, messages[0]);
    await env.DB.prepare(`UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?`).bind(user.userId, orgId).run();
    expect(await handleImportMessage(deps, messages[1])).toEqual({ kind: "refused", reason: "not_admin" });
    expect(await ordersOf(orgId, importId)).toBe(50);

    // The user can still see what happened (any member may read their own imports).
    const s = (await client.callTool({ name: "get_import_status", arguments: { import_id: importId } })).structuredContent as Status;
    expect(s.imports[0]).toMatchObject({ state: "refused", imported: 50, pending: 10 });
    expect(s.imports[0]!.reason).toMatch(/no longer a company admin/);
  });

  it("a paid-plan cancellation while queued stops the next import batch", async () => {
    const { user, orgId } = await admin("Mariam");
    await owner().query(
      `INSERT INTO public.billing_accounts (org_id, plan_key) VALUES ($1, 'pro')
       ON CONFLICT (org_id) DO UPDATE SET plan_key = 'pro'`,
      [orgId],
    );
    const { importId, messages } = await recordedImport(orgId, user.userId, goodRows(60), "pro");
    expect(await handleImportMessage(deps, messages[0])).toMatchObject({ kind: "written", imported: 50 });

    await owner().query(`UPDATE public.billing_accounts SET plan_key = 'free' WHERE org_id = $1`, [orgId]);
    expect(await handleImportMessage(deps, messages[1])).toEqual({ kind: "refused", reason: "plan_downgraded" });
    expect(await ordersOf(orgId, importId)).toBe(50);
    const [record] = await owner().query(`SELECT status, status_reason FROM public.imports WHERE org_id = $1 AND import_id = $2`, [orgId, importId]);
    expect(record!.status).toBe("refused");
    expect(record!.status_reason).toMatch(/changed from the pro plan to free/);
  });

  it("a message whose envelope names company B can't write A's import, and A's customers are not B's", async () => {
    const a = await admin("Maria");
    const b = await admin("Mohsin");
    const { importId, messages } = await recordedImport(a.orgId, a.user.userId, goodRows(2));
    // B's user, B's company, A's import ID: the import isn't in B's company.
    const forged: ImportMessage = { ...messages[0]!, envelope: { orgId: b.orgId, userId: b.user.userId, requestId: "forged" } };
    expect(await handleImportMessage(deps, forged)).toEqual({ kind: "dropped", reason: "no such import in this company" });
    // A's company but B's user: B isn't a member of A.
    const wrongUser: ImportMessage = { ...messages[0]!, envelope: { orgId: a.orgId, userId: b.user.userId, requestId: "forged" } };
    expect(await handleImportMessage(deps, wrongUser)).toEqual({ kind: "refused", reason: "not_member" });
    expect(await ordersOf(a.orgId, importId)).toBe(0);
    expect(await ordersOf(b.orgId, importId)).toBe(0);

    // A row naming B's only customer fails in A: lookups run in the envelope's company only.
    await owner().query(`UPDATE public.customers SET name = 'Only-in-B Traders' WHERE org_id = $1 AND email = 'orders@shaheen.example'`, [b.orgId]);
    const other = await recordedImport(a.orgId, a.user.userId, [["2026-11-01", "Only-in-B Traders", PRODUCT, "1"]]);
    expect(await handleImportMessage(deps, other.messages[0])).toMatchObject({ kind: "written", imported: 0, failed: 1 });
  });

  it("a malformed message is dropped, not retried forever", async () => {
    expect(await handleImportMessage(deps, { kind: "order-import", rows: "nope" })).toEqual({ kind: "dropped", reason: "malformed message" });
  });
});

describe("retries and the dead-letter queue", () => {
  it("a database that is down means retry, with a growing delay; a malformed message is acked", async () => {
    const { user, orgId } = await admin("Nadia");
    const { messages } = await recordedImport(orgId, user.userId, goodRows(1));
    // The same Worker env, but its shared database unreachable.
    const down = { db: env.DB, databaseFor: () => salesDb("postgres://nobody:nothing@127.0.0.1:1/none") };
    const calls: string[] = [];
    const msg = (body: unknown, attempts: number) => ({
      id: crypto.randomUUID(), timestamp: new Date(), body, attempts,
      ack: () => calls.push("ack"),
      retry: (o?: { delaySeconds?: number }) => calls.push(`retry ${o?.delaySeconds}`),
    });
    await consumeImports({ queue: "learn-mcp-step-20-order-imports", messages: [msg(messages[0], 1), msg(messages[0], 3), msg({ bad: true }, 1)] } as unknown as MessageBatch<unknown>, down);
    expect(calls).toEqual(["retry 10", "retry 90", "ack"]);
    expect([1, 2, 3].map(retryDelay)).toEqual([10, 30, 90]);
  });

  it("the dead-letter consumer marks a dead message's rows failed, so the import still finishes", async () => {
    const { user, orgId, client } = await admin("Omar");
    const { importId, messages } = await recordedImport(orgId, user.userId, goodRows(70));
    await handleImportMessage(deps, messages[0]); // rows 1-50 written
    expect(await handleDeadLetter(deps, messages[1])).toMatchObject({ kind: "written", failed: 20 });
    expect(await handleDeadLetter(deps, messages[0])).toMatchObject({ kind: "written" }); // already recorded: changes nothing
    expect(await rowsOf(orgId, importId)).toEqual([{ outcome: "failed", n: 20 }, { outcome: "imported", n: 50 }]);
    const s = (await client.callTool({ name: "get_import_status", arguments: { import_id: importId } })).structuredContent as Status;
    expect(s.imports[0]).toMatchObject({ state: "finished", imported: 50, failed: 20, pending: 0 });
    // More than 10 failed rows: 10 listed, the rest counted by reason.
    expect(s.imports[0]!.failures).toHaveLength(10);
    expect(s.imports[0]!.failure_reasons).toEqual([{ reason: DEAD_LETTER_REASON, rows: 20 }]);
  });
});
