import { bindings, defineConfig, defineWorker, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { AUTH_DATABASE, HYPERDRIVE_CONFIGS, WORKER_NAME } from "./scripts/resource-config.ts";
export { AUTH_DATABASE, HYPERDRIVE_CONFIGS, WORKER_NAME };

// Step 21 (Stockroom Inventory). The clean base has only what every
// multi-tenant MCP product needs: sign-in (D1), business data (Neon through
// Hyperdrive), a per-company settings cache (KV), a per-user rate limit
// (UserState Durable Object) and a read rate limit. Each extra the client
// needs (a Workflow, a queue, more Durable Objects) is added here when it is
// built, with its own step 21 name.
const WORKER_EXPORTS = {
	UserState: exports.durableObject({ storage: "sqlite" }),
	OrderFollowUp: exports.workflow({ name: "learn-mcp-step-21-order-follow-up" }),
};

const WORKER_REFERENCE = defineWorker({
	name: WORKER_NAME,
	compatibilityDate: "2026-12-13",
	entrypoint,
	exports: WORKER_EXPORTS,
});
const USER_STATE_WORKER = defineWorker({ name: WORKER_NAME, compatibilityDate: "2026-12-13", entrypoint, exports: { UserState: WORKER_EXPORTS.UserState } });
const ORDER_FOLLOW_UP_WORKER = defineWorker({ name: WORKER_NAME, compatibilityDate: "2026-12-13", entrypoint, exports: { OrderFollowUp: WORKER_EXPORTS.OrderFollowUp } });

export default defineConfig({
	accountId: "67f7abb4a223bca8e762421397d5b901",
	worker: {
		...WORKER_REFERENCE,
		// D1 for this step is in Singapore. Claude's token request arrives from
		// Virginia and was cancelled at 10s after a fresh deploy. Run the Worker
		// next to the database so that request finishes.
		placement: { mode: "targeted", region: "aws:ap-southeast-1" },
		observability: {
			enabled: true,
			logs: {
				enabled: true,
				invocationLogs: true,
				headSamplingRate: 1,
			},
			traces: {
				enabled: true,
				headSamplingRate: 1,
			},
		},
		env: {
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-21.ridanaaz.workers.dev"),
			// D1, KV and both Hyperdrive configs are step 21's own.
			DB: bindings.d1({
				name: AUTH_DATABASE.name,
				id: AUTH_DATABASE.id,
			}),
			HYPERDRIVE: bindings.hyperdrive({
				id: HYPERDRIVE_CONFIGS.HYPERDRIVE.id,
			}),
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: HYPERDRIVE_CONFIGS.HYPERDRIVE_ENTERPRISE.id,
			}),
			SETTINGS_CACHE: bindings.kv({
				id: "d5d51180194d4ad58089a8e2d6432798",
			}),
			ORDER_FOLLOW_UP: bindings.workflow({
				name: "learn-mcp-step-21-order-follow-up",
				worker: ORDER_FOLLOW_UP_WORKER,
				exportName: "OrderFollowUp",
			}),
			USER_STATE: bindings.durableObject({
				// Keep this binding: the server uses env.USER_STATE in the existing
				// request path. The export also declares the class lifecycle.
				worker: USER_STATE_WORKER,
				exportName: "UserState",
			}),
			READ_LIMIT: bindings.rateLimit({
				// A new namespace id for step 21 (step 20 uses 2001).
				namespace: "2101",
				simple: {
					limit: 120,
					period: 60,
				},
			}),
		},
		exports: WORKER_EXPORTS,
	},
});
