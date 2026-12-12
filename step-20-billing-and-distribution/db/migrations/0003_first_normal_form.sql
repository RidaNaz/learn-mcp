-- 0003: FIRST NORMAL FORM (1NF).
--
-- The rule: every cell holds ONE value, and there are no repeating groups.
--
-- What breaks it in staging.flat_sales: the product, category, unit_price and
-- quantity columns. A few rows hold a whole order in one cell, e.g.
--   product = 'Black tea 950g; Sugar 1kg', unit_price = '1450; 155'.
-- You can't SUM a price like '1450; 155', and "how much sugar did we sell?"
-- silently misses the sugar hidden inside that cell.
--
-- The fix: split those cells so each row is exactly one product on one order,
-- with a real number type for price and quantity. The key that identifies a
-- row is now (org_id, order_ref, product): an order lists a product once.

CREATE TABLE staging.sales_1nf (
  org_id         text NOT NULL,
  order_ref      text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  product        text NOT NULL,
  category       text NOT NULL,
  unit_price     numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  quantity       integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_ref, product)
);

-- unnest() with several arrays walks them side by side, so the 2nd product
-- lines up with the 2nd category, the 2nd price and the 2nd quantity.
INSERT INTO staging.sales_1nf
  (org_id, order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity)
SELECT f.org_id, f.order_ref, f.order_date, f.customer_name, f.customer_email, f.customer_city,
       trim(cell.product), trim(cell.category), trim(cell.unit_price)::numeric, trim(cell.quantity)::integer
  FROM staging.flat_sales f
 CROSS JOIN LATERAL unnest(
       string_to_array(f.product, ';'),
       string_to_array(f.category, ';'),
       string_to_array(f.unit_price, ';'),
       string_to_array(f.quantity, ';')
     ) AS cell(product, category, unit_price, quantity)
 WHERE f.org_id = 'demo';

COMMENT ON TABLE staging.sales_1nf IS
  'Step 1 of normalization: one product per row, numbers as numbers. Still repeats customer and product details.';
