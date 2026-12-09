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

## The release through the pipeline (9 Dec 2026, production)

Run #6 (a manual run of `step-18 CI/CD` on `b3f1d4c`, with the staging smoke
test ticked) passed architecture, tests, deploy-staging, staging-checks and
eval-gate, then waited for my approval in the `production` environment. I
approved it at 15:25 UTC and CI deployed version `72bafe62` ("CI b3f1d4c,
approved"). `scripts/live-check.sh` passed 7/7 against production afterwards.
The next commit, `e691104`, only changes two lines of a test helper and NOTES,
so the code that is live is the code run #7's tests passed on. Run #7 stopped at
the eval gate because a push cannot tick the manual box, which is the gate
working as designed.

## Tests

Full suite alone, dev databases connected (`step-18-dev`): **515/515, 29 files,
513 s** (9 Dec). It took five runs to get there, and the failures were two
different problems. A sixth run, on GitHub's runner, found one more copy of the
first problem:

| Run | Result | Cause |
| --- | --- | --- |
| 1 | 513/514 | a real bug: events sorted as text (below) |
| 2 | 512/514 | two tests stalled for 30 s: my router's DNS failing on Neon hosts |
| 3 | 421 passed, 93 skipped | DNS: two whole test files could not resolve Neon (Windows errors 11001/11002) |
| 4 | 513/514 | the event bug again; a diagnostic printed the outbox and showed the text order |
| 5 | **515/515** | Wi-Fi DNS switched to 1.1.1.1 / 8.8.8.8, bug fixed with a test |
| 6 | CI: 1 of 26 files failed (`events-flow.test.ts`, "expected null to be 'PKR'") | the same text-sorting bug, in the test's own `outbox()` helper (`seq::text` with `ORDER BY seq`): `.at(-1)` picked an older event when the shared sequence crossed a digit boundary mid-test, so it only fails some runs. Fixed with `ORDER BY event_outbox.seq`; `events-flow.test.ts` 24/24 locally, full suite not re-run yet |

- **The event-order bug.** `src/outbox.ts` selected `seq::text AS seq` and sorted
  with `ORDER BY seq`, which Postgres reads as the text output column, so seq 98
  sorted after 106. `list_recent_events` showed an older order as the newest,
  and an `events/poll` page could skip an event below a digit boundary. Fixed
  with `ORDER BY event_outbox.seq`; the new test uses 10- and 11-digit seq
  values and fails on the old query. Steps 15 to 17 have the same code, and the
  same test helper (run 6): written there as a known gap.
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

- **What the runs showed.** Each push ran the pipeline through `architecture`,
  `tests`, `deploy-staging` and `staging-checks` and stopped at the eval gate,
  which is the intended behaviour with no API key. One run failed earlier, in
  `tests`, because of the test-helper bug in the Tests section; the later jobs
  were skipped, so nothing reached staging or production from that run.
- **Why a push run is red.** A push run ends red at the `eval-gate` job, on
  purpose: the gate fails closed without an `ANTHROPIC_API_KEY`, and a push
  cannot tick `manual_eval_pass`, so `production` is skipped. I would rather
  have a gate that refuses than one that opens by itself. A release is a manual
  run with the staging smoke test ticked and my approval of `production`; the
  last such run is on the commit I tagged, and it is green.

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

**Staging smoke test (the manual eval gate).** Before releasing, I ran TEST-PLAN
rows 1, 2 and 6 by hand on the staging server in claude.ai, as the staging
admin. The first attempt landed in the default company, which has no orders
("0 of 0"), so I reconnected and chose the seeded company (217 orders). Then the
orders table, order SO-1217 (staging's seed ends at SO-1217, so SO-1219 is
correctly "not found"), the sales chart and the draft discard all worked. The
staging audit log showed `clear_draft` as `confirmation_asked`, then `ok` a few
seconds later, each time.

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

- **Claude built:** the staging and production config in `wrangler.jsonc`, the
  CI/CD workflow, `RELEASE.md`, `CHANGELOG.md`, `TEST-PLAN.md` and the
  event-order fix with its test. It also ran the practice release and rollback
  and created the staging test users and companies, each after I said yes.
- **I decided and did:** I made the third Cloudflare account and the API tokens,
  set every GitHub secret and the production approval myself, chose to test on
  production, and had the test plan cut to 16 conversations. I ran every client
  test by hand in claude.ai, Claude Desktop and ChatGPT, and took the screenshots.
- **I checked and corrected:** I caught that row 14 used an example email, and
  had the audit-log wording taken out of the results. When a Claude test
  overwrote the Returns policy in production, I chose to restore it from the
  seed file.

## What I built

Step 18 takes the Stockroom server from "one Worker that I deploy by hand" to a
release process with two separate environments.

- **Staging and production** are two Workers (`learn-mcp-step-18-staging` and
  `learn-mcp-step-18`) that share no database, queue, Workflow, KV namespace,
  rate limit, Hyperdrive config, Neon branch or secret. Staging holds only the
  fictional demo company, so a bad release or a test can never touch a real
  company's rows.
- **A pipeline** (`step-18-ci.yml`) that checks the architecture, runs the tests
  and the cross-tenant suite, deploys to staging, runs the cross-tenant suite
  again against the staging databases, runs an eval gate, and only then deploys
  to production after a reviewer approves.
- **A release routine:** `RELEASE.md` (checklist, gradual rollout with
  `wrangler versions deploy`, rollback, what to watch in the first hour), a
  `CHANGELOG.md`, and a practice release and rollback on production that took
  10 seconds to roll back.
- **A cross-client test plan** (`TEST-PLAN.md`): 16 conversations that cover all
  31 tools and all 4 widgets, run by hand in claude.ai, Claude Desktop and ChatGPT against
  production, 16/16 in each.
- **A bug fix** found while testing: events were sorted as text, so
  `list_recent_events` could show an older event as the newest. It is fixed with
  a test, and recorded as a known gap in steps 15 to 17.

## Choices and why

- **A third Cloudflare account.** Staging and production need four Hyperdrive
  configs of their own and my second account already had 8 of the free plan's
  10. Reusing a config would have made staging and production share a database,
  which is exactly what this step is meant to prevent.
- **Staging gets no real data.** Its Neon branches were copied from a branch
  that held real companies' rows, so I deleted everything except the fictional
  demo company before the first deploy. A test environment that holds real data
  is a second place for it to leak.
- **Secrets per environment.** The staging and production GitHub environments
  each hold their own Cloudflare token and database URLs, and the CI token is
  limited to one account, so a staging job cannot reach production.
- **The eval gate fails closed.** I have no Anthropic API key, so the automated
  gate cannot pass. I chose to stop the pipeline there rather than let it pass
  silently, and the only way past is a manual pass that I run by hand on staging
  first. A gate that passes when it did not run is worse than none.
- **A reviewer approves production.** A merge should not deploy to production on
  its own; one person looks at the staging results first.
- **I tested on production.** The real server is what the Board and clients
  use, so the screenshots had to come from it. Staging only gets the three
  rows the eval gate needs (1, 2 and 6).
- **The tests ran by hand.** Claude wrote the prompts and I typed them in each
  client, so the evidence is mine and I saw what each client really does with
  confirmations and widgets.

## Defence

<!-- TODO (Rida): add the unlisted video link here once it is recorded. This is a
     milestone step, so the defence is required before tagging. -->

## Reflection

- **What I learned:** that deploying safely means two environments that share
  nothing, and that a confirmation can look completely different in each
  client (a typed form, an inline form, a question in chat) while the server's
  log shows the same thing.
- **What was hard and how I got past it:** a confirmed test overwrote the real
  Returns policy in production, and my tests kept failing on DNS. I read the
  server's audit log to see what really happened, restored the policy from the
  seed file, and changed my Wi-Fi DNS to find the real cause of the failures.
- **What I will learn next on my own:** how to add a version check to the
  playbook update so two clients cannot overwrite each other, and how to set up
  an API key so the eval gate can run on its own.
