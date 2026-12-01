# Step 00: Readiness Check — My Results

Not graded. Done on 1 December 2026.

## Tool versions

| Tool | Version | OK? |
| --- | --- | --- |
| Node.js | v26.14.0 | ✅ (24 or later) |
| npm | 11.5.1 | ✅ |
| git | 2.52.0.windows.1 | ✅ |
| Wrangler (`npx wrangler`) | 4.169.1 | ✅ |

Also ready: logged in to Cloudflare with `wrangler login` and to Neon with `neonctl auth`.

## Setup

- My fork: `RidaNaz/learn-mcp`, cloned with GitHub Desktop and synced with the bootcamp repo.
- Claude Projects isn't available on my account yet, so I use the bootcamp's fallback: the **Code** tab of Claude Desktop, with my local `learn-mcp` folder open and one new session per step.
- My rule for Claude: never commit or push. I review every diff, then commit, tag and push in GitHub Desktop.
- Skills available in the Code tab: `build-mcp-server` (choosing a deployment model and designing tools), `build-mcp-app` (interactive widgets that render in the chat) and `build-mcpb` (packaging a local server as an installable bundle).

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Passed: I committed, tagged `step-00-done` and pushed this file in GitHub Desktop | — |
| 2. The terminal | Passed: the four version checks above; an `$env:` variable disappears in a new window because it lives only in that shell's process | — |
| 3. Reading TypeScript | Passed (self-assessed) | — |
| 4. HTTP, JSON and APIs | Passed (self-assessed) | — |
| 5. SQL basics | Passed (self-assessed); I work with Postgres and pgvector day to day | — |
| 6. Keeping secrets safe | Passed: `.gitignore` lines 11–13 keep `.dev.vars` out of git; locally from `.dev.vars`, in production from `wrangler secret put`; a leaked key is rotated first | — |
| 7. Working with Claude | Passed in the Code tab (fallback): Claude asks before commands, never commits, and the skills load from `.claude/skills/` | — |

## What I'd do differently

Set up Node 24+ and the cloud logins before starting, so the readiness check takes minutes, not a session.
