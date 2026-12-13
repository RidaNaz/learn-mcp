import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./cimd-fetch";
import { hashPassword, verifyPassword } from "./password";
import { checkMembership, listMemberships, type Membership } from "./tenant";
import { MCP_SCOPES } from "./scopes";

/** The custom claim in the access token that carries the company chosen at connect time. */
export const ORG_CLAIM = "org";

/**
 * The company this connection is for: the session's active company if the
 * user is still a member of it; otherwise, if they belong to exactly one
 * company, that one (a brand-new user's session starts before their personal
 * company exists). Anything else means the user must pick.
 */
function chosenCompany(session: Record<string, unknown>, memberships: Membership[]): string | undefined {
  const active = typeof session.activeOrganizationId === "string" ? session.activeOrganizationId : undefined;
  if (active && memberships.some((m) => m.organizationId === active)) return active;
  return memberships.length === 1 ? memberships[0]!.organizationId : undefined;
}

/**
 * Better Auth is the OAuth 2.1 authorization server, inside this same Worker.
 * It keeps users, sessions, companies, members, OAuth clients and signing keys
 * in D1, and issues the access tokens Claude and ChatGPT send to /mcp.
 */
export function createAuth(env: Env) {
  const baseURL = env.BETTER_AUTH_URL;

  const auth = betterAuth({
    appName: "Stockroom",
    baseURL,
    basePath: "/api/auth",
    // Signs cookies and the signed OAuth query. A Worker secret, never in code.
    secret: env.BETTER_AUTH_SECRET,
    // Better Auth has a built-in D1 dialect: pass the binding directly.
    database: env.DB,

    // The JWT plugin's /token endpoint would hand a browser session a JWT signed
    // with the same key as access tokens. Turned off, so only the OAuth token
    // endpoint issues tokens that /mcp accepts.
    disabledPaths: ["/token"],

    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      // PBKDF2 via WebCrypto instead of pure-JS scrypt (see password.ts).
      password: { hash: hashPassword, verify: verifyPassword },
    },

    // Rate limits must be shared by every copy of the Worker, so they live in
    // D1, not in memory. Sign-in gets a tighter limit against password guessing.
    // On Cloudflare the real client IP is in cf-connecting-ip (set by
    // Cloudflare, not by the caller), which the rate limits are keyed on.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },

    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 5 },
        // Step 16: open client registration (DCR) is allowed for older
        // clients, so limit how fast one address can register clients.
        "/oauth2/register": { window: 60, max: 5 },
      },
    },

    databaseHooks: {
      user: {
        create: {
          // Every user belongs to a company from the start: their own personal
          // one, where they are the admin.
          after: async (user) => {
            const owner = (user.name || user.email.split("@")[0] || "My").trim().slice(0, 60);
            await auth.api.createOrganization({
              body: {
                name: `${owner}'s company`,
                slug: `personal-${crypto.randomUUID().slice(0, 8)}`,
                userId: user.id,
              },
            });
          },
        },
      },
      session: {
        create: {
          // Start each browser session in the user's first company, so the
          // connect flow always has an active company to offer.
          before: async (session) => {
            const memberships = await listMemberships(env.DB, session.userId);
            return { data: { ...session, activeOrganizationId: memberships[0]?.organizationId ?? null } };
          },
        },
      },
    },

    plugins: [
      // Signs access tokens as JWTs (keys stored in D1, public keys at /api/auth/jwks).
      jwt({ disableSettingJwtHeader: true }),

      organization({
        // Whoever creates a company is its admin. Roles we use: admin, member.
        creatorRole: "admin",
        invitationExpiresIn: 48 * 60 * 60,
        cancelPendingInvitationsOnReInvite: true,
        // We send no email: the /company page shows the invite link for the
        // admin to share. Accepting still requires signing in with the
        // invited email address.
        sendInvitationEmail: async () => {},
      }),

      // mcp() is the OAuth provider set up for MCP: it binds every access token
      // to our /mcp resource (RFC 8707) and serves the protected resource
      // metadata (RFC 9728). It replaces oauthProvider(); never register both.
      mcp({
        resource: `${baseURL}/mcp`,
        // Step 16: the OIDC basics plus this server's own scopes (scopes.ts).
        // Each tool requires one; the role in D1 is checked separately.
        scopes: ["openid", "profile", "email", "offline_access", ...MCP_SCOPES],
        loginPage: "/sign-in",
        consentPage: "/consent",
        // Only user sign-in grants. No client_credentials: every token must
        // belong to a person, so the server always knows who is calling.
        grantTypes: ["authorization_code", "refresh_token"],
        // 10 minutes (book lessons 18.10 and 18.14). Membership is re-checked on
        // every /mcp call anyway; a short life limits what a leaked token is
        // worth. Clients renew it silently with the refresh token.
        accessTokenExpiresIn: 10 * 60,
        // Dynamic Client Registration: deprecated in MCP 2026-07-28 but still
        // allowed, for clients that don't use Client ID Metadata Documents yet.
        // Public clients (no secret) must use PKCE.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationRequirePKCE: true,
        // Workers run many copies against one database: seed the resource once
        // per process instead of checking the database on every request.
        resourceSeedScope: "process",

        // After sign-in and before consent: which company is this connection for?
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ session, isContinuation }) => {
            const memberships = await listMemberships(env.DB, session.userId);
            if (!chosenCompany(session, memberships)) return true;
            // Coming back from the picker with a valid company: carry on.
            if (isContinuation) return false;
            // Several companies: always let the user choose. One: no question needed.
            return memberships.length > 1;
          },
          // The chosen company becomes the consent's reference, which is then
          // sealed into the token (customAccessTokenClaims below).
          consentReferenceId: async ({ session }) => {
            const company = chosenCompany(session, await listMemberships(env.DB, session.userId));
            if (!company) throw new Error("No company selected for this connection.");
            return company;
          },
        },

        // The company goes into the signed token. /mcp reads it only from here,
        // never from a tool argument.
        // Runs for the first token AND every refresh, so a removed member, or a
        // closed company, gets no new token (book field guide F9).
        customAccessTokenClaims: async ({ referenceId, user }) => {
          if (!referenceId) throw new Error("Refusing to issue a token without a company.");
          if (!user?.id) throw new Error("Refusing to issue a token without a user.");
          const check = await checkMembership(env.DB, user.id, referenceId, "token");
          if (!check.ok) throw new Error(`Refusing to issue a token: ${check.reason}.`);
          return { [ORG_CLAIM]: referenceId };
        },
      }),

      // Client ID Metadata Documents: the client_id is an HTTPS URL describing
      // the client, the registration method the 2026-07-28 spec prefers.
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });

  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
