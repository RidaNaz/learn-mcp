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


## CI/CD (`.github/workflows/step-18-ci.yml`)

Jobs, in order: **architecture** (`scripts/check-architecture.sh`), **tests**
(typecheck, the full suite, the cross-tenant suite as its own step, the
retrieval question set), **deploy-staging** (migrations, then deploy),
**staging-checks** (live checks, then the cross-tenant suite against the
staging databases), **eval-gate** and **production** (needs a required
reviewer's approval in the `production` GitHub environment).

- **Secrets are per environment.** The `staging` and `production` environments
  each hold their own `CLOUDFLARE_API_TOKEN` and Neon owner URLs, so a staging
  job cannot reach production. The CI token is scoped to the one Cloudflare
  account that holds step 18; the Workers AI token on my machine is a separate,
  read-only token.
- **The eval gate fails closed.** It calls the Claude API through the MCP
  connector against staging and needs `ANTHROPIC_API_KEY`. I have no API key,
  so the gate cannot pass by itself: the run stops there and production never
  deploys. The only way past it is `workflow_dispatch` with `manual_eval_pass`
  ticked, which I do only after running TEST-PLAN rows 1, 2 and 6 on staging by
  hand. [Run that stopped at the gate](https://github.com/RidaNaz/learn-mcp/actions/runs/48292292580).
- Release steps, rollback and what to watch afterwards are in `RELEASE.md`;
  the version history is in `CHANGELOG.md`.

## How to run

From `step-18-deploy-and-test/`:

1. `npm ci`
2. `npm run typecheck` (builds the widgets and skills first, then `wrangler types && tsc`)
3. `npm test` (needs `.env` with the dev Neon owner URLs, `npm run db:app-url` once)
4. `npm run dev` for the local Worker, with `.dev.vars` made from `.dev.vars.example`
5. `npm run deploy:staging`, then `bash scripts/live-check.sh <staging-url>`
6. `npm run deploy:production` only after the pipeline's approval, or by hand for a practice release

Database and data scripts have a `:staging` and `:prod` form (`db:migrate`,
`db:seed`, `embed`), each reading its own git-ignored env file.

## Client testing

I ran the 16 conversations in `TEST-PLAN.md` by hand against **production** in
claude.ai, Claude Desktop and ChatGPT: **16/16 in each client** (the table in
that file has every prompt, the tools and widgets it should show, and the
result per client). The screenshots are the cross-company check, row 16, with
the same two prompts in each client:

| Screenshot | Client | User and company | Question | What it shows |
| --- | --- | --- | --- | --- |
| `claude.png` | claude.ai | Minahil, dedicated company | "Can I give a new customer 15% off their first order?" then "Pull up order SO-1219." | The 5% cap (Discounts rule 1) and the 8% bulk rule, and her own SO-1219 (Al-Noor General Store, PKR 6,200) |
| `chatgpt.png` | ChatGPT | Minahil | the same two | The same 5% answer with its policy reference, and Al-Noor's SO-1219 |
| `claude-desktop.png` | Claude Desktop | Minahil | the same two | The same answers, plus her own `company-playbook` skill loaded |

Rida's shared company caps new customers at 10% and her SO-1219 is City Mart
(PKR 6,075), so the two companies give different answers to the same question.

**What I learned from the clients**

- A confirmation looks different in each client: claude.ai shows a form where I
  type `CLEAR`, Claude Desktop shows an inline form, and ChatGPT asks in chat
  (the two-call fallback). The server's audit log recorded each as asked, then
  confirmed, so all three worked.
- The model never sees the form. After I confirmed in Desktop, Claude said the
  server "skipped its confirmation", which was wrong.
- A confirmed overwrite is still an overwrite. Claude reused the policy id
  `returns` for a test document and my confirmation replaced the real policy.
  I restored it from `policies/company-a/returns.md` with `npm run embed:prod`.
- Claude Desktop labels widgets "Unverified" and cannot switch company from the
  chat, which is why there is no switch-company tool.
- Only claude.ai needed a nudge to pick the Stockroom connector on a first prompt.

## Carry-forward check

Checked in step 18, with tests:

- Forced RLS, the `app_rw` role and the tenant module: `test/tenant.test.ts`,
  `test/isolation.test.ts`, `test/tenancy/`.
- The cross-tenant suite, as its own CI step, also run against staging before
  production.
- The retrieval question set in CI (`npm run eval:retrieval -- --test --check`).
- Server-side confirmation for all 4 `destructiveHint: true` tools
  (`clear_draft`, `add_policy_document`, `update_company_playbook`,
  `remove_member`): each calls `confirmed(...)` with the sealed `requestState`
  (key `CONFIRM_STATE_KEY`, a Wrangler secret): `test/confirm.test.ts`.
- The architecture check (`ARCHITECTURE.md`, `scripts/check-architecture.sh`) in CI.
- Background authority re-checks (steps 12 to 16): unchanged, covered by
  `test/imports.test.ts`, `test/reports.test.ts`, `test/events-flow.test.ts`
  and `test/tasks.test.ts`.
- TypeScript 7.0.2, no `nodejs_compat`.

## Known gaps

- **Concurrent clients share one draft and one playbook.** Drafts and the
  playbook are per user, so the same user in two clients edits the same one.
  `update_company_playbook` has no base-version input, so a stale edit can
  overwrite a newer one (a confirmation protects against accidents, not races).
- **No tool revokes an invitation.** `invite_member` makes a one-time link;
  inviting the same email again replaces it, but an unused link cannot be cancelled.
- **No tool deletes a policy document**, so test documents stay (`sample-returns`,
  `deliveries`, `basic-sales-policy` in my company).
- **`scripts/tenant-tier.ts` has no `--env` flag**, so it would act on production.
  I set the staging test companies with a scoped D1 update instead.
- **No custom domain and no API key for the automated eval gate** (above).
- The event-order bug is also in steps 15 to 17 (noted in their NOTES).

## Who did what

<!-- TODO (Rida): in my own words. Facts to use: Claude wrote the staging and
     production config, the pipeline, RELEASE.md, TEST-PLAN.md and the
     event-order fix; I created the Cloudflare account and tokens, set the GitHub
     secrets and approvals, ran every client test by hand, and decided to test
     on production, to shorten the test plan to 16 conversations, and what to
     restore after the Returns overwrite. -->

## What I built

<!-- TODO (Rida): in my own words. -->

## Choices and why

<!-- TODO (Rida): in my own words (for example: why a third account, why staging
     and production share nothing, why the eval gate fails closed, why production
     needs an approval, why I tested on production). -->

## Defence

<!-- TODO (Rida): unlisted video link (milestone step). -->

## Reflection

<!-- TODO (Rida): three lines, written without AI: what I learned; what was hard
     and how I got past it; what I will learn next on my own. -->
