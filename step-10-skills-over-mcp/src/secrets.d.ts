/**
 * Secrets are set with `wrangler secret put` (and .dev.vars locally), never in
 * wrangler.jsonc, so `wrangler types` only learns about them from a local,
 * git-ignored .dev.vars. Declaring them here keeps a fresh clone type-checking
 * (step 9's fresh-clone check found this; step 8 had the same gap).
 */
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
  }
}
// The generated file has both a global Env and Cloudflare.Env; code uses each.
interface Env {
  BETTER_AUTH_SECRET: string;
}
