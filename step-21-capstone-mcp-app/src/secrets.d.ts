/**
 * Secrets are set with `cf workers secrets update` (and .dev.vars locally),
 * never in cloudflare.config.ts, so generated cf types only learn about them
 * from a local, git-ignored .dev.vars. Declaring them here keeps a fresh clone type-checking
 * (step 9's fresh-clone check found this; step 8 had the same gap).
 */
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    /** Step 16: the HMAC key that seals confirmations (src/confirm.ts), at least 32 bytes. */
    CONFIRM_STATE_KEY: string;
  }
}
// The generated cf types have both a global Env and Cloudflare.Env; code uses each.
interface Env {
  BETTER_AUTH_SECRET: string;
  CONFIRM_STATE_KEY: string;
}
