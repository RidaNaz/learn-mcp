/** Resource names shared by the Cloudflare config and local Node scripts. */
export const WORKER_NAME = "learn-mcp-step-20";

export const AUTH_DATABASE = {
	name: "learn-mcp-step-20-auth",
	id: "2dfdb715-02ec-44b1-8e02-073900d8bb59",
} as const;

export const HYPERDRIVE_CONFIGS = {
	HYPERDRIVE: {
		name: WORKER_NAME,
		id: "910c22a658d847fe9a71d47f606d731c",
	},
	HYPERDRIVE_ENTERPRISE: {
		name: `${WORKER_NAME}-enterprise`,
		id: "fdbc0bfcc9984617bf2453ff15348ee4",
	},
} as const;
