# Step 21: release

Deployed 13 Dec 2026: https://learn-mcp-step-21.ridanaaz.workers.dev/mcp (version `5c17d354-384c-4525-a0c4-d56a121c15ab`). `/mcp` answers 401 until someone signs in, which is the right challenge. The Hyperdrive ids are step 21's own, caching off. Shared is `learn-mcp-step-21` (`c45f8d9db3114a77aa3cb1a076e1b7ff`) on branch `step-21`. Enterprise is `learn-mcp-step-21-enterprise` (`862dcffdcb744b70a7f18159bea3f5a9`) on `step-21-live`. `BETTER_AUTH_SECRET` and `CONFIRM_STATE_KEY` are set on the Worker. Their values are not in git.

Staging and production must not share a Worker, a D1 database, a KV namespace, a Hyperdrive config or a Neon branch. Renaming the Worker and reusing step 20's resources does not count.

| Environment | Worker | Business data | Auth data |
| --- | --- | --- | --- |
| dev | `cf dev` | Neon dev branches in `.env` | local D1 |
| staging | `learn-mcp-step-21-staging` (not created yet) | a `step-21-staging` Neon branch, its own Hyperdrive | its own D1 |
| production | `learn-mcp-step-21` at https://learn-mcp-step-21.ridanaaz.workers.dev/mcp | shared branch `step-21`, enterprise branch `step-21-live`, each with its own Hyperdrive | D1 `learn-mcp-step-21-auth` |

## Before a release

- [x] Hyperdrive ids in `scripts/resource-config.ts` are step 21's own. D1 and KV already were.
- [ ] Create the staging Worker, D1, KV, Hyperdrive and Neon branch as their own resources. Production gets a different set.
- [ ] Apply migrations on staging when it exists. Production is already on 0001–0006 (shared branch `step-21` and enterprise branch `step-21-live`). Dev stays on `step-21-dev`. A code rollback does not undo a migration.
- [ ] `npm run typecheck`, `bash scripts/check-architecture.sh`, and the test suite, from this folder.
- [ ] The manual eval pass in `evals/manual-pass.md` is filled in for claude.ai, Claude Desktop and ChatGPT. A blank cell is not a pass.

## Rollback

Deploy the previous Worker version from the Cloudflare dashboard (the last good deployment). That restores code only. If a migration has already run, write a new migration to fix the schema. Do not edit a migration that has been applied.

Secrets (`BETTER_AUTH_SECRET`, `CONFIRM_STATE_KEY`) stay Worker secrets. They are not in git. Rotating them is in `SECURITY.md`.
