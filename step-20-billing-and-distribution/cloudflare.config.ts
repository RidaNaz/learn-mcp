import { bindings, defineConfig, defineWorker, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export const WORKER_NAME = "learn-mcp-step-20";
export const AUTH_DATABASE = {
	name: "learn-mcp-step-20-auth",
	id: "REPLACE_WITH_STEP_20_AUTH_D1_ID",
} as const;
export const HYPERDRIVE_CONFIGS = {
	HYPERDRIVE: {
		name: WORKER_NAME,
		id: "REPLACE_WITH_STEP_20_SHARED_HYPERDRIVE_ID",
	},
	HYPERDRIVE_ENTERPRISE: {
		name: `${WORKER_NAME}-enterprise`,
		id: "REPLACE_WITH_STEP_20_ENTERPRISE_HYPERDRIVE_ID",
	},
} as const;

const WORKER_EXPORTS = {
	UserState: exports.durableObject({ storage: "sqlite" }),
	EventHub: exports.durableObject({ storage: "sqlite" }),
	BillingUsage: exports.durableObject({ storage: "sqlite" }),
	SalesReportWorkflow: exports.workflow({ name: "learn-mcp-step-20-sales-report" }),
};

const WORKER_REFERENCE = defineWorker({
	name: WORKER_NAME,
	compatibilityDate: "2026-12-10",
	entrypoint,
	exports: WORKER_EXPORTS,
});
const USER_STATE_WORKER = defineWorker({ name: WORKER_NAME, compatibilityDate: "2026-12-10", entrypoint, exports: { UserState: WORKER_EXPORTS.UserState } });
const EVENT_HUB_WORKER = defineWorker({ name: WORKER_NAME, compatibilityDate: "2026-12-10", entrypoint, exports: { EventHub: WORKER_EXPORTS.EventHub } });
const BILLING_USAGE_WORKER = defineWorker({ name: WORKER_NAME, compatibilityDate: "2026-12-10", entrypoint, exports: { BillingUsage: WORKER_EXPORTS.BillingUsage } });
const SALES_REPORT_WORKER = defineWorker({ name: WORKER_NAME, compatibilityDate: "2026-12-10", entrypoint, exports: { SalesReportWorkflow: WORKER_EXPORTS.SalesReportWorkflow } });

export default defineConfig({
	accountId: "67f7abb4a223bca8e762421397d5b901",
	worker: {
		...WORKER_REFERENCE,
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
		triggers: [
			triggers.scheduled({
				schedule: "* * * * *",
			}),
			triggers.queue({
				deadLetterQueue: "learn-mcp-step-20-order-imports-dlq",
				maxBatchSize: 5,
				maxBatchTimeout: 5,
				maxConcurrency: 2,
				maxRetries: 3,
				name: "learn-mcp-step-20-order-imports",
			}),
			triggers.queue({
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				maxConcurrency: 1,
				maxRetries: 3,
				name: "learn-mcp-step-20-order-imports-dlq",
			}),
			triggers.queue({
				deadLetterQueue: "learn-mcp-step-20-events-dlq",
				maxBatchSize: 5,
				maxBatchTimeout: 2,
				maxConcurrency: 2,
				maxRetries: 4,
				name: "learn-mcp-step-20-events",
			}),
			triggers.queue({
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				maxConcurrency: 1,
				maxRetries: 3,
				name: "learn-mcp-step-20-events-dlq",
			}),
		],
		env: {
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-20.ridanaaz.workers.dev"),
			CHATGPT_DIRECTORY_MODE: bindings.text("false"),
			STRIPE_PRICE_PRO: bindings.text("price_REPLACE_WITH_TEST_PRO_PRICE"),
			STRIPE_PRICE_TEAM: bindings.text("price_REPLACE_WITH_TEST_TEAM_PRICE"),
			EMBEDDINGS: bindings.text("workers-ai"),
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
				id: "REPLACE_WITH_STEP_20_SETTINGS_KV_ID",
			}),
			ORDER_IMPORTS: bindings.queue({
				name: "learn-mcp-step-20-order-imports",
			}),
			EVENTS: bindings.queue({
				name: "learn-mcp-step-20-events",
			}),
			USER_STATE: bindings.durableObject({
				// Keep this binding: the server uses env.USER_STATE in the existing
				// request path. The export also declares the class lifecycle.
				worker: USER_STATE_WORKER,
				exportName: "UserState",
			}),
			EVENT_HUB: bindings.durableObject({
				// Keep this binding: the server uses env.EVENT_HUB; the export
				// declares this Worker's SQLite-backed class lifecycle.
				worker: EVENT_HUB_WORKER,
				exportName: "EventHub",
			}),
			BILLING_USAGE: bindings.durableObject({
				// Keep this binding: the server uses env.BILLING_USAGE; the export
				// declares this Worker's SQLite-backed class lifecycle.
				worker: BILLING_USAGE_WORKER,
				exportName: "BillingUsage",
			}),
			SALES_REPORT: bindings.workflow({
				name: "learn-mcp-step-20-sales-report",
				// This Worker uses env.SALES_REPORT, so retain the binding alongside
				// the export that defines the Workflow.
				worker: SALES_REPORT_WORKER,
				exportName: "SalesReportWorkflow",
			}),
			AI: bindings.ai({}),
			READ_LIMIT: bindings.rateLimit({
				namespace: "2001",
				simple: {
					limit: 120,
					period: 60,
				},
			}),
		},
		exports: WORKER_EXPORTS,
	},
});
