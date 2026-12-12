-- 0011: search by meaning with pgvector (book lessons 19.13 to 19.16).
--
-- Each company's sales policies are split into PASSAGES, one per numbered
-- rule, and each passage stores its EMBEDDING: 1,024 numbers from the bge-m3
-- model, so that rules with a similar meaning get similar numbers. A search
-- embeds the question with the same model and returns the nearest passages by
-- cosine distance (`<=>`), each with its document and line, so the answer can
-- be cited.
--
-- Same rules as every other business table (0009):
--  - org_id is in every row and every key, and sits in the SAME row as the
--    vector. (Keeping vectors in a table of their own makes an index search
--    pick candidates from every company first, then filter, and miss rows.)
--  - row-level security is ENABLED and FORCED, with one tenant_isolation
--    policy for app_rw, USING and WITH CHECK on the transaction's company;
--  - the tools still say `org_id = $1` as well: two locks.
--
-- embedding_model records which model made each vector. A question embedded by
-- one model can't be compared with passages embedded by another (their numbers
-- mean different things), so a search only uses rows from its own model.
--
-- No vector index yet: at a dozen passages per company an exact search is
-- instant, and EXPLAIN shows it (step 8, prompt 8, adds HNSW).
--
-- This runs on EVERY tenant database (npm run db:migrate), shared and dedicated.

CREATE EXTENSION IF NOT EXISTS vector;

-- ── Documents: one row per policy document, per company ─────────────────────

CREATE TABLE public.policy_documents (
  org_id      text NOT NULL CHECK (length(org_id) BETWEEN 1 AND 64),
  document_id text NOT NULL CHECK (document_id ~ '^[a-z][a-z0-9-]{1,39}$'),  -- e.g. 'discounts'
  title       text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
  version     integer NOT NULL DEFAULT 1 CHECK (version >= 1),               -- +1 on each replace
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 64),     -- user id, or 'embed-script'
  PRIMARY KEY (org_id, document_id)
);

-- ── Passages: one row per rule, with its embedding ──────────────────────────

CREATE TABLE public.policy_passages (
  org_id          text NOT NULL,
  document_id     text NOT NULL,
  line            integer NOT NULL CHECK (line BETWEEN 1 AND 500),            -- the rule's number: the citation
  content         text NOT NULL CHECK (length(trim(content)) BETWEEN 1 AND 1000),
  embedding       vector(1024) NOT NULL,                                       -- must match the model's 1,024 dimensions
  embedding_model text NOT NULL CHECK (length(embedding_model) BETWEEN 1 AND 80),
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES public.policy_documents (org_id, document_id) ON DELETE CASCADE
);

ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.policy_documents FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.policy_passages FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector (app_rw) reads both tables. For add_policy_document (admins
-- only, checked in the server) it may add a document, change its title and
-- version, and delete and re-insert its passages, all inside the company's
-- transaction. It can never UPDATE org_id or document_id, so no row moves to
-- another company. No TRUNCATE for anyone: TRUNCATE skips row-level security.
REVOKE ALL ON public.policy_documents, public.policy_passages FROM PUBLIC;
REVOKE TRUNCATE ON public.policy_documents, public.policy_passages FROM CURRENT_USER;
GRANT SELECT, INSERT ON public.policy_documents TO app_rw;
GRANT UPDATE (title, version, updated_at, updated_by) ON public.policy_documents TO app_rw;
GRANT SELECT, INSERT, DELETE ON public.policy_passages TO app_rw;

-- ── Products: a plain description, and its embedding ────────────────────────
-- find_products searches these by meaning ("something to clean dishes").
-- The embedding is filled in by `npm run embed` (it needs the model), so it may
-- be NULL until then; a search skips rows without one.

ALTER TABLE public.products
  ADD COLUMN description           text CHECK (length(trim(description)) BETWEEN 1 AND 300),
  ADD COLUMN description_embedding vector(1024),
  ADD COLUMN description_model     text CHECK (length(description_model) BETWEEN 1 AND 80),
  ADD CONSTRAINT products_embedding_has_model
    CHECK ((description_embedding IS NULL) = (description_model IS NULL));

-- One plain sentence per sample product, matched by name in every company
-- (this runs as the owner, so it reaches every company's catalog).
UPDATE public.products p
   SET description = d.description
  FROM (VALUES
    ('Black tea 950g',                'Strong loose black tea leaves in a large family pack, for everyday chai with milk.'),
    ('Green tea (25 bags)',           'Light green tea in single-cup tea bags, a caffeine-light drink often taken after meals.'),
    ('Instant coffee 200g',           'Instant coffee granules that dissolve in hot water for a quick cup at home or in the office.'),
    ('Mango juice 1L',                'Sweet mango fruit drink in a one-litre carton, served chilled.'),
    ('Mineral water 1.5L (6-pack)',   'Six large bottles of still drinking water for staying hydrated at home or on trips.'),
    ('Basmati rice 5kg',              'Long-grain basmati rice in a five-kilogram bag, for biryani, pulao and daily meals.'),
    ('Cooking oil 5L',                'Vegetable cooking oil in a five-litre can, for frying and everyday cooking.'),
    ('Red lentils 1kg',               'Split red lentils (masoor daal) that cook quickly into a soup or curry.'),
    ('Sugar 1kg',                     'White granulated sugar for sweetening tea and for baking.'),
    ('Dishwashing liquid 750ml',      'Liquid soap for washing dishes, pots and pans by hand; cuts through grease.'),
    ('Laundry powder 1kg',            'Detergent powder for washing clothes in a machine or by hand.'),
    ('Paper towels (2 rolls)',        'Absorbent kitchen paper towels for wiping spills and cleaning surfaces.'),
    ('Bath soap (4-pack)',            'Four bars of scented soap for bathing and washing hands.'),
    ('Shampoo 400ml',                 'Hair shampoo that cleans the scalp and leaves hair soft.'),
    ('Chocolate biscuits (12-pack)',  'Twelve packets of chocolate-filled biscuits, a sweet snack for tea time or school lunch boxes.'),
    ('Mixed nuts 250g',               'Roasted almonds, cashews and peanuts, a healthy snack to share or to give as a gift.'),
    ('Salted crisps 120g',            'Thin salted potato chips, a crunchy savoury snack.')
  ) AS d(name, description)
 WHERE p.name = d.name;

-- New companies are seeded from the demo company (0006): copy the descriptions
-- and their embeddings too, so find_products works for them as well. Only the
-- products INSERT changes; the rest of the function is as in 0006.
CREATE OR REPLACE FUNCTION public.copy_demo_company(target text) RETURNS integer
LANGUAGE plpgsql
SET search_path = public, staging, pg_temp
AS $$
DECLARE
  copied integer;
BEGIN
  IF target IS NULL OR length(target) NOT BETWEEN 1 AND 64 OR target = 'demo' THEN
    RAISE EXCEPTION 'copy_demo_company: invalid target company id';
  END IF;
  IF EXISTS (SELECT 1 FROM public.customers WHERE org_id = target) THEN
    RETURN 0;  -- already has data: never duplicate or overwrite
  END IF;

  INSERT INTO staging.flat_sales
    (org_id, order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity)
  SELECT target, order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity
    FROM staging.flat_sales WHERE org_id = 'demo' ORDER BY row_id;

  INSERT INTO public.categories (org_id, name)
  SELECT target, name FROM public.categories WHERE org_id = 'demo' ORDER BY category_id;

  INSERT INTO public.customers (org_id, name, email, city)
  SELECT target, name, email, city FROM public.customers WHERE org_id = 'demo' ORDER BY customer_id;

  INSERT INTO public.products (org_id, category_id, name, list_price, description, description_embedding, description_model)
  SELECT target, tc.category_id, p.name, p.list_price, p.description, p.description_embedding, p.description_model
    FROM public.products p
    JOIN public.categories dc ON dc.org_id = p.org_id AND dc.category_id = p.category_id
    JOIN public.categories tc ON tc.org_id = target AND tc.name = dc.name
   WHERE p.org_id = 'demo'
   ORDER BY p.product_id;

  INSERT INTO public.orders (org_id, order_ref, customer_id, ordered_at)
  SELECT target, o.order_ref, tc.customer_id, o.ordered_at
    FROM public.orders o
    JOIN public.customers dc ON dc.org_id = o.org_id AND dc.customer_id = o.customer_id
    JOIN public.customers tc ON tc.org_id = target AND tc.email = dc.email
   WHERE o.org_id = 'demo'
   ORDER BY o.order_id;

  INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
  SELECT target, tor.order_id, i.line_no, tp.product_id, i.quantity, i.unit_price
    FROM public.order_items i
    JOIN public.orders dor ON dor.org_id = i.org_id AND dor.order_id = i.order_id
    JOIN public.orders tor ON tor.org_id = target AND tor.order_ref = dor.order_ref
    JOIN public.products dp ON dp.org_id = i.org_id AND dp.product_id = i.product_id
    JOIN public.products tp ON tp.org_id = target AND tp.name = dp.name
   WHERE i.org_id = 'demo';

  SELECT count(*) INTO copied FROM public.orders WHERE org_id = target;
  RETURN copied;
END;
$$;

REVOKE ALL ON FUNCTION public.copy_demo_company(text) FROM PUBLIC;
