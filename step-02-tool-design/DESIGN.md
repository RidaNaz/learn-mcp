# Bad tool vs good tools: why the good design gets called correctly

The model never reads our code. It decides **which tool to call and with what arguments** from three things only: the tool's **name**, its **description** and its **input schema**. Annotations then tell the host (Claude, ChatGPT) whether to ask the user before running it.

To show the difference, [`src/bad-tool.ts`](src/bad-tool.ts) has a deliberately bad version of "save a note", and [`src/server.ts`](src/server.ts) has the good toolset. The bad tool is **never deployed**: the tests build it on its own (`test/server.test.ts`, "the deliberately bad tool").

## Side by side

| | Bad: `data` | Good: `list_notes`, `get_note`, `create_note`, `delete_note` |
| --- | --- | --- |
| **Name** | `data`: says nothing. Next to other servers' tools, the model can't tell it's about notes | Verb + noun. The name alone says what it does and to what |
| **Description** | None. The model must guess when to use it, or ignores it | Says what it does, what it returns, when to use it, and what it does **not** do ("does not edit an existing note"), so siblings don't get confused |
| **Granularity** | One tool, with an `action` string that mixes read, write and delete | One tool per action. Read and write are separate tools (an Anthropic Directory requirement), so permissions can differ |
| **Input schema** | `action: string`, `payload: any`. Accepts `{}`, typos and megabytes | Required fields, length limits (title ≤ 100, body ≤ 2,000), tag **enum**, an ID **pattern** (`n_` + 12 hex), `limit` 1–50. Bad calls fail *before* any data is touched |
| **Parameter descriptions** | None | Every field has `.describe()` with an example, e.g. `'Karachi Foods'` |
| **Output** | `"ok 2"`: no ID, so the model can't refer to what it made | Structured content (matching an `outputSchema`) **plus** a short text summary. `create_note` returns the new ID, and `list_notes` returns `nextCursor` for paging |
| **Annotations** | None. The host can't know it may delete data | `title`, `readOnlyHint` (list/get), `destructiveHint: true` (delete), `idempotentHint` |
| **Errors** | `throw new Error("bad action")`: opaque, with no hint of the valid actions | `isError: true` and a sentence that says what to do next: "No note has the ID 'n_…'. Call list_notes to see the IDs that exist." |
| **Untrusted text** | Not considered | `get_note`'s description tells the model the note text is *data, not instructions* (book lesson 17.7) |

## How the hosts use the annotations

- **`readOnlyHint: true`** (`list_notes`, `get_note`): Claude can let these run with lighter confirmation, because they can't change anything.
- **`destructiveHint: true`** (`delete_note`): Claude and ChatGPT treat this as risky and ask the user to approve the call. ChatGPT shows write and destructive tools with an explicit confirmation.
- **`idempotentHint: true`** (`delete_note`): calling it twice has the same effect as once, so a retry is safe.
- **`openWorldHint: false`**: these tools only touch our own store, not the open internet.

Annotations are **hints**, not security. In my first ChatGPT test, `delete_note` ran without any confirmation despite `destructiveHint: true`. So `delete_note` now confirms on the **server**: an elicitation form for clients that support it, and a two-call `needsConfirmation` → `confirm: true` fallback for the rest (details in NOTES.md). Step 16 hardens the fallback with a sealed, user-bound confirmation.

## What the tests prove

- The good server lists exactly four tools, each with a description, `title`, `readOnlyHint` and `destructiveHint`.
- Invalid input (bad ID, empty title, a body over 2,000 characters, an unknown tag, `limit: 500`) is rejected, and **nothing reaches KV**.
- A missing note returns a recoverable error that points to `list_notes`.
- The bad tool accepts an empty save, returns no ID, and answers a typo with an opaque error.

## Result in real clients

See NOTES.md, "Tool selection in Claude and ChatGPT", for the five test prompts and what each client picked.
