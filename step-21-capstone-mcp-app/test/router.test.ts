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
import { FIXTURE, dropCompany, owner, seedCompany } from "./neon";

const sources = import.meta.glob("../src/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const file = (name: string) => sources[`../src/${name}`]!;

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

    // The dedicated company's data goes ONLY into the enterprise database, with a marker
    // product, and its row in D1 points the router there.
    expect(await seedCompany(dedicatedOrg, "enterprise")).toBe(Object.keys(FIXTURE.products).length);
    await owner("enterprise").query(`UPDATE public.product SET name = 'Enterprise-only widget' WHERE org_id = $1 AND sku = 'BRUSH-2'`, [dedicatedOrg]);
    await env.DB.prepare(`UPDATE "tenant" SET "tier" = 'dedicated', "databaseBinding" = 'HYPERDRIVE_ENTERPRISE', "reason" = 'test' WHERE "orgId" = ?`).bind(dedicatedOrg).run();
    // The shared company's data goes only into the shared database.
    expect(await seedCompany(sharedOrg)).toBe(Object.keys(FIXTURE.products).length);

    dedicated = await connect(await getAccessToken(d));
    shared = await connect(await getAccessToken(s));
  });
  afterAll(async () => {
    await dropCompany(dedicatedOrg, "enterprise");
    await dropCompany(sharedOrg);
  });

  const names = async (client: Client) => {
    const r = await client.callTool({ name: "get_stock_levels", arguments: { limit: 25 } });
    expect(r.isError).toBeFalsy();
    return (r.structuredContent as { rows: Array<{ name: string }> }).rows.map((row) => row.name);
  };
  const count = async (db: "shared" | "enterprise", org: string) =>
    ((await owner(db).query(`SELECT count(*)::int AS n FROM public.product WHERE org_id = $1`, [org]))[0] as { n: number }).n;

  it("the dedicated company sees its data, which exists only in the enterprise database", async () => {
    expect(await names(dedicated)).toContain("Enterprise-only widget");
    expect(await count("shared", dedicatedOrg)).toBe(0);
  });

  it("the shared company's data exists only in the shared database", async () => {
    expect(await names(shared)).not.toContain("Enterprise-only widget");
    expect(await names(shared)).toHaveLength(Object.keys(FIXTURE.products).length);
    expect(await count("enterprise", sharedOrg)).toBe(0);
  });

  it("writes go to the right database too: a stock movement in the dedicated company", async () => {
    const r = await dedicated.callTool({ name: "record_stock_movement", arguments: { sku: "OIL-1L", reason: "sale", quantity: 3 } });
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
    const level = async (db: "shared" | "enterprise") =>
      ((await owner(db).query(`SELECT COALESCE(sum(quantity), 0)::int AS n FROM public.stock_movement WHERE org_id = $1`, [dedicatedOrg]))[0] as { n: number }).n;
    expect(await level("enterprise")).toBe(FIXTURE.products["RICE-5K"]![5] + FIXTURE.products["OIL-1L"]![5] + FIXTURE.products["BRUSH-2"]![5] - 3);
    expect(await level("shared")).toBe(0);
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
  it.each(["server.ts", "inventory.ts", "settings.ts"])("%s never mentions the tier, a binding or the router", (name) => {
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
