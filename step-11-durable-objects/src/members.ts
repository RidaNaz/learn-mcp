/**
 * A company's people: who belongs, inviting someone, removing someone.
 *
 * Better Auth's organization endpoints expect a signed-in BROWSER session (a
 * cookie), not the connector's OAuth token, so the MCP tools can't call them.
 * Instead they write through Better Auth's own database adapter, inside the
 * tenant context: every read and write names `ctx.orgId` from the verified
 * token, and the tools check the caller's role themselves (admins only for
 * invite and remove). The invitee still accepts on this server's signed-in
 * /invite/<id> page, through Better Auth, which only accepts for a signed-in
 * user whose email matches the invitation (TENANCY.md, section 5).
 */
import type { Auth } from "./auth";
import { toRole, type Role, type TenantContext } from "./tenant";

/** A refusal the model should read and pass on. */
export class MemberRejected extends Error {}

export interface CompanyMember {
  name: string;
  email: string;
  role: Role;
  joined: string;
}

export interface MyCompany {
  name: string;
  role: Role;
  current: boolean;
}

export interface MemberDirectory {
  /** Every company the caller belongs to (names and roles only, no ids). */
  myCompanies(ctx: TenantContext): Promise<MyCompany[]>;
  /** The members of the caller's company. */
  members(ctx: TenantContext): Promise<CompanyMember[]>;
  /** Creates a pending invitation to the caller's company and returns its link. */
  invite(ctx: TenantContext, email: string, role: Role): Promise<{ link: string; expiresAt: string }>;
  /**
   * Who would be removed, with every check remove() makes, but changing
   * nothing: the confirmation question names a real person (step 9).
   */
  removable(ctx: TenantContext, email: string): Promise<{ name: string; role: Role }>;
  /** Removes someone from the caller's company. Their next call is refused. */
  remove(ctx: TenantContext, email: string): Promise<{ name: string; role: Role }>;
}

const INVITATION_HOURS = 48; // the same as the organization plugin's invitationExpiresIn

export function memberDirectory(auth: Auth, db: D1Database, baseUrl: string): MemberDirectory {
  const adapter = async () => (await auth.$context).adapter;

  /**
   * The checks shared by removable() and remove(): the person is in the
   * caller's company, isn't the caller, and isn't the company's only admin.
   * remove() runs them again at the moment it acts, never trusting an earlier answer.
   */
  async function findRemovable(ctx: TenantContext, rawEmail: string) {
    const email = rawEmail.trim().toLowerCase();
    // One answer whether the email is unknown or belongs to someone outside
    // this company, so the tool can't be used to find out who has an account.
    const notHere = () => new MemberRejected(`No member with the email ${email} in your company. Use list_company_members to see who is in it.`);
    const a = await adapter();
    const user = await a.findOne<{ id: string; name: string }>({ model: "user", where: [{ field: "email", value: email }] });
    if (!user) throw notHere();
    const member = await a.findOne<{ id: string; role: string }>({
      model: "member",
      where: [{ field: "organizationId", value: ctx.orgId }, { field: "userId", value: user.id }],
    });
    if (!member) throw notHere();
    if (user.id === ctx.userId) {
      throw new MemberRejected("You can't remove yourself. Ask another admin of your company to remove you.");
    }
    if (toRole(member.role) === "admin") {
      const admins = (await a.findMany<{ role: string }>({ model: "member", where: [{ field: "organizationId", value: ctx.orgId }] })).filter(
        (m) => toRole(m.role) === "admin",
      );
      if (admins.length <= 1) throw new MemberRejected(`${email} is the company's only admin, so they can't be removed.`);
    }

    return { a, user, member };
  }

  return {
    async myCompanies(ctx) {
      const { results } = await db
        .prepare(
          `SELECT o."id" AS "orgId", o."name" AS "name", m."role" AS "role"
             FROM "member" m JOIN "organization" o ON o."id" = m."organizationId"
            WHERE m."userId" = ? ORDER BY m."createdAt" ASC`,
        )
        .bind(ctx.userId)
        .all<{ orgId: string; name: string; role: string }>();
      return results.map((r) => ({ name: r.name, role: toRole(r.role), current: r.orgId === ctx.orgId }));
    },

    async members(ctx) {
      const { results } = await db
        .prepare(
          `SELECT u."name" AS "name", u."email" AS "email", m."role" AS "role", m."createdAt" AS "joined"
             FROM "member" m JOIN "user" u ON u."id" = m."userId"
            WHERE m."organizationId" = ? ORDER BY m."createdAt" ASC`,
        )
        .bind(ctx.orgId)
        .all<{ name: string; email: string; role: string; joined: string | number }>();
      return results.map((r) => ({ name: r.name, email: r.email, role: toRole(r.role), joined: new Date(r.joined).toISOString().slice(0, 10) }));
    },

    async invite(ctx, rawEmail, role) {
      const email = rawEmail.trim().toLowerCase();
      const a = await adapter();
      const user = await a.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
      if (user) {
        const already = await a.findOne({ model: "member", where: [{ field: "organizationId", value: ctx.orgId }, { field: "userId", value: user.id }] });
        if (already) throw new MemberRejected(`${email} is already a member of your company. Nothing was changed.`);
      }
      // A new invitation replaces any pending one for the same email, so only the newest link works.
      await a.updateMany({
        model: "invitation",
        where: [{ field: "organizationId", value: ctx.orgId }, { field: "email", value: email }, { field: "status", value: "pending" }],
        update: { status: "canceled" },
      });
      const now = Date.now();
      const expiresAt = new Date(now + INVITATION_HOURS * 3_600_000);
      const invitation = await a.create<Record<string, unknown>, { id: string }>({
        model: "invitation",
        data: { organizationId: ctx.orgId, email, role, status: "pending", expiresAt, createdAt: new Date(now), inviterId: ctx.userId },
      });
      return { link: `${baseUrl}/invite/${invitation.id}`, expiresAt: expiresAt.toISOString() };
    },

    async removable(ctx, email) {
      const { user, member } = await findRemovable(ctx, email);
      return { name: user.name, role: toRole(member.role) };
    },

    async remove(ctx, rawEmail) {
      const { a, user, member } = await findRemovable(ctx, rawEmail);
      await a.delete({ model: "member", where: [{ field: "id", value: member.id }] });
      // Offboarding (book lesson 18.14): their consent and tokens for THIS company
      // go too. The per-request membership check already refuses them; this
      // means a token for this company is never issued or refreshed again.
      const theirs = [{ field: "userId", value: user.id }, { field: "referenceId", value: ctx.orgId }];
      await a.deleteMany({ model: "oauthRefreshToken", where: theirs });
      await a.deleteMany({ model: "oauthAccessToken", where: theirs });
      await a.deleteMany({ model: "oauthConsent", where: theirs });
      return { name: user.name, role: toRole(member.role) };
    },
  };
}
