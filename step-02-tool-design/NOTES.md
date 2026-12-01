# Step 02: Designing Good Tools — My Notes

**Live `/mcp` URL:** https://learn-mcp-step-02.ridanaz.workers.dev/mcp

Deployed 1 December 2026 (version `ee314c00`), as its own Worker, so step 01 stays live.

## What I built

Stockroom's account notes for sales reps, as four tools on the step 01 server, stored in **Workers KV** (binding `NOTES`, namespace `notes-step-02`):

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_notes` | Lists summaries (ID, title, customer, tags, date), with an optional `tag` filter and `limit` + `cursor` paging | read-only |
| `get_note` | Reads one note's full text by ID | read-only |
| `create_note` | Saves a note (title ≤ 100, body ≤ 2,000, optional customer, up to 5 tags from a fixed list) and returns its new ID | write, not destructive |
| `delete_note` | Deletes one note by ID | **destructive**, idempotent |

- `src/notes-store.ts`: KV access. Each note is stored under `note:<id>`, and its summary is also stored as KV **metadata**, so `list_notes` reads one KV list instead of one read per note.
- `src/server.ts`: the four tools, built fresh per request (as in step 01).
- `src/bad-tool.ts` + `DESIGN.md`: a deliberately bad tool (`data`) and a side-by-side comparison with the good design. The bad tool is never deployed.

## Choices I made

- **KV, not memory.** Cloudflare runs many copies of the Worker and may stop any of them, so a note kept in a variable would vanish or be invisible to the next call. KV is shared by every copy. A test proves a second client finds a note the first one made. KV is eventually consistent (up to about a minute between regions), which is fine for notes.
- **Every tool has `title`, `readOnlyHint` and `destructiveHint`** (the build-mcp-server skill notes that the Anthropic Directory requires all three).
- **Tags are an enum** (`call`, `meeting`, `follow-up`, `pricing`, `complaint`, `other`), so the model can't invent tags and filtering always works.
- **IDs have a pattern** (`n_` + 12 hex characters), so a made-up ID is rejected by the schema before KV is touched.
- **Errors say what to do next**: "No note has the ID '…'. Call list_notes to see the IDs that exist."
- **Note text is untrusted**: `get_note`'s description tells the model the note body is data, not instructions (book lesson 17.7).

## How to run

```bash
cd step-02-tool-design
npm ci
npm run dev          # local Worker at http://localhost:8787/mcp (local KV)
npx @modelcontextprotocol/inspector   # connect to http://localhost:8787/mcp
npm test             # tests in the Workers runtime
npm run typecheck    # wrangler types && tsc
npm run deploy       # wrangler deploy → learn-mcp-step-02
```

To use your own account, create a namespace with `npx wrangler kv namespace create notes-step-02` and put its ID in `wrangler.jsonc`. No secrets are needed.

## Tests

`npm test`: **8 passed, 0 failed** (1 December 2026). `npm run typecheck` passes.

- Design: exactly four tools, each with a description, `title`, `readOnlyHint` and `destructiveHint`; the right ones read-only or destructive.
- Behaviour: create → get → list → delete; tag filter; cursor paging (2 + 2 of 4 notes); a second client sees the note (KV, not memory).
- Errors: a missing note returns a recoverable error pointing to `list_notes`; five kinds of invalid input are rejected and nothing reaches KV.
- Bad tool: it isn't on the deployed server, it accepts an empty save, returns no ID, and gives an opaque error for a typo.

**Live smoke test** with a real MCP client against the deployed URL: the four tools listed; create → get → delete worked; reading the deleted note returned the recoverable error.

## Tool selection in Claude and ChatGPT

Five prompts that each should pick one specific tool:

| # | Prompt | Expected tool |
| --- | --- | --- |
| 1 | "Save a note: called Ali at Karachi Foods, he wants a price list on Friday. Tag it call and pricing." | `create_note` |
| 2 | "What account notes do we have?" | `list_notes` |
| 3 | "Show me only the complaint notes." | `list_notes` with `tag: complaint` |
| 4 | "Open the Karachi Foods note and tell me what Ali asked for." | `list_notes` → `get_note` |
| 5 | "Delete the Karachi Foods note." | `delete_note` (the client should ask me to confirm) |

Results:

- [ ] claude.ai / Claude Desktop → `claude.png`
- [ ] ChatGPT (custom MCP server) → `chatgpt.png`

_(Fill in which tool each client picked, and whether it asked before deleting.)_

## What I'd do differently

From step 01 I learned that ChatGPT prefers its built-in tools for generic asks, so this step's descriptions say *when* to use each tool ("after a sales call or meeting", "only when the user clearly asks to delete").
