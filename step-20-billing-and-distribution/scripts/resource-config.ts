/** Resource names shared by the Cloudflare config and local Node scripts. */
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
