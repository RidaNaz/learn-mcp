import { bindings, defineConfig, exports, triggers } from "cf/config";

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

export default defineConfig({
	accountId: "67f7abb4a223bca8e762421397d5b901",
	worker: {
		name: WORKER_NAME,
		compatibilityDate: "2026-12-10",
		entrypoint: "src/index.ts",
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
				/**
				 * cf migrate: `USER_STATE` binds to `UserState`, which this Worker exports. Use `exports.UserState` from `cloudflare:workers` (or `ctx.exports.UserState`) instead: it's typed, and in a Preview it stays inside the Preview. Then remove `USER_STATE` from `worker.env`.
				 * @see https://developers.cloudflare.com/workers/runtime-apis/context/#exports
				 */
				worker: "learn-mcp-step-20",
				exportName: "UserState",
			}),
			EVENT_HUB: bindings.durableObject({
				/**
				 * cf migrate: `EVENT_HUB` binds to `EventHub`, which this Worker exports. Use `exports.EventHub` from `cloudflare:workers` (or `ctx.exports.EventHub`) instead: it's typed, and in a Preview it stays inside the Preview. Then remove `EVENT_HUB` from `worker.env`.
				 * @see https://developers.cloudflare.com/workers/runtime-apis/context/#exports
				 */
				worker: "learn-mcp-step-20",
				exportName: "EventHub",
			}),
			BILLING_USAGE: bindings.durableObject({
				/**
				 * cf migrate: `BILLING_USAGE` binds to `BillingUsage`, which this Worker exports. Use `exports.BillingUsage` from `cloudflare:workers` (or `ctx.exports.BillingUsage`) instead: it's typed, and in a Preview it stays inside the Preview. Then remove `BILLING_USAGE` from `worker.env`.
				 * @see https://developers.cloudflare.com/workers/runtime-apis/context/#exports
				 */
				worker: "learn-mcp-step-20",
				exportName: "BillingUsage",
			}),
			SALES_REPORT: bindings.workflow({
				name: "learn-mcp-step-20-sales-report",
				/**
				 * cf migrate: `SALES_REPORT` binds to `SalesReportWorkflow`, which this Worker exports. Use `exports.SalesReportWorkflow` from `cloudflare:workers` (or `ctx.exports.SalesReportWorkflow`) instead: it's typed. Then remove `SALES_REPORT` from `worker.env`.
				 * @see https://developers.cloudflare.com/workers/runtime-apis/context/#exports
				 */
				worker: "learn-mcp-step-20",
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
		exports: {
			UserState: exports.durableObject({
				storage: "sqlite",
			}),
			EventHub: exports.durableObject({
				storage: "sqlite",
			}),
			BillingUsage: exports.durableObject({
				storage: "sqlite",
			}),
			SalesReportWorkflow: exports.workflow({
				name: "learn-mcp-step-20-sales-report",
			}),
		},
	},
});
