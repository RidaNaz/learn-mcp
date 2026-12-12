-- 0005: THIRD NORMAL FORM (3NF): the real, normalized sales schema.
--
-- The rule: no column depends on another NON-key column. Each fact is stored
-- once, in the table it describes.
--
-- What breaks it in staging.orders_2nf, whose key is (org_id, order_ref):
--   customer_name and customer_city depend on customer_email, which is not the
--   key. That's a transitive dependency (order -> email -> city), and it's
--   exactly why the spreadsheet shows Al-Noor General Store in two cities: the
--   city was copied onto every order, and only the new orders were updated.
-- The fix: a customers table, one row per customer, and orders point to it.
--
-- Categories get their own table too, so a category is one row that products
-- point to: renaming it is one UPDATE, and a typo can't create a new one.
--
-- MULTI-TENANT KEYS (book lesson 19.7): every table has org_id, every primary
-- key starts with org_id, and every foreign key includes org_id. So a row can
-- only ever point at a row of the SAME company: the database itself refuses
-- an order of company A that names a customer of company B.
--
-- A COPY ON PURPOSE: order_items.unit_price repeats the product's price, which
-- 3NF would normally forbid. It's kept deliberately: it is the price AT THE
-- TIME OF SALE. When the catalog price changes (it did on 1 July), old orders
-- must keep the price the customer actually paid, or past revenue would change.

CREATE TABLE public.categories (
  org_id      text NOT NULL CHECK (org_id <> ''),
  category_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE public.customers (
  org_id      text NOT NULL CHECK (org_id <> ''),
  customer_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  email       text NOT NULL CHECK (email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  city        text NOT NULL CHECK (length(trim(city)) BETWEEN 1 AND 80),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)  -- one customer per email, per company
);

CREATE TABLE public.products (
  org_id      text NOT NULL CHECK (org_id <> ''),
  product_id  bigint GENERATED ALWAYS AS IDENTITY,
  category_id bigint NOT NULL,
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  list_price  numeric(10, 2) NOT NULL CHECK (list_price >= 0),  -- today's catalog price
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE public.orders (
  org_id      text NOT NULL CHECK (org_id <> ''),
  order_id    bigint GENERATED ALWAYS AS IDENTITY,
  order_ref   text NOT NULL CHECK (order_ref ~ '^SO-[0-9]+$'),
  customer_id bigint NOT NULL,
  ordered_at  date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_ref),
  FOREIGN KEY (org_id, customer_id) REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE public.order_items (
  org_id     text NOT NULL CHECK (org_id <> ''),
  order_id   bigint NOT NULL,
  line_no    smallint NOT NULL CHECK (line_no > 0),
  product_id bigint NOT NULL,
  quantity   integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),  -- copy on purpose: price at the time of sale
  PRIMARY KEY (org_id, order_id, line_no),
  UNIQUE (org_id, order_id, product_id),  -- a product appears once per order
  FOREIGN KEY (org_id, order_id) REFERENCES public.orders (org_id, order_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);

-- Indexes for the questions the tools ask (by company, by date, by product).
CREATE INDEX orders_org_date_idx ON public.orders (org_id, ordered_at);
CREATE INDEX orders_org_customer_idx ON public.orders (org_id, customer_id);
CREATE INDEX order_items_org_product_idx ON public.order_items (org_id, product_id);
CREATE INDEX products_org_category_idx ON public.products (org_id, category_id);

COMMENT ON TABLE public.categories IS 'Product categories, one row each, per company.';
COMMENT ON TABLE public.customers IS 'The company''s customers (shops it sells to). Name and city are stored once, here.';
COMMENT ON TABLE public.products IS 'The catalog: each product once, with its category and current list price.';
COMMENT ON TABLE public.orders IS 'One row per sales order: who ordered and when. Totals are computed from order_items, never stored.';
COMMENT ON TABLE public.order_items IS 'The lines of each order: product, quantity and the unit price actually charged.';
COMMENT ON COLUMN public.order_items.unit_price IS 'Deliberate copy of the price at the time of sale; does not change when the catalog price does.';
COMMENT ON COLUMN public.products.list_price IS 'Current catalog price. Past sales keep their own unit_price.';

-- ── Move the demo company's data in ──────────────────────────────────────────

INSERT INTO public.categories (org_id, name)
SELECT DISTINCT org_id, category FROM staging.products_2nf WHERE org_id = 'demo';

-- A customer's current name and city are the ones on their MOST RECENT order:
-- Al-Noor moved to Hyderabad, and Madina's name was typed two ways.
INSERT INTO public.customers (org_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_email) org_id, customer_name, customer_email, customer_city
  FROM staging.orders_2nf
 WHERE org_id = 'demo'
 ORDER BY org_id, customer_email, order_date DESC, order_ref DESC;

-- Today's list price is the price on the product's most recent sale.
INSERT INTO public.products (org_id, category_id, name, list_price)
SELECT p.org_id, c.category_id, p.product, latest.unit_price
  FROM staging.products_2nf p
  JOIN public.categories c ON c.org_id = p.org_id AND c.name = p.category
  JOIN LATERAL (
        SELECT l.unit_price
          FROM staging.order_lines_2nf l
          JOIN staging.orders_2nf o ON o.org_id = l.org_id AND o.order_ref = l.order_ref
         WHERE l.org_id = p.org_id AND l.product = p.product
         ORDER BY o.order_date DESC, o.order_ref DESC
         LIMIT 1
       ) latest ON true
 WHERE p.org_id = 'demo';

-- The INSERT ANOMALY, fixed: a brand-new product with no sales yet. The flat
-- spreadsheet had nowhere to put it without inventing a fake order line.
INSERT INTO public.products (org_id, category_id, name, list_price)
SELECT 'demo', category_id, 'Green tea (25 bags)', 450
  FROM public.categories WHERE org_id = 'demo' AND name = 'Beverages';

INSERT INTO public.orders (org_id, order_ref, customer_id, ordered_at)
SELECT o.org_id, o.order_ref, c.customer_id, o.order_date
  FROM staging.orders_2nf o
  JOIN public.customers c ON c.org_id = o.org_id AND c.email = o.customer_email
 WHERE o.org_id = 'demo'
 ORDER BY o.order_date, o.order_ref;

INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT l.org_id, o.order_id,
       row_number() OVER (PARTITION BY l.org_id, l.order_ref ORDER BY l.product),
       p.product_id, l.quantity, l.unit_price
  FROM staging.order_lines_2nf l
  JOIN public.orders o ON o.org_id = l.org_id AND o.order_ref = l.order_ref
  JOIN public.products p ON p.org_id = l.org_id AND p.name = l.product
 WHERE l.org_id = 'demo';
