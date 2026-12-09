# Step 18 notes: Deploying and testing

**Live (production):** https://learn-mcp-step-18.ridanaaz.workers.dev/mcp
**Staging:** https://learn-mcp-step-18-staging.ridanaaz.workers.dev/mcp (fictional data only)

## Deploy details (9 Dec 2026)

- A **third** free Cloudflare account ("Rida Naz 2", workers.dev subdomain
  `ridanaaz`): the second account (steps 14 to 17) had 8 of the free plan's
  10 Hyperdrive configs, and staging plus production need 4 of their own.
  Steps 01 to 17 stay live on the first two accounts.
- Three environments that share nothing (wrangler.jsonc, RELEASE.md):

  | | dev | staging | production |
  | --- | --- | --- | --- |
  | Worker | `wrangler dev` | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
  | D1 | local | `learn-mcp-step-18-staging-auth` (no real users) | `learn-mcp-step-18-auth` (the 3 companies, copied from step 17) |
  | Neon (both projects) | `step-18-dev` | `step-18-staging` (demo company only) | `step-18` (from live `step-17`) |
  | Hyperdrive (caching off) | none (local string) | `learn-mcp-step-18-staging`, `-staging-enterprise` | `learn-mcp-step-18`, `-enterprise` |
  | Queues, Workflow, KV, rate limit | local | own `-staging-` names, namespace 1802 | own names, namespace 1801 |
  | Secrets | `.dev.vars` | own `BETTER_AUTH_SECRET`, `CONFIRM_STATE_KEY` | own, different |

- Staging's Neon branches were made from `step-17-dev`, which held copies of
  real companies' rows. Before the first deploy I deleted every row that is not
  the fictional `demo` company (about 2,800 orders on shared, 440 on
  enterprise, with their policies, imports, reports, events and audit rows),
  with a script that refused any host but the two staging endpoints.
- First deploys by hand: staging version `9f182676` (live `2fa50d1a` after its
  secrets), production `6cdc8d2e` (live `81530c86` after its secrets). Both
  pass `scripts/live-check.sh` (7/7: 401 with `WWW-Authenticate`, both
  metadata documents, CIMD, `/sign-in`). Staging's 4 queues are consumed only
  by the staging Worker; each environment has its own Workflow.
- Custom domain: **not done** (I own no domain). Production stays on
  workers.dev; a custom domain would be a `routes` entry with
  `custom_domain: true` in the production block, and clients would reconnect
  because a token names the server's URL.

## Practice release and rollback (9 Dec 2026, production)

| Time (UTC) | Action | Result |
| --- | --- | --- |
| 10:51 | Production serving `81530c86` at 100% | |
| 10:52 | `wrangler versions upload` (same code): version `107985b8` | |
| 10:52 | `wrangler versions deploy 107985b8@10% 81530c86@90%` | live check passed |
| 10:52 | `wrangler versions deploy 107985b8@100%` | live check passed |
| 10:53 | `wrangler rollback 81530c86 --message "practice rollback drill"` | back at 100% in **10 s**, live check passed |

Production is on `81530c86` again.

## Tests

Full suite alone, dev databases connected (`step-18-dev`): **515/515, 29 files,
513 s** (9 Dec). It took five runs to get there, and the failures were two
different problems:

| Run | Result | Cause |
| --- | --- | --- |
| 1 | 513/514 | a real bug: events sorted as text (below) |
| 2 | 512/514 | two tests stalled for 30 s: my router's DNS failing on Neon hosts |
| 3 | 421 passed, 93 skipped | DNS: two whole test files could not resolve Neon (Windows errors 11001/11002) |
| 4 | 513/514 | the event bug again; a diagnostic printed the outbox and showed the text order |
| 5 | **515/515** | Wi-Fi DNS switched to 1.1.1.1 / 8.8.8.8, bug fixed with a test |

- **The event-order bug.** `src/outbox.ts` selected `seq::text AS seq` and sorted
  with `ORDER BY seq`, which Postgres reads as the text output column, so seq 98
  sorted after 106. `list_recent_events` showed an older order as the newest,
  and an `events/poll` page could skip an event below a digit boundary. Fixed
  with `ORDER BY event_outbox.seq`; the new test uses 10- and 11-digit seq
  values and fails on the old query. Steps 15 to 17 have the same code: written
  there as a known gap.
- **The DNS stalls** were my machine, not the code: GitHub's runners and the
  deployed Worker never use my router.

<!-- TODO (Rida): What I built, Choices and why, client testing (TEST-PLAN.md results),
     CI/CD run links, Who did what, defence link, Reflection: in my own words. -->
