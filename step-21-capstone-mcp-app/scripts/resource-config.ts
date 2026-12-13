/**
 * Resource names shared by the Cloudflare config and local Node scripts.
 *
 * Step 21's own D1 database and Hyperdrive configs (query caching off).
 * Deployed at https://learn-mcp-step-21.ridanaaz.workers.dev/mcp.
 */
export const WORKER_NAME = "learn-mcp-step-21";

export const AUTH_DATABASE = {
	name: "learn-mcp-step-21-auth",
	id: "6c4451d1-7b91-4932-8169-95dd6b1d969b",
} as const;

export const HYPERDRIVE_CONFIGS = {
	HYPERDRIVE: {
		name: WORKER_NAME,
		id: "c45f8d9db3114a77aa3cb1a076e1b7ff",
	},
	HYPERDRIVE_ENTERPRISE: {
		name: `${WORKER_NAME}-enterprise`,
		id: "862dcffdcb744b70a7f18159bea3f5a9",
	},
} as const;
