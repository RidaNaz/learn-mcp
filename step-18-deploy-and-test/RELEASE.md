# Step 18: release checklist

How a change reaches Stockroom's customers, and how to undo it. The pipeline
is `.github/workflows/step-18-ci.yml`; this file is the part a person does.

| Environment | Worker | Data | Who uses it |
| --- | --- | --- | --- |
| dev | `wrangler dev` (local) | Neon `step-18-dev` | me, and the tests |
| staging | `learn-mcp-step-18-staging` | Neon `step-18-staging`: the fictional demo company and `example.test` users only | me, before approving |
| production | `learn-mcp-step-18` | Neon `step-18`, D1 with the real companies | Stockroom's customers |

Nothing is shared between staging and production: not a database, a queue, a
Workflow, a KV namespace, a Hyperdrive config or a secret (wrangler.jsonc).

## 1. Before you merge

- [ ] **Version.** Bump `version` in `src/server.ts` (`new McpServer`):
  - patch (18.0.1): a fix, nothing a client sees changes;
  - minor (18.1.0): something added (a tool, an optional argument, a field);
  - major (19.0.0): something a client relies on changes or goes (a tool
    renamed or removed, a required argument, a result field renamed).
- [ ] **Breaking change?** Don't rename or remove in one release. Add the new
  name next to the old one, say so in the changelog, and remove the old one in
  a later major release. Saved prompts and other people's code read the old name.
- [ ] **Migrations are additive.** A new column or table only; never drop or
  rename in the same release that stops using it. A rollback (section 4)
  returns the *code*, not the database, so the old code must still work on
  the new schema.
- [ ] **CHANGELOG.md**: a new entry at the top: version, date, what's new,
  fixed and changed, and whether clients must do anything.
- [ ] Locally: `npx tsc`, `bash scripts/check-architecture.sh`, and the tests
  you touched. CI runs the full suite.

## 2. The pipeline (automatic, after the push to main)

1. **tests**: architecture, typecheck, the full suite and the cross-tenant
   suite on the `step-18-ci` branches, and the retrieval question set.
2. **deploy-staging**: staging migrations (Neon and D1), then the deploy.
3. **staging-checks**: `scripts/live-check.sh` on staging, then the
   **cross-tenant suite against the staging databases**.
4. **eval-gate**: the step 17 eval script against staging, through the Claude
   API's MCP connector, failing below `evals/gate.json` (90%).
   - **No API key (my case now):** the gate fails closed. I run TEST-PLAN.md
     rows 1, 2 and 6 (and the eval prompts in `evals/manual-pass.md` when tools or
     descriptions changed) against staging in claude.ai and ChatGPT myself, then
     start the workflow again with **Run workflow** and tick `manual_eval_pass`.
     The run summary records who confirmed it.
   - **With a key:** add `ANTHROPIC_API_KEY` (a key for an eval-only
     workspace, never a personal admin key), then run `npm run evals:login`
     against staging and store `STEP18_EVAL_CLIENT_ID` and
     `STEP18_EVAL_REFRESH_TOKEN` in the staging environment. The server rotates
     refresh tokens, so the stored one works for one run: log in again before
     each release.
5. **production**: waits for my approval in GitHub (Actions → the run →
   **Review deployments**). Approve only when steps 1 to 4 are green and the
   staging smoke test passed.

## 3. Releasing gradually (by hand, for a risky change)

CI deploys production at 100%. For a risky change, release by hand instead:

```powershell
npm run build; npx wrangler versions upload --message "18.1.0: <what>"
```
```powershell
npx wrangler versions deploy <new-version-id>@10% <current-version-id>@90% --message "18.1.0 at 10%"
```

Watch for 30 minutes (section 5), then go to 50%, then 100%. Each request is
served by one version, so during the split a client can meet both: only use a
split for changes that both versions can live with (no new required argument,
no new binding, no Durable Object migration).

## 4. Rolling back

When a release breaks something for users, **roll back first, then fix
through the pipeline**. A rollback takes seconds; a fix takes a full run.

```powershell
npx wrangler deployments list
```
```powershell
npx wrangler rollback <previous-version-id> --message "rollback: <what broke>"
```

- Staging: add `--env staging` to both.
- It returns the code, bindings and settings of that version. It does **not**
  undo database migrations, queue messages already sent, or data written
  meanwhile, which is why migrations must be additive (section 1).
- Then: write what broke in CHANGELOG.md under the bad version, fix it, and
  release the fix through the pipeline as the next patch version.
- Practice rollback: see NOTES.md (done on production on the day of the release).

## 5. What to watch after a release (first hour)

Workers & Pages → the Worker → **Observability** (logs and traces) and
**Metrics**. OBSERVABILITY.md has the fields.

| Watch | Where | Roll back if |
| --- | --- | --- |
| Error rate | Metrics: errors / requests | clearly above the week before the release |
| Failed tool calls | Logs: `event = tool_call`, `outcome = error`, by `tool` | one tool starts failing that didn't before |
| Database errors | Logs: `event = db_error`, `code` (42501 = row-level security refused) | any new `42501`, or errors on every call |
| Slow tools | Logs: `ms` on `tool_call`; traces for the slow ones | a tool several times slower than before |
| Background work | Logs: `import_dead_letter`, `event_dead_letter`; Queues tab backlog | messages piling up in a dead-letter queue |
| Sign-in | Requests to `/api/auth/*` with 4xx/5xx | users can't connect or reconnect |
| Live check | `bash scripts/live-check.sh https://learn-mcp-step-18.ridanaaz.workers.dev` | any FAIL |

Then run TEST-PLAN.md on production and record the results in NOTES.md.

## 6. Secrets

Each environment has its own `BETTER_AUTH_SECRET` and `CONFIRM_STATE_KEY`, set
once with `wrangler secret put <NAME>` (add `--env staging` for staging),
never committed and never shared. CI never sets them. Rotation: SECURITY.md
section 8. The CI secrets (Cloudflare API token, Neon owner URLs) are GitHub
secrets; production's live only in the `production` environment, so no job
reads them before the approval.
