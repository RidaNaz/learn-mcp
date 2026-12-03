// Must stay the first import: see zod-first.ts.
import { zodReady } from "./zod-first";
import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import { ORG_CLAIM, createAuth, type Auth } from "./auth";
import { buildServer } from "./server";
import { salesDb } from "./db";
import { resolveTenant, type Tenant } from "./tenant";
import { companyPage, consentPage, invitePage, selectCompanyPage, signInPage } from "./pages";

if (!zodReady) throw new Error("Zod failed to initialise.");
const resource = `${env.BETTER_AUTH_URL}/mcp`;

// The tenant arrives through the SDK's pass-through `authInfo`, set below only
// after the token was verified and the membership checked in D1.
const mcpHandler = createMcpHandler(
  ({ authInfo }) => {
    const tenant = authInfo?.extra?.tenant as Tenant | undefined;
    // Defence in depth: the route below never calls the handler without one.
    if (!tenant) throw new Error("No verified tenant for this request.");
    // Neon through Hyperdrive, as app_rw; every query runs in forTenant().
    return buildServer({ sales: salesDb(env.HYPERDRIVE.connectionString), db: env.DB, tenant });
  },
  { route: "/mcp" },
);

/**
 * /mcp is a protected resource. requireMcpAuth checks the bearer token's
 * signature (our own JWKS, in-process), issuer, audience (= this /mcp URL),
 * expiry and type. Without a valid token it answers 401 with a
 * WWW-Authenticate header pointing to /.well-known/oauth-protected-resource,
 * which is how Claude and ChatGPT discover where to sign in.
 */
const makeProtectedMcp = (auth: Auth) => requireMcpAuth(
  auth,
  async (request, claims) => {
    const result = await resolveTenant(env.DB, claims, ORG_CLAIM);
    if (!result.ok) {
      // Signed in, but no longer allowed in this company: 403, not 401, so the
      // client doesn't just loop through sign-in again.
      return Response.json(
        { jsonrpc: "2.0", id: null, error: { code: -32001, message: result.message } },
        { status: 403 },
      );
    }
    return mcpHandler.fetch(request, {
      authInfo: {
        token: "", // the raw token is never handed to tools
        clientId: typeof claims.azp === "string" ? claims.azp : "",
        scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
        expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
        resource: new URL(resource),
        extra: { tenant: result.tenant },
      },
    });
  },
  { resource },
);

// Discovery documents are public and read by clients from any origin, so
// they (and only they) allow any origin, without credentials.
function withPublicCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", "*");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// A fresh Better Auth instance for EVERY request, not one shared at module level:
//  - Workers don't allow I/O or random values in global scope, and Better Auth
//    seeds data when it starts;
//  - Better Auth caches promises inside the instance, and a Worker refuses to
//    settle a promise in a request other than the one that created it
//    (handle_cross_request_promise_resolution), which gave 500s on the second
//    request. The instance is cheap to build; all state lives in D1.
function getRoutes() {
  const auth: Auth = createAuth(env);
  return { auth, protectedMcp: makeProtectedMcp(auth), authServerMetadata: oauthProviderAuthServerMetadata(auth) };
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const { auth, protectedMcp, authServerMetadata } = getRoutes();

    if (path === "/mcp") {
      if (request.method === "OPTIONS") return mcpHandler.fetch(request);
      return protectedMcp(request);
    }

    // RFC 8414 authorization server metadata (the issuer is <origin>/api/auth,
    // so clients look for the path-inserted form; we answer both).
    if (path === "/.well-known/oauth-authorization-server" || path === "/.well-known/oauth-authorization-server/api/auth") {
      if (request.method === "OPTIONS") return withPublicCors(new Response(null, { status: 204 }));
      return withPublicCors(await authServerMetadata(request));
    }
    // RFC 9728 protected resource metadata, served by the mcp() plugin.
    if (path.startsWith("/.well-known/oauth-protected-resource")) {
      if (request.method === "OPTIONS") return withPublicCors(new Response(null, { status: 204 }));
      return withPublicCors(await auth.handler(request));
    }

    if (path.startsWith("/api/auth/")) return auth.handler(request);

    if (request.method === "GET") {
      if (path === "/sign-in") return signInPage();
      if (path === "/select-company") return selectCompanyPage();
      if (path === "/consent") return consentPage();
      if (path === "/company") return companyPage();
      if (path.startsWith("/invite/")) return invitePage(path.slice("/invite/".length));
      if (path === "/") {
        return new Response(
          "Stockroom MCP server (step 06: sales data on Neon through Hyperdrive, with row-level security; sign-in with Better Auth). Connect your MCP client to /mcp.\n",
          { headers: { "content-type": "text/plain; charset=utf-8" } },
        );
      }
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
