-- 0014: which draft an order came from (step 11), so submit_draft is idempotent.
--
-- A draft order lives in the user's UserState Durable Object, with a random
-- draft_id. submit_draft saves the order in Neon WITH that draft_id, then
-- clears the draft in the Durable Object. The two stores can't share one
-- transaction, so if the clear fails after the order is saved, the user's
-- retry submits the same draft again. The unique index below makes that retry
-- find the order it already saved instead of recording a second one.
--
--  - NULL for every order not made from a draft (create_order, the order form,
--    the demo data), so the index ignores them.
--  - Unique per company: org_id comes first, like every other business key.
--  - app_rw already has INSERT on public.orders (0008), and the forced
--    row-level security on orders (0009) covers the new column too.

ALTER TABLE public.orders ADD COLUMN draft_id uuid;

CREATE UNIQUE INDEX orders_draft_id_unique ON public.orders (org_id, draft_id) WHERE draft_id IS NOT NULL;
