# Step 03: Resources and Prompts — My Notes

**Live `/mcp` URL:** https://learn-mcp-step-03.ridanaz.workers.dev/mcp

Deployed 3 December 2026 (version `6fc510d5`), as its own Worker with its own KV namespace (`notes-step-03`), so steps 01 and 02 stay live and untouched.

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

What to show: a note **attached as a resource**, and the **prompt being run**.

Five tests, in one new chat, in order:

| # | What I do | What I type | Expected |
| --- | --- | --- | --- |
| 1 | Setup: save two notes | "Save a note: called Ali at Karachi Foods, he wants a price list on Friday. Tag it call and pricing." then "Save a note: Lahore Traders complained their last delivery was 3 days late. Tag it complaint." | `create_note` twice (tools, as in step 02) |
| 2 | **Attach a resource**: from the **+** menu, pick the note "…Karachi Foods…" under the Stockroom connector | "What did Ali ask for in the attached note?" | Claude answers from the **attached note** (`note://…`) without calling `get_note` |
| 3 | **Run the prompt** with no tag: pick **Summarize account notes** from the **+** or **/** menu | _(just send it)_ | The prompt's message appears; the model calls `list_notes`, then `get_note`, and summarizes by customer with follow-ups |
| 4 | **Run the prompt with a tag**: pick it again and enter `complaint` | _(send)_ | Only the Lahore Traders complaint is summarized (`list_notes` with `tag: complaint`) |
| 5 | Tool vs resource check, no attachment | "Read me the Karachi Foods note." | The **model** fetches it with `list_notes` → `get_note`: the same data, but chosen by the model, not attached by me |

- [x] **claude.ai** (3 December 2026) → `claude.png`, `claude-2.png`, `claude-3.png`, `claude-4.png`

**Claude results:**

| # | Result in Claude |
| --- | --- |
| 1 | ✅ Searched its tools, then `create_note` twice: "Call with Ali – price list due Friday" and "Late delivery complaint – 3 days" (`claude.png`) |
| 2 | ⚠️ Not attached: I asked about "the attached note" without attaching one, and Claude said honestly that it didn't see an attachment and answered from the note it had just saved (`claude-2.png`) |
| 3–4 | ✅ **The prompt works.** Picking `summarize_notes` from the **+** menu opened a dialog built from my server's definition ("Enter prompt inputs", its description, and the optional **Tag** field with my hint "e.g. 'complaint'"). With `complaint`, Claude attached the prompt text (`summarize_notes_text`), then called `list_notes` and `get_note` twice and summarized by customer with the most urgent follow-ups (`claude-2.png`, `claude-3.png`) |
| 5 | ✅ "Read me the Karachi Foods note." made the model call `get_note` itself and show the note (`claude-4.png`) |

**Something the prompt caught:** the complaint summary found **two identical Lahore Traders notes** (`n_6045bdf1923e`, `n_ae3c04c152d1`). I had saved the same note once from ChatGPT and once from Claude, and both clients share one KV namespace, because this step has no sign-in yet. Step 04 adds sign-in and keys every note by company and user (`org:<orgId>:user:<userId>:note:…`), so each person sees only their own notes.
- [x] **ChatGPT** (3 December 2026) → `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`
- [x] **Claude's + menu** → `claude-5.png`: under **Plugins**, Claude lists my prompt **"Summarize account notes"** but **no note titles**, so claude.ai shows MCP **prompts** but doesn't offer my **resources** for attaching (3 December 2026)
- [x] **MCP Inspector** (v2.17.0, connected over Streamable HTTP, protocol 2025-11-25) → `inspector.png`, `inspector-2.png`, `inspector-3.png`, `inspector-4.png` (the last shows the Inspector connected to my step 03 URL):
  - `resources/list` returns **every note as a resource**: four `note://n_…` entries, each with its title as `name`/`title`, "customer · tags" as its description, and `text/markdown`
  - `resources/templates/list` returns my **`note://{id}`** template, titled "Account note"
  - `resources/read` (returning the note as Markdown) is proven by the tests and the live smoke test above

**Where resources and prompts show up today:**

| | Tools | Prompt `summarize_notes` | Resources `note://{id}` |
| --- | --- | --- | --- |
| claude.ai | ✅ | ✅ in **+ → Plugins**, with a dialog for the `tag` argument | ❌ not offered for attaching |
| ChatGPT | ✅ | ❌ | ❌ |
| MCP Inspector | ✅ | ✅ | ✅ list, template and read |

So in both chat clients today, the notes are reached through **tools**, and the **prompt** only through Claude. That supports two design choices: keeping `list_notes`/`get_note` as tools beside the resources, and moving reusable procedures to skills in step 10. Resources still matter, because step 9's widgets (`ui://`) and step 10's skills (`skill://`) are both served as resources.

**How ChatGPT shows resources and prompts today: it doesn't.**

| # | Result in ChatGPT |
| --- | --- |
| 1 | ✅ `create_note` twice: "Both notes saved" (`chatgpt.png`) |
| 2 | ❌ **No way to attach a note.** The **+** menu lists the connector only as a plugin, "Stockroom Step 03", next to GitHub and Gmail, with **no notes and no "Summarize account notes"** (`chatgpt-3.png`). Mentioning the connector and asking "What did Ali ask for…" made the **model** call `get_note` ("Retrieved account note details"), so it's a **tool call, not an attached resource** (`chatgpt-2.png`) |
| 3–4 | ❌ The prompt isn't offered anywhere in ChatGPT |
| 5 | ✅ The model fetches notes with its tools, as in step 02 |

My first try at test 2 looked like it worked: ChatGPT answered "price list on Friday". But it had **no attachment and no tool call**; it just remembered the note it had saved one message earlier. Checking *how* an answer was produced, not only *what* it says, is what caught it.

**Why this matters for the design:** ChatGPT only uses an MCP server's **tools**. That's why my notes stay reachable as tools too (`list_notes`, `get_note`), not only as resources, so every client can read them. It's also why step 10 serves skills over MCP rather than relying on prompts.

## What I'd do differently

I'd decide the primitive *before* writing code. Asking "who should control this, the model, the app or the user?" settled every case in the table above in a sentence.
