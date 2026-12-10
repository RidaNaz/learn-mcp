**Live (production):** https://learn-mcp-step-19.ridanaaz.workers.dev/mcp

## Deployment

- Deployed on 10 Dec 2026 to the Step 19 production Worker. There is no
  staging environment.
- Server version: `19.0.0`.
- Initial Worker version: `afe811d6-a3bd-4c48-82e5-1f28f230062e`.
- Active Worker version after setting secrets:
  `cffd2e7d-d8ad-4f6a-aba8-7711249a4aeb` (100%).
- `BETTER_AUTH_SECRET` and `CONFIRM_STATE_KEY` are set as Worker secrets. Their
  values are not recorded here.
- Wrangler confirmed that the production D1 database had no migrations to
  apply. The deployment handoff said the Step 19 Neon migrations were already
  current; no production Neon migration was run.
- Created the four Step 19 queues: order imports, order-imports dead letter,
  events, and events dead letter. They use the step-specific names in
  `wrangler.jsonc`.

## What I built

- Added KPI cards for the sales overview and personal workspace status.
- Added a sales-forecast chart with clearly marked projected months.
- Added a typed data-table view for fixed business questions.
- Added 20 read-only dashboard evaluation prompts, each with its expected tool
  and widget.

The dashboard uses a small set of approved widgets selected by intent. The
forecast is a straight-line projection, not a promise, and the tools retain
text responses for clients that do not render MCP Apps.

## Checks

- Type-check: passed.
- Dashboard unit tests: 9/9 passed.
- Cross-tenant tests: 38/38 passed.
- Full suite: 533/533 tests passed across 30 files.
- Architecture checks: 5/5 passed.
- Retrieval check: no drop against baseline; 9/10 relevant queries found and
  2/2 abstentions correct.
- Production live check: 7/7 passed, including the unauthenticated `/mcp`
  challenge, OAuth metadata and sign-in page.
- `npm run deploy -- --dry-run` completed before the production deploy.

## Client evaluation

All 20 prompts were run in separate fresh conversations in both clients.
Each expected tool and widget was observed in claude.ai and ChatGPT. The
deployed server code did not change for these evaluations. Prompt 3's revised
wording selected KPI cards, and prompts 5–6 used January–October 2026 because
the original 2025 period lacked sufficient sales history. Prompts 12–17
returned the expected data tables, including the 12 complete months from
December 2025 through November 2026 for prompt 17. Prompt 15 correctly
returned no inactive customers for the queried period. Prompts 18–20 were
tested as Hurriya; both clients returned the expected orders and workspace
status widgets.

| Client | Result | Screenshot |
| --- | --- | --- |
| claude.ai | 20/20 expected tools and widgets observed in fresh conversations | `claude.png` (workspace-status KPI cards) |
| ChatGPT | 20/20 expected tools and widgets observed in fresh conversations | `chatgpt.png` (City Mart orders table) |

Record results in `evals/dashboard-manual-pass.md`. The saved screenshots show
different intents producing different widgets in the two clients.

## Carry-forward check

Step 19 keeps its own Worker, D1, KV, Hyperdrive configs, queues and Neon
branches. The Step 19 code was pushed to my fork on branch `step-19`
(`10dc9f6`). The pre-existing Step 18 CI workflow change was not included and
remains uncommitted in the worktree.

The Step 19 CI workflow is included, but its database job still needs isolated
`step-19-ci` branches in both Neon projects and the matching GitHub secrets.
The production `/mcp` endpoint is protected, and all 20 prompts have been
tested in fresh conversations in both clients.

## Reflection

- What I learned: I learned to check tool selection, data range and widget
  rendering separately. A useful MCP dashboard needs a clear intent-to-tool
  match, an appropriate data window and a widget that works in each client.
- What was hard and how I got past it: The hardest part was distinguishing
  prompt and data issues from server problems. The first KPI wording led
  ChatGPT to choose a chart, and the original 2025 forecast range did not have
  enough sales history. I made the KPI intent clearer, changed the forecast
  dates to a period with data, confirmed the MCP connection and tested all 20
  prompts in fresh conversations in both clients.
- What I will learn next on my own: I will build on this dashboard in Step 20
  by adding test-mode billing and per-company usage limits, then check that
  each billing action stays scoped to the right tenant.
