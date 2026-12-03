/**
 * Notes storage in Workers KV, now per company and per user.
 *
 * Why KV and not memory: Cloudflare runs many copies (isolates) of this Worker
 * and may start or stop them at any time, so a note kept in a variable would
 * vanish or be invisible to the next call. KV is shared by every copy. It is
 * eventually consistent (up to about a minute), which is fine for notes.
 *
 * Every key starts with the caller's company and user:
 *   org:<orgId>:user:<userId>:note:<noteId>
 * The prefix is built only from the verified tenant (tenant.ts), never from
 * tool input, and listing reads only that prefix. So a note ID from another
 * user simply isn't found: there is no code path that reaches it.
 */
import { notesPrefix, type Tenant } from "./tenant";

export const NOTE_TAGS = ["call", "meeting", "follow-up", "pricing", "complaint", "other"] as const;
export type NoteTag = (typeof NOTE_TAGS)[number];

export interface Note {
  id: string;
  title: string;
  customer?: string;
  body: string;
  tags: NoteTag[];
  createdAt: string;
}

/** The small summary kept as KV metadata, so listing never has to read every note. */
export type NoteSummary = Omit<Note, "body">;

/** One user's notes in one company. */
export interface NotesScope {
  kv: KVNamespace;
  tenant: Tenant;
}

const key = (scope: NotesScope, id: string) => notesPrefix(scope.tenant) + id;

export function newNoteId(): string {
  // "n_" plus 12 lowercase hex characters: short enough for the model to repeat back.
  return `n_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

export async function putNote(scope: NotesScope, note: Note): Promise<void> {
  const { body: _body, ...summary } = note;
  await scope.kv.put(key(scope, note.id), JSON.stringify(note), { metadata: summary satisfies NoteSummary });
}

export async function getNote(scope: NotesScope, id: string): Promise<Note | null> {
  return scope.kv.get<Note>(key(scope, id), "json");
}

export async function deleteNote(scope: NotesScope, id: string): Promise<boolean> {
  const existing = await scope.kv.get(key(scope, id));
  if (existing === null) return false;
  await scope.kv.delete(key(scope, id));
  return true;
}

export async function listNotes(
  scope: NotesScope,
  options: { limit: number; cursor?: string; tag?: NoteTag },
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  const page = await scope.kv.list<NoteSummary>({ prefix: notesPrefix(scope.tenant), limit: options.limit, cursor: options.cursor });
  let notes = page.keys.flatMap((k) => (k.metadata ? [k.metadata] : []));
  if (options.tag) notes = notes.filter((n) => n.tags.includes(options.tag as NoteTag));
  return { notes, nextCursor: page.list_complete ? undefined : page.cursor };
}
