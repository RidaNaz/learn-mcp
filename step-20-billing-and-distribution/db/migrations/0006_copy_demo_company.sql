-- 0006: copy the demo company's sales into a real company.
--
-- Real companies are Better Auth organizations (in D1), with random IDs. A new
-- company starts empty; scripts/seed-company.ts calls this function so a
-- signed-in account sees the year of sample data.
--
-- IDs are new in the target company. Rows are matched by their natural keys
-- (category name, customer email, product name, order ref), so every foreign
-- key points inside the target company. Safe to run twice: a company that
-- already has customers is left alone.
--
-- Only the owner role (migrations and seeding) may run it: EXECUTE is revoked
-- from PUBLIC, and the Worker's read-only role never gets it.

CREATE FUNCTION public.copy_demo_company(target text) RETURNS integer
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

  -- The raw spreadsheet too, so compare_designs works for this company.
  INSERT INTO staging.flat_sales
    (org_id, order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity)
  SELECT target, order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity
    FROM staging.flat_sales WHERE org_id = 'demo' ORDER BY row_id;

  INSERT INTO public.categories (org_id, name)
  SELECT target, name FROM public.categories WHERE org_id = 'demo' ORDER BY category_id;

  INSERT INTO public.customers (org_id, name, email, city)
  SELECT target, name, email, city FROM public.customers WHERE org_id = 'demo' ORDER BY customer_id;

  INSERT INTO public.products (org_id, category_id, name, list_price)
  SELECT target, tc.category_id, p.name, p.list_price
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
