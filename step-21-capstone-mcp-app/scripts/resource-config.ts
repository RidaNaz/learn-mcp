/**
 * Resource names shared by the Cloudflare config and local Node scripts.
 *
 * Production is deployed at https://learn-mcp.ridanaaz.workers.dev/mcp.
 * Staging is a second Worker with its own D1, KV, Hyperdrive and Neon branches.
 */
export const WORKER_NAME = "learn-mcp";
export const STAGING_WORKER_NAME = `${WORKER_NAME}-staging`;

export const AUTH_DATABASE = {
	name: "learn-mcp-step-21-auth",
	id: "6c4451d1-7b91-4932-8169-95dd6b1d969b",
} as const;

export const STAGING_AUTH_DATABASE = {
	name: "learn-mcp-step-21-staging-auth",
	id: "f3c8a59e-d23c-4641-b7a3-16ec62d0b33a",
} as const;

export const SETTINGS_CACHE_ID = "d5d51180194d4ad58089a8e2d6432798";
export const STAGING_SETTINGS_CACHE_ID = "53132906fd784151b02d110fe82116cf";

export const HYPERDRIVE_CONFIGS = {
	HYPERDRIVE: {
		name: "learn-mcp-step-21",
		id: "c45f8d9db3114a77aa3cb1a076e1b7ff",
	},
	HYPERDRIVE_ENTERPRISE: {
		name: "learn-mcp-step-21-enterprise",
		id: "862dcffdcb744b70a7f18159bea3f5a9",
	},
} as const;

export const STAGING_HYPERDRIVE_CONFIGS = {
	HYPERDRIVE: {
		name: "learn-mcp-step-21-staging",
		id: "f92b55c90a1f427b81ca52655310b718",
	},
	HYPERDRIVE_ENTERPRISE: {
		name: "learn-mcp-step-21-staging-enterprise",
		id: "a529fe846dcc4aa3a491019096ee03c6",
	},
} as const;
