# Step 21: release

On 23 December 2026 the two Workers were renamed from `learn-mcp-step-21` and `learn-mcp-step-21-staging` to `learn-mcp` and `learn-mcp-staging`, and redeployed. Their data and secrets stayed. The addresses below are the current ones; entries dated 13 December were served under the old names at the time.

Deployed 13 Dec 2026: https://learn-mcp.ridanaaz.workers.dev/mcp (version `5c17d354-384c-4525-a0c4-d56a121c15ab`). `/mcp` answers 401 until someone signs in, which is the right challenge. The Hyperdrive ids are step 21's own, caching off. Shared is `learn-mcp-step-21` (`c45f8d9db3114a77aa3cb1a076e1b7ff`) on branch `step-21`. Enterprise is `learn-mcp-step-21-enterprise` (`862dcffdcb744b70a7f18159bea3f5a9`) on `step-21-live`. `BETTER_AUTH_SECRET` and `CONFIRM_STATE_KEY` are set on the production Worker. Their values are not in git.

Staging deployed 13 Dec 2026: https://learn-mcp-staging.ridanaaz.workers.dev/mcp (version `f0b82d8a-5f7d-4660-9e18-d943e1907c02`). `/mcp` answers 401, OAuth metadata and `/sign-in` answer 200. `BETTER_AUTH_SECRET` and `CONFIRM_STATE_KEY` are set on the staging Worker as different values from production.

Staging and production must not share a Worker, a D1 database, a KV namespace, a Hyperdrive config or a Neon branch. Renaming the Worker and reusing step 20's resources does not count.

| Environment | Worker | Business data | Auth data |
| --- | --- | --- | --- |
| dev | `cf dev` | Neon dev branches in `.env` | local D1 |
| staging | `learn-mcp-staging` at https://learn-mcp-staging.ridanaaz.workers.dev/mcp | shared and enterprise `step-21-staging` branches, Hyperdrive `learn-mcp-step-21-staging` and `-staging-enterprise` | D1 `learn-mcp-step-21-staging-auth` |
| production | `learn-mcp` at https://learn-mcp.ridanaaz.workers.dev/mcp | shared branch `step-21`, enterprise branch `step-21-live`, each with its own Hyperdrive | D1 `learn-mcp-step-21-auth` |

## Before a release

- [x] Hyperdrive ids in `scripts/resource-config.ts` are step 21's own. D1 and KV already were.
- [x] Staging is its own Worker, D1 (`learn-mcp-step-21-staging-auth`), KV (`learn-mcp-step-21-staging-settings`), Hyperdrive (`f92b55c90a1f427b81ca52655310b718` and `a529fe846dcc4aa3a491019096ee03c6`), Workflow and rate-limit namespace `2102`. Two graded step-18 staging Hyperdrive configs were deleted to stay on the account's 10-config limit.
- [x] Staging Neon branches `step-21-staging` are on 0001–0006. Production is already on 0001–0006 (shared branch `step-21` and enterprise branch `step-21-live`). Dev stays on `step-21-dev`. A code rollback does not undo a migration.
- [ ] `npm run typecheck`, `bash scripts/check-architecture.sh`, and the test suite, from this folder.
- [x] The manual eval pass in `evals/manual-pass.md` is filled in for claude.ai, Claude Desktop and ChatGPT (25/25, 14 Dec 2026). A blank cell is not a pass.

## Rollback

Deploy the previous Worker version from the Cloudflare dashboard (the last good deployment). That restores code only. If a migration has already run, write a new migration to fix the schema. Do not edit a migration that has been applied.

Secrets (`BETTER_AUTH_SECRET`, `CONFIRM_STATE_KEY`) stay Worker secrets. They are not in git. Rotating them is in `SECURITY.md`.
