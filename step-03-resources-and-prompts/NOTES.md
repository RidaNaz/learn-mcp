# Step 03: Resources and Prompts — My Notes

**Live `/mcp` URL:** https://learn-mcp-step-03.ridanaz.workers.dev/mcp

Deployed 3 December 2026 (version `6fc510d5`), as its own Worker with its own KV namespace (`notes-step-03`), so steps 01 and 02 stay live and untouched.

**Compatibility date:** `wrangler.jsonc` has `2026-12-01`, kept from step 02, not the day this step was built (3 Dec 2026, UTC). I left it as it is rather than redeploy and re-tag a step that is already graded. It changes nothing at run time: both dates are after 2026-08-04, so Node.js compatibility is on by default either way, and the tests pass on it.

## What I built

The step 02 notes server, with the same notes now reachable **all three MCP ways**:

| Primitive | What I added | Who controls it |
| --- | --- | --- |
| **Tools** (from step 02) | `list_notes`, `get_note`, `create_note`, `delete_note` | The **model** decides when to call them |
| **Resource** | Each note at `note://{id}`: a resource template, `resources/list` (one entry per note, named by its title, with customer and tags as the description) and `resources/read` (the note as Markdown) | The **app or the user** chooses to attach it |
| **Prompt** | `summarize_notes`, with an optional `tag` (one of the note tags) | The **user** picks it, often from a slash menu |

Plus a **list-changed notification**: after `create_note` or `delete_note`, the server calls `notify.resourcesChanged()`.

**Carried forward from step 02 (no regressions):** the server-side delete confirmation (an elicitation form, or the two-call `needsConfirmation` fallback) and all its tests are unchanged.

## Tool, resource or prompt? (my review of every feature)

| Feature | It is a… | Why |
| --- | --- | --- |
| Find notes | **Tool** `list_notes` | The model needs to search and filter on its own while answering, so the model should control it |
| Read one note | **Tool** `get_note` *and* **resource** `note://{id}` | Both, on purpose. The tool lets the model fetch a note when *it* decides it needs one. The resource lets a *rep* attach a specific note to the chat, so the model sees exactly the note the user chose |
| Save / delete a note | **Tools** | They change data, and only tools can do that (resources are read-only) |
| "Summarize my notes" | **Prompt** `summarize_notes` | A repeated request a manager starts on purpose, so it's user-controlled. It just builds the instruction; the tools do the work |

**Should anything move?** Not now. If the summary grew into a real procedure (which widgets to show, how to rank follow-ups, the company's sign-off rules), it should become a **skill** in step 10, not a longer prompt. `list_notes` stays a tool rather than a resource list, because the model needs its filter and paging.

## Why prompts are rarely used, and how a skill differs

MCP prompts are still in the 2026-07-28 spec and aren't deprecated, but few servers use them, because:

- **The user has to find and pick them.** Many people never open a slash menu, and clients show prompts differently (some barely at all).
- **They are just one message.** A prompt fills in a template once. It can't load more guidance later or bundle reference files.
- **The model can't reach for one on its own** when it realises it needs the procedure halfway through a chat.

A **skill served over MCP** (step 10) fixes those:

| | Prompt | Skill over MCP |
| --- | --- | --- |
| Who picks it | The user, from a menu | The model, from the skill's name and description, when the task needs it |
| When it loads | All at once, when picked | Only its short description at first, then the full instructions when needed (progressive disclosure) |
| What it can hold | One templated message | Instructions plus reference files, served as `skill://` resources |
| Across clients | Shown inconsistently | Read with ordinary `resources/read`, so it works the same in every client that supports the extension |

That's why I kept `summarize_notes` small.

## How the list-changed notification works (and its limit)

After a create or delete, the server calls `mcpHandler.notify.resourcesChanged()`. Cloudflare's `createMcpHandler` publishes that on an **in-process event bus**, so it reaches only clients that hold an open **`subscriptions/listen`** stream **on the same Worker isolate**. A client that isn't listening, or whose stream runs on another isolate, never hears it.

**That's fine for this step**, because notes aren't urgent: a client that missed the notice still gets the current list the next time it calls `resources/list`. A notice that must reach every client would need a shared bus (a Durable Object, step 11, then Events in step 15). A test proves the server signals exactly on create and delete, and not on reads.

## How to run

```bash
cd step-03-resources-and-prompts
npm ci               # always ci: npm i can drop rolldown's Windows binding (npm bug #4828)
npm run dev          # local Worker at http://localhost:8787/mcp
npx @modelcontextprotocol/inspector   # Resources tab: list and read note://…; Prompts tab: summarize_notes
npm test
npm run typecheck
npm run deploy       # wrangler deploy → learn-mcp-step-03
```

To use your own account: `npx wrangler kv namespace create notes-step-03`, then put the ID in `wrangler.jsonc`. No secrets are needed.

## Tests

`npm test`: **20 passed, 0 failed** (3 December 2026). `npm run typecheck` passes.

- All 12 step 02 tests (tool design, behaviour, KV not memory, delete confirmation in both paths, errors, the bad tool), unchanged.
- **Resources (5):** every note listed as `note://{id}` with its title, customer and Markdown type; the template is offered; `resources/read` returns the note as Markdown; an unknown ID and a malformed URI (`note://../../secret`) are refused; a deleted note leaves the list; the list-changed signal fires on create and delete, but not on get or list.
- **Prompt (3):** `summarize_notes` is listed with an optional `tag`; its message names `list_notes`, `get_note` and `note://{id}` and applies the tag; an unknown tag is rejected.

**Live smoke test** against the deployed URL, with a 2025-protocol client and a 2026-07-28 client: both listed the new note as a resource, read it, got the prompt for `tag: call`, and deleted the note with `confirm: true`.

## Client testing

The step asks to show **a note attached as a resource** and **the prompt being run**. I ran five tests in claude.ai and ChatGPT on 3 December 2026, then used the MCP Inspector for what neither client can show.

### Evidence (one screenshot per claim)

| File | What it proves |
| --- | --- |
| `claude.png` | **Test 1 in Claude**: both notes saved with `create_note` ("Call with Ali – price list due Friday", "Late delivery complaint – 3 days") |
| `claude-2.png` | **Test 2, then the prompt (test 4).** Asked about "the attached note" with nothing attached, Claude said honestly that it saw no attachment (claude.ai doesn't offer MCP resources for attaching). Then I ran `summarize_notes` with tag `complaint` from **+ → Plugins**: Claude attached the prompt text (`summarize_notes_text`) and called `list_notes` and `get_note` twice |
| `claude-3.png` | **The prompt's result**: a summary of the complaint notes only (Lahore Traders) with the most urgent follow-up, and Claude spotting two duplicate notes |
| `claude-4.png` | **Test 5, tool not resource**: "Read me the Karachi Foods note." made the model call `get_note` itself |
| `chatgpt.png` | **Test 1 in ChatGPT**: both notes saved ("Both notes saved") |
| `chatgpt-2.png` | **Test 2 in ChatGPT: not a resource.** ChatGPT answered "price list on Friday", but there is **no attachment and no tool call**: it remembered the note it saved one message earlier. ChatGPT's **+** menu offers no notes and no prompts, only the connector as a plugin |
| `inspector.png` | The MCP Inspector connected to **my step 03 URL**, and `resources/list` returning every note as a `note://n_…` resource with title, description and `text/markdown` |
| `inspector-2.png` | **A note read as a resource**: the Inspector CLI's `resources/read` for `note://n_24e913515887` returns the note as Markdown (title, customer, tags, date, text) |

### Results of the five tests

| # | Test | Expected | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| 1 | Save two notes | `create_note` twice | ✅ | ✅ |
| 2 | Attach a note as a resource, then ask about it | answer from the attachment | ❌ no way to attach in claude.ai | ❌ no way to attach |
| 3 | Run the prompt with no tag | summary of all notes | not run separately | ❌ prompt not offered |
| 4 | Run the prompt with tag `complaint` | complaint notes only | ✅ | ❌ prompt not offered |
| 5 | "Read me the Karachi Foods note." | model calls `get_note` | ✅ | ✅ |

**Where each primitive works today:**

| | Tools | Prompt `summarize_notes` | Resources `note://{id}` |
| --- | --- | --- | --- |
| claude.ai | ✅ | ✅ (+ → Plugins, with a dialog for `tag`) | ❌ not offered |
| ChatGPT | ✅ | ❌ | ❌ |
| MCP Inspector | ✅ | ✅ | ✅ list, template and read |

### What I learned

- **Test 2 failed because of the clients, not the server.** Neither chat client lets a user attach an MCP resource today; the Inspector proves the server serves them correctly. So my notes stay reachable as **tools** too (`list_notes`, `get_note`), which every client uses, and reusable procedures move to **skills** in step 10. Resources still matter: step 9's widgets (`ui://`) and step 10's skills (`skill://`) are served as resources.
- **Check *how* an answer was produced, not only *what* it says.** My first ChatGPT try at test 2 answered "price list on Friday", but there was no attachment and no tool call: it just remembered the note it had saved a message earlier. In Claude, I asked about "the attached note" without attaching one, and Claude said honestly that it saw no attachment.
- **The prompt caught a data problem:** the complaint summary found two identical Lahore Traders notes (`n_6045bdf1923e`, `n_ae3c04c152d1`). I had saved the note once from each client, and both share one KV namespace because this step has no sign-in. Step 04 fixes that by keying every note by company and user (`org:<orgId>:user:<userId>:note:…`).

## What I'd do differently

I'd decide the primitive *before* writing code. Asking "who should control this, the model, the app or the user?" settled every case in the table above in a sentence.

## Reflection

- **What I learned:** Choosing between a tool, a resource and a prompt is really about who controls it: the model, the app or the user.
- **What was hard and how I got past it:** Neither client lets a user attach a resource yet, so I kept the notes reachable as tools too, and checked how each answer was produced rather than only what it said.
- **What I will learn next on my own:** How skills over MCP (step 10) replace prompts for reusable procedures.
