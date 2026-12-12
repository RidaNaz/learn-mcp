/**
 * Step 7, prompt 4: the tenant router.
 *
 *  - unit tests: which Hyperdrive binding a tier and binding name give, and
 *    which combinations are refused;
 *  - end to end: a dedicated company's tool calls reach ITS OWN database (the
 *    learn-mcp-enterprise dev branch), a shared company's reach the shared one,
 *    and neither database holds the other's rows;
 *  - a company pointed at a binding the Worker doesn't have gets a clear 503;
 *  - the tools don't know the tier: no tool file mentions it;
 *  - both databases are on the same migrations.
 */
import { env } from "cloudflare:workers";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NoTenantDatabase, hyperdriveFor } from "../src/router";
import { RESOURCE, companiesOf, connect, getAccessToken, signUp, workerFetch } from "./helpers";
import { DEMO, YEAR, dropCompany, owner, seedCompany } from "./neon";

const sources = import.meta.glob("../src/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const file = (name: string) => sources[`../src/${name}`]!;

type Page = { orders: Array<{ customer: string }>; matching: number };

const fakeEnv = {
  HYPERDRIVE: { connectionString: "postgresql://shared" },
  HYPERDRIVE_ENTERPRISE: { connectionString: "postgresql://enterprise" },
  DB: {},
} as unknown as Env;

describe("hyperdriveFor: tier and binding → database", () => {
  it("sends a shared company to HYPERDRIVE and a dedicated one to its own binding", () => {
    expect(hyperdriveFor(fakeEnv, { tier: "shared", databaseBinding: "HYPERDRIVE" }).connectionString).toBe("postgresql://shared");
    expect(hyperdriveFor(fakeEnv, { tier: "dedicated", databaseBinding: "HYPERDRIVE_ENTERPRISE" }).connectionString).toBe("postgresql://enterprise");
  });

  it.each([
    ["a shared company on a dedicated binding", { tier: "shared", databaseBinding: "HYPERDRIVE_ENTERPRISE" }],
    ["a dedicated company on the shared binding", { tier: "dedicated", databaseBinding: "HYPERDRIVE" }],
    ["a binding the Worker doesn't have", { tier: "dedicated", databaseBinding: "HYPERDRIVE_MISSING" }],
    ["a binding that isn't a Hyperdrive one", { tier: "dedicated", databaseBinding: "DB" }],
    ["an unknown tier", { tier: "platinum", databaseBinding: "HYPERDRIVE" }],
  ])("refuses %s", (_label, ctx) => {
    expect(() => hyperdriveFor(fakeEnv, ctx as Parameters<typeof hyperdriveFor>[1])).toThrow(NoTenantDatabase);
  });
});

describe("end to end: each company's calls reach its own database", () => {
  let dedicatedOrg: string, sharedOrg: string;
  let dedicated: Client, shared: Client;

  beforeAll(async () => {
    const d = await signUp("Hina");
    dedicatedOrg = (await companiesOf(d))[0]!.id;
    const s = await signUp("Imran");
    sharedOrg = (await companiesOf(s))[0]!.id;

    // The dedicated company's data goes ONLY into the enterprise database, with
    // a marker customer, and its row in D1 points the router there.
    expect(await seedCompany(dedicatedOrg, "enterprise")).toBe(DEMO.orders);
    await owner("enterprise").query(`UPDATE public.customers SET name = 'Enterprise-only Traders' WHERE org_id = $1 AND email = 'orders@shaheen.example'`, [dedicatedOrg]);
    await env.DB.prepare(`UPDATE "tenant" SET "tier" = 'dedicated', "databaseBinding" = 'HYPERDRIVE_ENTERPRISE', "reason" = 'test' WHERE "orgId" = ?`).bind(dedicatedOrg).run();
    // The shared company's data goes only into the shared database.
    expect(await seedCompany(sharedOrg)).toBe(DEMO.orders);

    dedicated = await connect(await getAccessToken(d));
    shared = await connect(await getAccessToken(s));
  });
  afterAll(async () => {
    await dropCompany(dedicatedOrg, "enterprise");
    await dropCompany(sharedOrg);
  });

  const customers = async (client: Client) => {
    const r = await client.callTool({ name: "answer_business_question", arguments: { question: "best_customers", ...YEAR, limit: 50 } });
    expect(r.isError).toBeFalsy();
    return (r.structuredContent as { rows: Array<{ customer: string }> }).rows.map((row) => row.customer);
  };

  it("the dedicated company sees its data, which exists only in the enterprise database", async () => {
    expect(await customers(dedicated)).toContain("Enterprise-only Traders");
    const [inShared] = await owner().query(`SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1`, [dedicatedOrg]);
    expect(inShared!.n).toBe(0);
  });

  it("the shared company's data exists only in the shared database", async () => {
    const page = (await shared.callTool({ name: "list_orders", arguments: {} })).structuredContent as Page;
    expect(page.matching).toBe(DEMO.orders);
    expect(await customers(shared)).not.toContain("Enterprise-only Traders");
    const [inEnterprise] = await owner("enterprise").query(`SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1`, [sharedOrg]);
    expect(inEnterprise!.n).toBe(0);
  });

  it("writes go to the right database too: create_order in the dedicated company", async () => {
    const r = await dedicated.callTool({ name: "create_order", arguments: { customer: "City Mart", items: [{ product: "Sugar 1kg", quantity: 1 }] } });
    expect(r.isError).toBeFalsy();
    const count = async (db: "shared" | "enterprise") =>
      (await owner(db).query(`SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1`, [dedicatedOrg]))[0]!.n;
    expect(await count("enterprise")).toBe(DEMO.orders + 1);
    expect(await count("shared")).toBe(0);
  });

  it("the same tools, with the same inputs and outputs, on both tiers", async () => {
    const a = await dedicated.listTools();
    const b = await shared.listTools();
    expect(a.tools).toEqual(b.tools);
  });
});

describe("a company whose database the Worker can't reach", () => {
  it("gets a clear 503, never another database", async () => {
    const user = await signUp("Javed");
    const orgId = (await companiesOf(user))[0]!.id;
    const token = await getAccessToken(user);
    await env.DB.prepare(`UPDATE "tenant" SET "tier" = 'dedicated', "databaseBinding" = 'HYPERDRIVE_MISSING', "reason" = 'test' WHERE "orgId" = ?`).bind(orgId).run();
    const res = await workerFetch(RESOURCE, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).toContain("temporarily unavailable");
  });
});

describe("tools don't know which tier they use", () => {
  it.each(["server.ts", "sales.ts", "orders.ts"])("%s never mentions the tier, a binding or the router", (name) => {
    expect(file(name)).not.toMatch(/\btier\b|databaseBinding|HYPERDRIVE|router/);
  });

  it("only index.ts uses the router, and only router.ts reads a Hyperdrive binding", () => {
    const users = Object.entries(sources).filter(([path, text]) => !path.endsWith("router.ts") && /from "\.\/router"/.test(text));
    expect(users.map(([path]) => path)).toEqual(["../src/index.ts"]);
    const readers = Object.entries(sources).filter(([, text]) => /env\.HYPERDRIVE|\.connectionString\b/.test(text));
    expect(readers.map(([path]) => path).sort()).toEqual(["../src/router.ts"]);
  });
});

describe("every tenant database is on the same migrations", () => {
  it("the shared and the enterprise dev databases list the same versions and checksums", async () => {
    const versions = (db: "shared" | "enterprise") => owner(db).query(`SELECT version, checksum FROM public.schema_migrations ORDER BY version`);
    const [shared, enterprise] = await Promise.all([versions("shared"), versions("enterprise")]);
    expect(shared.length).toBeGreaterThan(0);
    expect(enterprise).toEqual(shared);
  });
});
