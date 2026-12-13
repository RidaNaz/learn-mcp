import { bindings, defineConfig, defineWorker, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import {
	AUTH_DATABASE,
	HYPERDRIVE_CONFIGS,
	SETTINGS_CACHE_ID,
	STAGING_AUTH_DATABASE,
	STAGING_HYPERDRIVE_CONFIGS,
	STAGING_SETTINGS_CACHE_ID,
	STAGING_WORKER_NAME,
	WORKER_NAME,
} from "./scripts/resource-config.ts";
export { AUTH_DATABASE, HYPERDRIVE_CONFIGS, WORKER_NAME };

// Step 21 (Stockroom Inventory). Production and staging are separate Workers
// with their own D1, KV, Hyperdrive, Neon branches, Workflow and rate-limit
// namespace. Pass --mode staging to deploy the staging Worker.
export default defineConfig(({ mode }) => {
	const isStaging = mode === "staging";
	const workerName = isStaging ? STAGING_WORKER_NAME : WORKER_NAME;
	const workflowName = isStaging ? "learn-mcp-step-21-staging-order-follow-up" : "learn-mcp-step-21-order-follow-up";
	const auth = isStaging ? STAGING_AUTH_DATABASE : AUTH_DATABASE;
	const hyperdrive = isStaging ? STAGING_HYPERDRIVE_CONFIGS : HYPERDRIVE_CONFIGS;
	const kvId = isStaging ? STAGING_SETTINGS_CACHE_ID : SETTINGS_CACHE_ID;
	const authUrl = isStaging
		? "https://learn-mcp-step-21-staging.ridanaaz.workers.dev"
		: "https://learn-mcp-step-21.ridanaaz.workers.dev";

	const WORKER_EXPORTS = {
		UserState: exports.durableObject({ storage: "sqlite" }),
		OrderFollowUp: exports.workflow({ name: workflowName }),
	};

	const WORKER_REFERENCE = defineWorker({
		name: workerName,
		compatibilityDate: "2026-12-13",
		entrypoint,
		exports: WORKER_EXPORTS,
	});
	const USER_STATE_WORKER = defineWorker({ name: workerName, compatibilityDate: "2026-12-13", entrypoint, exports: { UserState: WORKER_EXPORTS.UserState } });
	const ORDER_FOLLOW_UP_WORKER = defineWorker({ name: workerName, compatibilityDate: "2026-12-13", entrypoint, exports: { OrderFollowUp: WORKER_EXPORTS.OrderFollowUp } });

	return {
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
				BETTER_AUTH_URL: bindings.text(authUrl),
				DB: bindings.d1({
					name: auth.name,
					id: auth.id,
				}),
				HYPERDRIVE: bindings.hyperdrive({
					id: hyperdrive.HYPERDRIVE.id,
				}),
				HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
					id: hyperdrive.HYPERDRIVE_ENTERPRISE.id,
				}),
				SETTINGS_CACHE: bindings.kv({
					id: kvId,
				}),
				ORDER_FOLLOW_UP: bindings.workflow({
					name: workflowName,
					worker: ORDER_FOLLOW_UP_WORKER,
					exportName: "OrderFollowUp",
				}),
				USER_STATE: bindings.durableObject({
					worker: USER_STATE_WORKER,
					exportName: "UserState",
				}),
				READ_LIMIT: bindings.rateLimit({
					namespace: isStaging ? "2102" : "2101",
					simple: {
						limit: 120,
						period: 60,
					},
				}),
			},
			exports: WORKER_EXPORTS,
		},
	};
});
