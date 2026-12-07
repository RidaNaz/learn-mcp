-- 0001: the flat spreadsheet, exactly as Stockroom's customers send it.
--
-- One row per order line. Every row repeats the customer's name, email and
-- city and the product's name, category and price. Prices and quantities are
-- TEXT because some rows hold several products in one cell ("Sugar 1kg; Black
-- tea 950g"), which is what a hand-kept spreadsheet looks like.
--
-- It lives in its own `staging` schema: raw input we normalize from, never
-- the source of truth. compare_designs reads it to show what goes wrong.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
  row_id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id         text NOT NULL,  -- the company these rows belong to
  order_ref      text NOT NULL,  -- e.g. SO-1001 (repeats once per line)
  order_date     date NOT NULL,
  customer_name  text NOT NULL,  -- repeated on every row: can drift
  customer_email text NOT NULL,
  customer_city  text NOT NULL,  -- repeated on every row: can drift
  product        text NOT NULL,  -- sometimes several, separated by ';'
  category       text NOT NULL,
  unit_price     text NOT NULL,  -- text: may hold '1450; 155'
  quantity       text NOT NULL   -- text: may hold '2; 10'
);

CREATE INDEX flat_sales_org_idx ON staging.flat_sales (org_id);

COMMENT ON TABLE staging.flat_sales IS
  'The raw sales spreadsheet: one row per order line, customer and product details repeated on every row. Input only, never the source of truth.';
