/**
 * Shared setup for the inventory tests: a company with the fixture stock, its
 * manager (the Better Auth "admin"), and staff added straight in D1 (no tool
 * call, so no rate limit is used up).
 */
import { env } from "cloudflare:workers";
import type { Client } from "@modelcontextprotocol/client";
import { companiesOf, connect, getAccessToken, signUp, type TestUser } from "./helpers";
import { seedCompany, type TenantDb } from "./neon";

export type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
export const text = (r: ToolResult) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";
export const data = <T = Record<string, unknown>>(r: ToolResult) => r.structuredContent as T;

export interface Person {
  user: TestUser;
  client: Client;
  token: string;
}

export interface TestCompany {
  orgId: string;
  manager: Person;
  addStaff(name: string, role?: "member" | "admin"): Promise<Person>;
}

/** A new company (its creator is the manager) with the fixture stock loaded. */
export async function newCompany(name: string, db: TenantDb = "shared"): Promise<TestCompany> {
  const user = await signUp(name);
  const orgId = (await companiesOf(user))[0]!.id;
  await seedCompany(orgId, db);
  if (db === "enterprise") {
    await env.DB.prepare(`UPDATE "tenant" SET "tier" = 'dedicated', "databaseBinding" = 'HYPERDRIVE_ENTERPRISE', "reason" = 'test' WHERE "orgId" = ?`).bind(orgId).run();
  }
  const token = await getAccessToken(user);
  const manager: Person = { user, token, client: await connect(token) };
  return {
    orgId,
    manager,
    async addStaff(staffName, role = "member") {
      const staff = await signUp(staffName);
      await env.DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), orgId, staff.userId, role, Date.now()).run();
      const staffToken = await getAccessToken(staff, { orgId });
      return { user: staff, token: staffToken, client: await connect(staffToken) };
    },
  };
}
