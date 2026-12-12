-- 0012: HNSW vector indexes for search by meaning (book lesson 19.15).
--
-- Without a vector index, a search computes the distance to EVERY passage of
-- the company and sorts them: exact, and at today's size (a dozen passages a
-- company) 0.2 ms. `npm run db:explain` measured on the dev branch (NOTES.md):
--
--   16 passages, no index                     Seq Scan + Sort         0.2 ms
--   10,000 in one company, no index           read all 10,000 + Sort   55-60 ms
--   10,000 in one company, HNSW               Index Scan (hnsw)        1.6-2.3 ms
--                                             (first search, cold cache: 86-288 ms)
--   a small company beside it, HNSW           primary key + Sort       0.2-0.3 ms
--
-- So the index starts to matter at thousands of passages per company, not
-- dozens; we add it now so search stays fast as companies load more documents,
-- and so the plan is the one we measured.
--
-- HNSW is an APPROXIMATE index: it walks a graph of neighbours and may miss
-- one of the exact nearest rows. That's why the retrieval question set runs in
-- CI: if the index ever cost us answers, found-in-the-top-three would drop.
--
-- Tenancy: the planner reads a small company's rows by the primary key, which
-- starts with org_id, and sorts them exactly; it only picks the HNSW index
-- when the company is most of the table. (Measured: up to 4,000 passages
-- beside a 10,000-passage company still used the primary key and found all 3.)
-- If an index scan ever returned fewer rows than LIMIT after the org_id filter,
-- pgvector 0.8's `SET LOCAL hnsw.iterative_scan = strict_order` makes it keep
-- searching. Row-level security and `org_id = $1` still apply either way.
--
-- vector_cosine_ops matches the `<=>` (cosine distance) the searches use; an
-- index built for another distance would never be used. Default build
-- settings (m = 16, ef_construction = 64).
--
-- CREATE INDEX (not CONCURRENTLY) because each migration runs in one
-- transaction; on a table with millions of rows you would build it
-- CONCURRENTLY, outside a transaction, so writes aren't blocked meanwhile.
--
-- This runs on EVERY tenant database (npm run db:migrate), shared and dedicated.

CREATE INDEX policy_passages_embedding_hnsw
  ON public.policy_passages USING hnsw (embedding vector_cosine_ops);

-- Products without a description have no embedding (NULL): HNSW skips them.
CREATE INDEX products_description_embedding_hnsw
  ON public.products USING hnsw (description_embedding vector_cosine_ops);
