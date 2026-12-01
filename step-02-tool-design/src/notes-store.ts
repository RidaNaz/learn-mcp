/**
 * Notes storage in Workers KV.
 *
 * Why KV and not memory: Cloudflare runs many copies (isolates) of this Worker
 * around the world and may start or stop them at any time. A note kept in a
 * variable would exist only in the copy that created it, so the next call,
 * answered by another copy, would not find it. KV is shared by every copy.
 *
 * KV is eventually consistent: a change can take up to about a minute to show
 * in other regions. That is fine for notes; business data moves to Postgres
 * in step 5.
 */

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

const PREFIX = "note:";

export function newNoteId(): string {
  // "n_" plus 12 lowercase hex characters: short enough for the model to repeat back.
  return `n_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

export async function putNote(kv: KVNamespace, note: Note): Promise<void> {
  const { body: _body, ...summary } = note;
  await kv.put(PREFIX + note.id, JSON.stringify(note), { metadata: summary satisfies NoteSummary });
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
  return kv.get<Note>(PREFIX + id, "json");
}

export async function deleteNote(kv: KVNamespace, id: string): Promise<boolean> {
  const existing = await kv.get(PREFIX + id);
  if (existing === null) return false;
  await kv.delete(PREFIX + id);
  return true;
}

export async function listNotes(
  kv: KVNamespace,
  options: { limit: number; cursor?: string; tag?: NoteTag },
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  const page = await kv.list<NoteSummary>({ prefix: PREFIX, limit: options.limit, cursor: options.cursor });
  let notes = page.keys.flatMap((key) => (key.metadata ? [key.metadata] : []));
  if (options.tag) notes = notes.filter((n) => n.tags.includes(options.tag as NoteTag));
  return { notes, nextCursor: page.list_complete ? undefined : page.cursor };
}
