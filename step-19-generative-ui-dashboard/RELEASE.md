# Step 19: release checklist

Step 19 has local development resources and one production environment. It has
no staging Worker: `npm run deploy` publishes to Stockroom's production Worker.
Do not run it until the release checks pass and the maintainer has approved the
deployment.

| Environment | Worker | Business data | Auth data |
| --- | --- | --- | --- |
| dev | `wrangler dev` | Neon `step-19-dev` branches | local D1 |
| production | `learn-mcp-step-19` | Neon `step-19` branches | D1 `learn-mcp-step-19-auth` |

The shared and dedicated Neon projects, KV, queues, Durable Objects, Workflow,
rate-limit namespace and Hyperdrive configs are step 19's own. Do not point
this Worker at another step's resources.

## Before release

- [ ] Confirm `src/server.ts` has the intended server version and add an
  unreleased entry to this step's `CHANGELOG.md`.
- [ ] Confirm database changes are additive and migrations have been applied
  to the dev branches. A code rollback does not roll back a database migration.
- [ ] Run `npm run typecheck`, `bash scripts/check-architecture.sh`, and the
  full test suite from this step directory. The Neon integration tests need
  the two dev-branch URLs in the ignored local `.env`.
- [ ] Run the 20 prompts in `evals/dashboard-manual-pass.md` as separate,
  read-only chats in claude.ai and ChatGPT. A prompt passes
  only when the expected tool is chosen and its widget renders. Record misses;
  never mark an unrun client as passed.
- [ ] Check the worker URL, D1 migrations, production Neon branches and
  production secrets. Do not paste credentials into chat or commit them.
- [ ] Review the diff and scan the exact files to be released for secrets.

## Release

There is no staging environment. A production deploy is a public release, not
a dry run. After explicit maintainer approval, apply any reviewed D1 and Neon
migrations, confirm `BETTER_AUTH_SECRET` and `CONFIRM_STATE_KEY` are set as
Worker secrets, then run `npm run deploy`. Never put secret values in
`wrangler.jsonc`, a command argument, or a committed file.

After deployment, run `bash scripts/live-check.sh <production-worker-url>`
against the production Worker and repeat the manual client checks that cover
the changed behavior.
Record the live `/mcp` URL, Worker version ID, test results and client results
in `NOTES.md`. Clients may need to reconnect to load changed tool descriptions
or UI resources.

## Roll back

If the live check or a client smoke test fails, stop further rollout. Inspect
`npx wrangler deployments list` and, with maintainer approval, roll back to the
last known-good Worker version:

```powershell
npx wrangler rollback <previous-version-id> --message "rollback: <reason>"
```

Rollback changes code and bindings, not database migrations, queued messages
or data already written. Keep schema changes backward-compatible with the
previous Worker version.

## After release

Watch Worker errors, failed tool calls, database errors, latency, queue and
Workflow failures, and sign-in errors in Cloudflare Observability. Investigate
new failures before continuing. Update `CHANGELOG.md` with the release date and
Worker version ID only after the production deployment has succeeded.
