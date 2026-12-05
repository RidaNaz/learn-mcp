/**
 * Replacing a company's policy document (add_policy_document, admins only).
 *
 * One transaction, inside forTenant() (the company set, row-level security
 * on), so a search sees either the whole old version or the whole new one,
 * never half of each:
 *   1. add the document row, or bump its version and title;
 *   2. delete its old passages;
 *   3. insert the new passages with their embeddings.
 * If any step fails, nothing changes. The embeddings are made BEFORE the
 * transaction, so a slow or failing model never holds a database connection.
 *
 * app_rw may only do exactly this (migration 0011): INSERT documents and
 * passages, UPDATE a document's title and version, DELETE passages. It can't
 * move a row to another company, and every statement says `org_id = $1` too.
 */
import { toPgVector } from "./embed";
import type { PolicyDocument } from "./policy";
import type { Tx } from "./db";

export const DOCUMENT_SQL = {
  /** The document as it is now, if it exists: asked before replacing it, so the user confirms a named document (step 9). */
  existing: `SELECT title, version FROM public.policy_documents WHERE org_id = $1 AND document_id = $2`,
  /** Passages the document has now (0 if it is new). */
  passageCount: `SELECT count(*)::int AS n FROM public.policy_passages WHERE org_id = $1 AND document_id = $2`,
  /** Adds the document, or bumps its version. */
  upsert: `
    INSERT INTO public.policy_documents (org_id, document_id, title, updated_by) VALUES ($1, $2, $3, $4)
    ON CONFLICT (org_id, document_id) DO UPDATE
       SET title = EXCLUDED.title, version = public.policy_documents.version + 1, updated_at = now(), updated_by = EXCLUDED.updated_by
    RETURNING version`,
  deletePassages: `DELETE FROM public.policy_passages WHERE org_id = $1 AND document_id = $2`,
  /** All passages in one statement: line numbers, texts and vectors as three parallel arrays. */
  insertPassages: `
    INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding, embedding_model)
    SELECT $1, $2, t.line, t.content, t.embedding::vector, $3
      FROM unnest($4::int[], $5::text[], $6::text[]) AS t(line, content, embedding)`,
} as const;

export interface ReplacedDocument {
  document_id: string;
  title: string;
  version: number;
  passages: number;
  replaced_passages: number;
}

export async function replaceDocument(
  tx: Tx,
  tenant: { orgId: string; userId: string },
  doc: PolicyDocument,
  vectors: number[][],
  model: string,
): Promise<ReplacedDocument> {
  if (vectors.length !== doc.passages.length) throw new Error("One embedding per passage is required.");
  const [before] = await tx.rows<{ n: number }>(DOCUMENT_SQL.passageCount, [tenant.orgId, doc.documentId]);
  const [row] = await tx.rows<{ version: number }>(DOCUMENT_SQL.upsert, [tenant.orgId, doc.documentId, doc.title, tenant.userId]);
  await tx.rows(DOCUMENT_SQL.deletePassages, [tenant.orgId, doc.documentId]);
  await tx.rows(DOCUMENT_SQL.insertPassages, [
    tenant.orgId,
    doc.documentId,
    model,
    doc.passages.map((p) => p.line),
    doc.passages.map((p) => p.content),
    vectors.map(toPgVector),
  ]);
  return { document_id: doc.documentId, title: doc.title, version: row!.version, passages: doc.passages.length, replaced_passages: before!.n };
}

/** The company's document with this id, or null if it is new. */
export async function findDocument(tx: Tx, orgId: string, documentId: string): Promise<{ title: string; version: number } | null> {
  const [row] = await tx.rows<{ title: string; version: number }>(DOCUMENT_SQL.existing, [orgId, documentId]);
  return row ?? null;
}
