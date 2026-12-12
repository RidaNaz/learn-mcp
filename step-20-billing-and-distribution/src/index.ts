// Must stay the first import: see zod-first.ts.
import { zodReady } from "./zod-first";
import { WorkflowEntrypoint, env, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import { ORG_CLAIM, createAuth, type Auth } from "./auth";
import { buildServer } from "./server";
import { embedderFor } from "./embed";
import { type SalesDb } from "./db";
import { NoTenantDatabase, databaseFor, sharedDatabase } from "./router";
import { memberDirectory, type MemberDirectory } from "./members";
import { resolveTenant, type TenantContext } from "./tenant";
import { errorSummary, logEvent } from "./log";
import { cursorSealer, type CursorSealer } from "./cursor";
import { userStateFor } from "./user-state";
import { billingUsageFor } from "./billing-usage";
import { consumeDeadLetters, consumeImports } from "./import-queue";
import { consumeEventDeadLetters, consumeEvents, relayUnpublished, type EventDeps } from "./event-queue";
import { eventHubFor } from "./event-hub";
import { runSalesReport, type ReportOutcome, type ReportParams } from "./report-workflow";
import { companyPage, consentPage, invitePage, selectCompanyPage, signInPage } from "./pages";
import { MCP_SCOPES } from "./scopes";
import { tracedEmbedder } from "./trace";
import { stripeGateway } from "./stripe";
import { handleStripeWebhook } from "./billing-webhook";

// The Durable Object class must be exported from the Worker's main module.
export { UserState } from "./user-state";
export { EventHub } from "./event-hub";
export { BillingUsage } from "./billing-usage";

/**
 * Step 13: the generate_sales_report Workflow, bound as SALES_REPORT in
 * cloudflare.config.ts. Its steps are in report-workflow.ts; the class lives here
 * because this is the one file that turns a company into a database (the
 * tenant router), for the Workflow as for /mcp and the queue consumers.
 */
export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<ReportOutcome> {
    const deps = { db: this.env.DB, databaseFor: (company: Parameters<typeof databaseFor>[1]) => databaseFor(this.env, company) };
    return runSalesReport(deps, event.payload, step);
  }
}

if (!zodReady) throw new Error("Zod failed to initialise.");
const resource = `${env.BETTER_AUTH_URL}/mcp`;
// Step 16: the only Host and browser Origin /mcp accepts (DNS rebinding, CSRF).
// Requests without an Origin (Claude, ChatGPT and other server-side clients) pass.
const ownHost = new URL(env.BETTER_AUTH_URL).hostname;

// The tenant arrives through the SDK's pass-through `authInfo`, set below only
// after the token was verified and the membership checked in D1.
const mcpHandler = createMcpHandler(
  ({ authInfo }) => {
    const tenant = authInfo?.extra?.tenant as TenantContext | undefined;
    const cursors = authInfo?.extra?.cursors as CursorSealer | undefined;
    const sales = authInfo?.extra?.sales as SalesDb | undefined;
    const members = authInfo?.extra?.members as MemberDirectory | undefined;
    // Defence in depth: the route below never calls the handler without them.
    if (!tenant || !cursors || !sales || !members) throw new Error("No verified tenant for this request.");
    // `sales` is this company's database, picked by the tenant router; the
    // tools can't tell which tier it is. Every query runs in forTenant().
    return buildServer({ sales, db: env.DB, tenant, cursors, members, settingsCache: env.SETTINGS_CACHE, embedder: tracedEmbedder(embedderFor(env)), userState: userStateFor(env.USER_STATE, tenant), billingUsage: billingUsageFor(env.BILLING_USAGE, tenant), billingRegistry: sharedDatabase(env), stripe: stripeGateway(env.STRIPE_SECRET_KEY), stripePrices: { pro: env.STRIPE_PRICE_PRO, team: env.STRIPE_PRICE_TEAM }, publicUrl: env.BETTER_AUTH_URL, chatgptDirectoryMode: String(env.CHATGPT_DIRECTORY_MODE) === "true", imports: env.ORDER_IMPORTS, reports: env.SALES_REPORT, events: env.EVENTS, eventHub: eventHubFor(env.EVENT_HUB, tenant), confirmKey: env.CONFIRM_STATE_KEY, readLimit: env.READ_LIMIT });
  },
  { route: "/mcp", allowedHostnames: [ownHost], allowedOriginHostnames: [ownHost] },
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
    // One id per request, to tie its log lines together: Cloudflare's own Ray
    // ID when there is one, so they match the platform's request logs.
    const requestId = request.headers.get("cf-ray") ?? crypto.randomUUID();
    const result = await resolveTenant(env.DB, claims, ORG_CLAIM, requestId);
    if (!result.ok) {
      // Refused after the token check, so it gets a log line: ids and the
      // reason only, never the token (book lesson 18.12, rule 6).
      logEvent({
        event: "mcp_refused",
        requestId,
        orgId: typeof claims[ORG_CLAIM] === "string" ? claims[ORG_CLAIM] : undefined,
        userId: typeof claims.sub === "string" ? claims.sub : undefined,
        reason: result.reason,
      });
      // Signed in, but no longer allowed in this company: 403, not 401, so the
      // client doesn't just loop through sign-in again.
      return Response.json(
        { jsonrpc: "2.0", id: null, error: { code: -32001, message: result.message } },
        { status: 403 },
      );
    }
    // The tenant router: shared database or the company's own (TENANCY.md).
    let sales: SalesDb;
    try {
      sales = databaseFor(env, result.tenant);
    } catch (error) {
      if (!(error instanceof NoTenantDatabase)) throw error;
      logEvent({ event: "mcp_refused", requestId, orgId: result.tenant.orgId, userId: result.tenant.userId, reason: "no_database", message: errorSummary(error) }, "error");
      return Response.json(
        { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Your company's data is temporarily unavailable. Try again later, or contact Stockroom support if it continues." } },
        { status: 503 },
      );
    }
    return mcpHandler.fetch(request, {
      authInfo: {
        token: "", // the raw token is never handed to tools
        clientId: typeof claims.azp === "string" ? claims.azp : "",
        scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
        expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
        resource: new URL(resource),
        // The tenant context, built once for this request, and a cursor sealer
        // (its key is derived per request: nothing is kept in module scope).
        extra: { tenant: result.tenant, cursors: await cursorSealer(env.BETTER_AUTH_SECRET), sales, members: memberDirectory(auth, env.DB, env.BETTER_AUTH_URL) },
      },
    });
  },
  // Step 16: the 401 challenge tells clients which scopes to ask for. Each
  // tool then checks its own scope (scopes.ts) and answers 403 insufficient_scope.
  { resource, challengeScopes: ["openid", "offline_access", ...MCP_SCOPES] },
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
    if (path === "/stripe/webhook") {
      return handleStripeWebhook(request, {
        secret: env.STRIPE_WEBHOOK_SECRET,
        registry: sharedDatabase(env),
        authDb: env.DB,
        databaseFor: (company) => databaseFor(env, company),
        prices: { pro: env.STRIPE_PRICE_PRO, team: env.STRIPE_PRICE_TEAM },
      });
    }
    if (path === "/billing/return" && request.method === "GET") {
      return new Response(
        "<!doctype html><meta charset=\"utf-8\"><title>Stockroom billing</title><main><h1>Back to Stockroom</h1><p>Stripe has returned you to Stockroom. Your plan changes only after the signed billing notification is processed. Return to your connector and check <code>get_my_plan</code>.</p></main>",
        { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
      );
    }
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
          "Stockroom MCP server (step 20: sales tools, widgets, company billing and monthly usage limits). Connect your MCP client to /mcp.\n",
          { headers: { "content-type": "text/plain; charset=utf-8" } },
        );
      }
    }

    return new Response("Not found", { status: 404 });
  },

  /**
   * Step 12: the queue consumers. cloudflare.config.ts makes this Worker the consumer
   * of the order-imports queue and of its dead-letter queue; the batch says
   * which one it came from.
   */
  async queue(batch: MessageBatch<unknown>): Promise<void> {
    // The same tenant router as /mcp: the company's tier picks its database.
    const deps = { db: env.DB, databaseFor: (company: Parameters<typeof databaseFor>[1]) => databaseFor(env, company) };
    // Step 15: the events queue and its dead-letter queue.
    if (batch.queue.includes("-events")) {
      const eventDeps: EventDeps = { ...deps, hubFor: (orgId) => eventHubFor(env.EVENT_HUB, { orgId }) };
      return batch.queue.endsWith("-dlq") ? consumeEventDeadLetters(batch, eventDeps) : consumeEvents(batch, eventDeps);
    }
    if (batch.queue.endsWith("-dlq")) return consumeDeadLetters(batch, deps);
    return consumeImports(batch, deps);
  },

  /**
   * Step 15: the cron relay (every minute, cloudflare.config.ts triggers). Re-sends
   * any event that committed with its order but never reached the queue. It
   * runs with no person behind it, as the service identity in event-queue.ts.
   */
  async scheduled(): Promise<void> {
    const deps = { db: env.DB, databaseFor: (company: Parameters<typeof databaseFor>[1]) => databaseFor(env, company) };
    await relayUnpublished(deps, env.EVENTS);
  },
} satisfies ExportedHandler<Env>;
