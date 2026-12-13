/**
 * Resource names shared by the Cloudflare config and local Node scripts.
 *
 * Step 21's own D1 database. The Hyperdrive ids below are still step 20's
 * until step 21's configs are created: replace them BEFORE any deploy.
 */
export const WORKER_NAME = "learn-mcp-step-21";

export const AUTH_DATABASE = {
	name: "learn-mcp-step-21-auth",
	id: "6c4451d1-7b91-4932-8169-95dd6b1d969b",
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
