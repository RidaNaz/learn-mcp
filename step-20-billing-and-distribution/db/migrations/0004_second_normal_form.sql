-- 0004: SECOND NORMAL FORM (2NF).
--
-- The rule: in a table with a composite key, every other column depends on
-- the WHOLE key, not just part of it.
--
-- What breaks it in staging.sales_1nf, whose key is (org_id, order_ref, product):
--   - order_date, customer_name, customer_email, customer_city depend only on
--     order_ref: they're facts about the ORDER, repeated on each of its lines;
--   - category depends only on product: a fact about the PRODUCT, repeated on
--     every line that sells it.
-- Only quantity and unit_price need the whole key (this product on this order).
--
-- The fix: one table per thing the facts are about.
--   orders_2nf       key (org_id, order_ref)            date + customer details
--   products_2nf     key (org_id, product)              category
--   order_lines_2nf  key (org_id, order_ref, product)   quantity + unit_price

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_ref      text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_ref)
);

CREATE TABLE staging.products_2nf (
  org_id   text NOT NULL,
  product  text NOT NULL,
  category text NOT NULL,
  PRIMARY KEY (org_id, product)
);

CREATE TABLE staging.order_lines_2nf (
  org_id     text NOT NULL,
  order_ref  text NOT NULL,
  product    text NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_ref, product),
  FOREIGN KEY (org_id, order_ref) REFERENCES staging.orders_2nf (org_id, order_ref),
  FOREIGN KEY (org_id, product) REFERENCES staging.products_2nf (org_id, product)
);

-- DISTINCT works because every line of one order carries the same order
-- facts; if two lines disagreed, the primary key would reject the second row
-- and this migration would fail loudly instead of hiding the conflict.
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_ref, order_date, customer_name, customer_email, customer_city
  FROM staging.sales_1nf
 WHERE org_id = 'demo';

INSERT INTO staging.products_2nf
SELECT DISTINCT org_id, product, category
  FROM staging.sales_1nf
 WHERE org_id = 'demo';

INSERT INTO staging.order_lines_2nf
SELECT org_id, order_ref, product, quantity, unit_price
  FROM staging.sales_1nf
 WHERE org_id = 'demo';

COMMENT ON TABLE staging.orders_2nf IS
  'Step 2: one row per order. Still breaks 3NF: customer name and city depend on the customer email, not on the order.';
