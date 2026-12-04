# Step 02: Designing Good Tools — My Notes

**Live `/mcp` URL:** https://learn-mcp-step-02.ridanaz.workers.dev/mcp

Deployed 1 December 2026 (version `06a34e37`, with the delete confirmation; first deploy was `ee314c00`), as its own Worker, so step 01 stays live.

## What I built

Stockroom's account notes for sales reps, as four tools on the step 01 server, stored in **Workers KV** (binding `NOTES`, namespace `notes-step-02`):

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_notes` | Lists summaries (ID, title, customer, tags, date), with an optional `tag` filter and `limit` + `cursor` paging | read-only |
| `get_note` | Reads one note's full text by ID | read-only |
| `create_note` | Saves a note (title ≤ 100, body ≤ 2,000, optional customer, up to 5 tags from a fixed list) and returns its new ID | write, not destructive |
| `delete_note` | Deletes one note by ID, **only after the user confirms** (see below) | **destructive**, idempotent |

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

## The change I made: deletes must be confirmed

My first test in ChatGPT showed that **`destructiveHint: true` did not stop ChatGPT deleting a note without asking me**. Annotations are hints a host *may* use, so I didn't want safety to depend on them. I changed `delete_note` so the **server** makes sure the user is asked:

1. **A client that can show forms** (form-mode elicitation, on the 2026-07-28 protocol): the server answers the first call with `input_required` and a form, "Permanently delete the note "…"? This cannot be undone." The client shows it to the user and retries the same call with the answer. Only an accepted form with the box ticked deletes the note. **The model can't answer the form for the user**, so even a model that passes `confirm: true` can't skip it (a test proves this).
2. **A client without forms** (for example a client still on the 2025 protocol): a two-call fallback. The first call deletes nothing and returns `needsConfirmation: true` with the note's title, so the model shows the user which note it is and asks. Only a second call with `confirm: true` deletes it.

How the server knows which path to use: since 2026-07-28, every request carries the client's capabilities in its `_meta` envelope, so a stateless server can check per request. A 2025-era client sends no envelope, and a stateless server has no session to look its capabilities up in, so it gets the fallback.

**Its limit:** in the fallback, a model could set `confirm: true` without really asking. Step 16 replaces it with a confirmation sealed by HMAC and bound to the company, user, tool and arguments.

Checked on the live server with two real clients: the 2025 client got `needsConfirmation` first and deleted only on the second call; the 2026-07-28 client was shown the form and deleted only after accepting it.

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

`npm test`: **12 passed, 0 failed** (1 December 2026, after adding the delete confirmation). `npm run typecheck` passes.

- Design: exactly four tools, each with a description, `title`, `readOnlyHint` and `destructiveHint`; the right ones read-only or destructive.
- Behaviour: create → get → list → delete; tag filter; cursor paging (2 + 2 of 4 notes); a second client sees the note (KV, not memory).
- Delete confirmation: the fallback deletes nothing on the first call and deletes on `confirm: true`; with a form, accepting deletes, declining deletes nothing even when the model passed `confirm: true`, and accepting with the box unticked deletes nothing.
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

| # | ChatGPT | Claude |
| --- | --- | --- |
| 1 | ✅ `create_note`: title, customer "Karachi Foods", tags `call` + `pricing`, returned ID `n_344b2cfb0d83` | ✅ searched its tools, found "create account note", called `create_note` ("Save a new account note") |
| 2 | ✅ `list_notes`: "Listing sales representatives' account notes", 1 note | ✅ `list_notes` ("List account notes"): `n_3d636dcda716`, Karachi Foods, `[call, pricing]` |
| 3 | ✅ `list_notes` with `tag: complaint`: "0 complaint notes" | ✅ `list_notes` with the complaint filter: no complaint notes |
| 4 | ✅ `get_note`: went straight to `get_note` with the ID it already had from prompt 2, no extra `list_notes` | ✅ `get_note` with `{"id": "n_3d636dcda716"}`, the ID from prompt 2 |
| 5 | ✅ `delete_note`: "Permanently deleted specified account note". ⚠️ **It did not ask me to confirm** (before the fix, version `ee314c00`; see "The change I made") | |
| 5 (after the fix, `06a34e37`) | ✅ re-tested in a new chat: ChatGPT asked me to confirm before deleting, and deleted only after I agreed | ✅ **Claude showed me a confirmation dialog** from my server; I confirmed, then it deleted. The response says "the connector asked the user directly in a dialog, and the user responded themselves" |

- [x] claude.ai → `claude.png` (prompt 1, create), `claude-2.png` (prompts 2–3, list and complaint filter), `claude-3.png` (prompt 4, get), `claude-4.png` (prompt 5 after the fix: the confirmation dialog, then the delete)
- [x] ChatGPT (custom MCP server) → `chatgpt.png` (prompt 1, create), `chatgpt-2.png` (prompt 2, list), `chatgpt-3.png` (prompts 3–4, complaint filter and get), `chatgpt-4.png` (prompt 5 **before** the fix, deleting without asking; the re-test after the fix asked me first, as in the table)

**What I learned in Claude:**

- It picked the right tool for all five prompts and showed each tool under its `title` ("Save a new account note", "List account notes", "Read one account note", "Delete an account note").
- **Claude speaks the 2026-07-28 protocol and supports elicitation**, so it got the real confirmation form (path 1), not the two-call fallback. Claude also told the model that the *user* answered the dialog, so the model can't pretend to.
- Like ChatGPT in step 01, Claude first "searched available tools" before calling one, so clear titles and descriptions matter for being found.

**What I learned in ChatGPT:**

- It picked the right tool for all five prompts. The tool descriptions came through: its progress lines ("Listing sales representatives' account notes", "Permanently deleted specified account note") paraphrase my descriptions.
- It added the real date ("Friday, December 4, 2026") to the note body by itself. Fine here, but a reminder that the model, not my server, decides what goes into the arguments.
- **`destructiveHint: true` did not make ChatGPT ask before deleting.** Annotations are hints that a host *may* use, not a guarantee. So I made the server ask (see "The change I made").

## What I'd do differently

From step 01 I learned that ChatGPT prefers its built-in tools for generic asks, so this step's descriptions say *when* to use each tool ("after a sales call or meeting", "only when the user clearly asks to delete").

## Reflection

- **What I learned:** Annotations like `destructiveHint` are only hints, so anything that matters for safety has to be enforced by the server itself.
- **What was hard and how I got past it:** ChatGPT deleted a note without asking me, so I moved the confirmation into the server with an elicitation form and a two-call fallback for older clients.
- **What I will learn next on my own:** How elicitation support differs across MCP clients, and how to design for the ones that don't support it yet.
