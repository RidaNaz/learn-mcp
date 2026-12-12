/**
 * Bundling workaround, imported FIRST in index.ts.
 *
 * Better Auth's OAuth provider loads one of its chunks with a dynamic
 * `import()`. That makes esbuild (which the Cloudflare Vite plugin uses) wrap Zod in a lazy
 * initialiser, while the MCP SDK's schema module still uses Zod at load
 * time, before anything has called that initialiser. The Worker then fails
 * to start with "ZodLazy is not a constructor".
 *
 * Importing and touching Zod here, as the very first module, makes esbuild
 * run Zod's initialiser before the MCP SDK's code. Remove this file if a
 * future esbuild or Better Auth release no longer needs it (check that
 * `npm run dev` still starts).
 */
import { z } from "zod";

export const zodReady: boolean = typeof z.object === "function";
