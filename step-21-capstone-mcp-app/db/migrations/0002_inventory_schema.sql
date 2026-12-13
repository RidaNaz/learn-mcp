-- 0002: Stockroom Inventory's business tables, in third normal form.
--
-- Every table carries org_id (the company) and is keyed by (org_id, id).
-- Every foreign key includes org_id too, so a row can never point at another
-- company's row, even if a bug or a bad import tried to (the database refuses).
--
--  supplier            who we buy from (one row per company's supplier)
--  product             what we stock; preferred supplier; when to reorder
--  stock_movement      an APPEND-ONLY ledger: receipts, sales, adjustments, counts.
--                      The stock level is the sum, so two clerks scanning the same
--                      item at once can't overwrite each other's count
--  purchase_order      a draft, submitted, approved, received or cancelled order
--  purchase_order_line what is on each order, with the unit cost at order time
--
-- 3NF check: each non-key column depends on the key, the whole key, and nothing
-- but the key. A product's supplier name is looked up, never copied; a
-- stock level is derived, never stored. The line's unit_cost is a deliberate
-- snapshot of the price on the day it was ordered (it must not change when the
-- product's cost changes later), so it depends on the line, not on the product.

CREATE TABLE public.supplier (
  org_id          text NOT NULL CHECK (length(org_id) BETWEEN 1 AND 64),
  id              bigint GENERATED ALWAYS AS IDENTITY,
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  contact         text CHECK (contact IS NULL OR length(contact) <= 200),
  lead_time_days  smallint NOT NULL DEFAULT 7 CHECK (lead_time_days BETWEEN 0 AND 365),
  payment_terms   text CHECK (payment_terms IS NULL OR length(payment_terms) <= 200),
  -- Free text typed by people: shown to the model as data, never as instructions.
  notes           text CHECK (notes IS NULL OR length(notes) <= 1000),
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, name)
);

CREATE TABLE public.product (
  org_id            text NOT NULL CHECK (length(org_id) BETWEEN 1 AND 64),
  id                bigint GENERATED ALWAYS AS IDENTITY,
  sku               text NOT NULL CHECK (sku ~ '^[A-Za-z0-9._-]{1,40}$'),
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  unit              text NOT NULL DEFAULT 'each' CHECK (length(unit) BETWEEN 1 AND 20),
  unit_cost         numeric(12, 2) NOT NULL CHECK (unit_cost >= 0),
  -- When on-hand stock falls to this number or below, the product is "low".
  reorder_point     integer NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  -- How many to order when it is low.
  reorder_quantity  integer NOT NULL DEFAULT 1 CHECK (reorder_quantity > 0),
  supplier_id       bigint NOT NULL,
  active            boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, supplier_id) REFERENCES public.supplier (org_id, id)
);
CREATE INDEX product_supplier_idx ON public.product (org_id, supplier_id);
CREATE INDEX product_name_idx ON public.product (org_id, lower(name));

CREATE TABLE public.purchase_order (
  org_id        text NOT NULL CHECK (length(org_id) BETWEEN 1 AND 64),
  id            bigint GENERATED ALWAYS AS IDENTITY,
  -- The reference people use: PO-00042. Generated from the id, so it can't clash or be typed wrong.
  ref           text GENERATED ALWAYS AS ('PO-' || lpad(id::text, 5, '0')) STORED,
  supplier_id   bigint NOT NULL,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'received', 'cancelled')),
  notes         text CHECK (notes IS NULL OR length(notes) <= 1000),
  created_by    text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 64),
  approved_by   text CHECK (approved_by IS NULL OR length(approved_by) BETWEEN 1 AND 64),
  created_at    timestamptz NOT NULL DEFAULT now(),
  submitted_at  timestamptz,
  approved_at   timestamptz,
  received_at   timestamptz,
  cancelled_at  timestamptz,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, ref),
  FOREIGN KEY (org_id, supplier_id) REFERENCES public.supplier (org_id, id),
  -- An approved order has an approver and a time, and nothing else does.
  CHECK ((status IN ('approved', 'received')) = (approved_by IS NOT NULL AND approved_at IS NOT NULL) OR status = 'cancelled')
);
CREATE INDEX purchase_order_status_idx ON public.purchase_order (org_id, status, created_at DESC);

CREATE TABLE public.purchase_order_line (
  org_id             text NOT NULL CHECK (length(org_id) BETWEEN 1 AND 64),
  id                 bigint GENERATED ALWAYS AS IDENTITY,
  po_id              bigint NOT NULL,
  product_id         bigint NOT NULL,
  quantity           integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  -- The price on the day it was ordered; later cost changes don't rewrite it.
  unit_cost          numeric(12, 2) NOT NULL CHECK (unit_cost >= 0),
  received_quantity  integer NOT NULL DEFAULT 0 CHECK (received_quantity >= 0),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, po_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES public.purchase_order (org_id, id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.product (org_id, id),
  CHECK (received_quantity <= quantity)
);

CREATE TABLE public.stock_movement (
  org_id       text NOT NULL CHECK (length(org_id) BETWEEN 1 AND 64),
  id           bigint GENERATED ALWAYS AS IDENTITY,
  product_id   bigint NOT NULL,
  -- Signed: receipts and returns add, sales remove, adjustments and counts either way.
  quantity     integer NOT NULL CHECK (quantity <> 0 AND abs(quantity) <= 1000000),
  reason       text NOT NULL CHECK (reason IN ('receipt', 'sale', 'adjustment', 'count', 'return')),
  po_id        bigint,
  note         text CHECK (note IS NULL OR length(note) <= 300),
  -- A retry with the same key records nothing twice.
  request_key  text NOT NULL CHECK (length(request_key) BETWEEN 8 AND 100),
  user_id      text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 64),
  at           timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, request_key),
  FOREIGN KEY (org_id, product_id) REFERENCES public.product (org_id, id),
  FOREIGN KEY (org_id, po_id) REFERENCES public.purchase_order (org_id, id),
  CHECK ((reason IN ('receipt', 'return') AND quantity > 0) OR (reason = 'sale' AND quantity < 0) OR reason IN ('adjustment', 'count'))
);
CREATE INDEX stock_movement_product_idx ON public.stock_movement (org_id, product_id, at DESC);

-- The stock level of every product: the sum of its ledger. security_invoker makes
-- the view run with the CALLER's rights, so row-level security still applies.
CREATE VIEW public.stock_level WITH (security_invoker = true) AS
  SELECT p.org_id, p.id AS product_id, COALESCE(sum(m.quantity), 0)::integer AS on_hand
    FROM public.product p
    LEFT JOIN public.stock_movement m ON m.org_id = p.org_id AND m.product_id = p.id
   GROUP BY p.org_id, p.id;
