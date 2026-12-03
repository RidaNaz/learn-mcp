/**
 * Every SQL statement the MCP tools can run, and nothing else.
 *
 * The rules:
 *  - FIXED SQL: the model picks a question by name; it never sends SQL. Values
 *    (dates, limits) go in as $n parameters, never pasted into the text.
 *  - EVERY query is scoped to one company: `org_id = $1`, where $1 is the
 *    verified tenant from the token. No tool takes a company ID as input.
 *  - The Worker connects as app_reader (migration 0007), which can only read.
 *    Multi-query reads run in one read-only transaction (one HTTP round trip,
 *    one consistent snapshot).
 */
import { neon, type NeonQueryFunction } from "@neondatabase/serverless";

export type Sql = NeonQueryFunction<false, false>;
type Row = Record<string, unknown>;

/** One Neon HTTP client per request (it's only a fetch wrapper; no connection is kept). */
export function salesDb(databaseUrl: string): Sql {
  return neon(databaseUrl);
}

// ── Business questions ──────────────────────────────────────────────────────

export interface Period {
  /** First day included, YYYY-MM-DD. */
  from: string;
  /** Last day included, YYYY-MM-DD. */
  to: string;
}

/** The last 12 full calendar months before `today`. */
export function defaultPeriod(today = new Date()): Period {
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { from: iso(new Date(Date.UTC(y, m - 12, 1))), to: iso(new Date(Date.UTC(y, m, 0))) };
}

interface Question {
  title: string;
  /** What it answers, for the model and the user. */
  about: string;
  /** Uses $1 org, $2 from, $3 to, $4 limit (every question uses all four). */
  sql: string;
}

// The lines of this company's orders in the period, plus any extra joins.
// Shared by most questions, so the company and period filter is written once.
const linesInPeriod = (joins = "") => `
  FROM orders o
  JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
  ${joins}
 WHERE o.org_id = $1 AND o.ordered_at BETWEEN $2::date AND $3::date`;
const PRODUCT_JOINS = `
  JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
  JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id`;
const CUSTOMER_JOIN = `
  JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id`;
const REVENUE = `round(sum(i.quantity * i.unit_price), 2)::float8`;

export const QUESTIONS = {
  monthly_revenue: {
    title: "Revenue by month",
    about: "Revenue and number of orders for each month in the period.",
    sql: `SELECT to_char(date_trunc('month', o.ordered_at), 'YYYY-MM') AS month,
                 count(DISTINCT o.order_id)::int AS orders, ${REVENUE} AS revenue
            ${linesInPeriod()}
           GROUP BY 1 ORDER BY 1
           LIMIT greatest($4::int, 37)`, // every month of the (at most 3-year) period, whatever the limit
  },
  top_products: {
    title: "Top products by revenue",
    about: "The products that brought in the most revenue, with units sold.",
    sql: `SELECT p.name AS product, c.name AS category, sum(i.quantity)::int AS units_sold, ${REVENUE} AS revenue
            ${linesInPeriod(PRODUCT_JOINS)}
           GROUP BY p.product_id, p.name, c.name ORDER BY revenue DESC, product LIMIT $4`,
  },
  best_customers: {
    title: "Best customers by revenue",
    about: "The customers who spent the most, with their city and number of orders.",
    sql: `SELECT cu.name AS customer, cu.city, count(DISTINCT o.order_id)::int AS orders, ${REVENUE} AS revenue
            ${linesInPeriod(CUSTOMER_JOIN)}
           GROUP BY cu.customer_id, cu.name, cu.city ORDER BY revenue DESC, customer LIMIT $4`,
  },
  revenue_by_category: {
    title: "Revenue by product category",
    about: "Revenue, units and share of the total for each product category.",
    sql: `SELECT c.name AS category, sum(i.quantity)::int AS units_sold, ${REVENUE} AS revenue,
                 round(100 * sum(i.quantity * i.unit_price) / sum(sum(i.quantity * i.unit_price)) OVER (), 1)::float8 AS share_percent
            ${linesInPeriod(PRODUCT_JOINS)}
           GROUP BY c.category_id, c.name ORDER BY revenue DESC LIMIT $4`,
  },
  revenue_by_city: {
    title: "Revenue by customer city",
    about: "Revenue and number of customers in each city (the customer's current city).",
    sql: `SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers, count(DISTINCT o.order_id)::int AS orders, ${REVENUE} AS revenue
            ${linesInPeriod(CUSTOMER_JOIN)}
           GROUP BY cu.city ORDER BY revenue DESC, cu.city LIMIT $4`,
  },
  average_order_value: {
    title: "Order value summary",
    about: "Number of orders, total revenue, average order value and the largest single order.",
    sql: `WITH order_totals AS (
            SELECT o.order_id, sum(i.quantity * i.unit_price) AS total
              ${linesInPeriod()}
             GROUP BY o.order_id
          )
          SELECT count(*)::int AS orders, coalesce(round(sum(total), 2), 0)::float8 AS revenue,
                 coalesce(round(avg(total), 2), 0)::float8 AS average_order_value,
                 coalesce(round(max(total), 2), 0)::float8 AS largest_order
            FROM order_totals LIMIT $4`,
  },
  slow_movers: {
    title: "Slowest-selling products",
    about: "The products with the fewest units sold, including catalog products that didn't sell at all.",
    sql: `SELECT p.name AS product, c.name AS category, p.list_price::float8 AS list_price,
                 coalesce(s.units, 0)::int AS units_sold, coalesce(s.revenue, 0)::float8 AS revenue
            FROM products p
            JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
            LEFT JOIN (
                  SELECT i.product_id, sum(i.quantity) AS units, ${REVENUE} AS revenue
                    ${linesInPeriod()}
                   GROUP BY i.product_id
                 ) s ON s.product_id = p.product_id
           WHERE p.org_id = $1
           ORDER BY units_sold, product LIMIT $4`,
  },
  inactive_customers: {
    title: "Customers who didn't order",
    about: "Customers with no orders in the period, with the date of their last order ever.",
    sql: `SELECT cu.name AS customer, cu.city, to_char(max(o.ordered_at), 'YYYY-MM-DD') AS last_order
            FROM customers cu
            LEFT JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
           WHERE cu.org_id = $1
             AND NOT EXISTS (SELECT 1 FROM orders r
                              WHERE r.org_id = cu.org_id AND r.customer_id = cu.customer_id
                                AND r.ordered_at BETWEEN $2::date AND $3::date)
           GROUP BY cu.customer_id, cu.name, cu.city
           ORDER BY last_order NULLS FIRST, customer LIMIT $4`,
  },
  price_changes: {
    title: "Products sold at more than one price",
    about: "Products whose sale price in the period differs from today's list price, i.e. the price changed. Old sales keep the price actually paid.",
    sql: `SELECT p.name AS product, p.list_price::float8 AS list_price_today,
                 min(i.unit_price)::float8 AS lowest_price_paid, max(i.unit_price)::float8 AS highest_price_paid,
                 count(*) FILTER (WHERE i.unit_price <> p.list_price)::int AS lines_at_old_price
            ${linesInPeriod("JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id")}
           GROUP BY p.product_id, p.name, p.list_price
          HAVING min(i.unit_price) <> max(i.unit_price) OR max(i.unit_price) <> p.list_price
           ORDER BY product LIMIT $4`,
  },
  repeat_customers: {
    title: "Repeat customers",
    about: "Customers who placed two or more orders in the period, with their first and last order.",
    sql: `SELECT cu.name AS customer, cu.city, count(*)::int AS orders,
                 to_char(min(o.ordered_at), 'YYYY-MM-DD') AS first_order, to_char(max(o.ordered_at), 'YYYY-MM-DD') AS last_order
            FROM orders o
            JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
           WHERE o.org_id = $1 AND o.ordered_at BETWEEN $2::date AND $3::date
           GROUP BY cu.customer_id, cu.name, cu.city
          HAVING count(*) >= 2
           ORDER BY orders DESC, customer LIMIT $4`,
  },
} satisfies Record<string, Question>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

export async function answerQuestion(sql: Sql, orgId: string, name: QuestionName, period: Period, limit: number): Promise<Row[]> {
  return sql.query(QUESTIONS[name].sql, [orgId, period.from, period.to, limit]);
}

// ── Flat spreadsheet vs normalized tables ───────────────────────────────────

export const COMPARISONS = {
  customer_cities: {
    anomaly: "Update anomaly (breaks 3NF)",
    rule: "A customer's name and city are facts about the customer, so they belong in one row of customers, not copied onto every order line.",
    // Each city comes with its row count and date range, oldest first, so the
    // model can tell which way the change went instead of guessing from an
    // alphabetical list (ChatGPT once guessed it backwards).
    flat: `WITH conflicting AS (
             SELECT customer_email,
                    array_agg(DISTINCT customer_name ORDER BY customer_name) AS names,
                    count(*)::int AS total_rows
               FROM staging.flat_sales WHERE org_id = $1
              GROUP BY customer_email
             HAVING count(DISTINCT customer_city) > 1 OR count(DISTINCT customer_name) > 1
           ), per_city AS (
             SELECT customer_email, customer_city, count(*)::int AS n, min(order_date) AS first_seen, max(order_date) AS last_seen
               FROM staging.flat_sales WHERE org_id = $1
              GROUP BY customer_email, customer_city
           )
           SELECT c.customer_email AS email,
                  c.names AS names_in_spreadsheet,
                  array_agg(p.customer_city ORDER BY p.first_seen) AS cities_oldest_first,
                  array_agg(format('%s: %s rows, %s to %s', p.customer_city, p.n, p.first_seen, p.last_seen) ORDER BY p.first_seen) AS city_history,
                  c.total_rows AS rows_repeating_it
             FROM conflicting c
             JOIN per_city p ON p.customer_email = c.customer_email
            GROUP BY c.customer_email, c.names, c.total_rows
            ORDER BY email`,
    normalized: `SELECT c.name, c.email, c.city
                   FROM customers c
                  WHERE c.org_id = $1
                    AND c.email IN (SELECT customer_email FROM staging.flat_sales WHERE org_id = $1
                                     GROUP BY customer_email
                                    HAVING count(DISTINCT customer_city) > 1 OR count(DISTINCT customer_name) > 1)
                  ORDER BY c.email`,
    explain:
      "In the spreadsheet the city is typed on every order line. When a customer moved, only the rows typed after the move used the new city, so one customer has two cities (city_history shows which city the rows used, and when, oldest first), and a name can be typed two ways. In the normalized design the customer is one row: one name, one current city, changed in one place.",
  },
  multi_product_cells: {
    anomaly: "Repeating groups in one cell (breaks 1NF)",
    rule: "Each cell holds one value: one product, one price, one quantity per row.",
    flat: `SELECT order_ref, product AS products_in_one_cell, unit_price AS prices_as_text, quantity AS quantities_as_text
             FROM staging.flat_sales WHERE org_id = $1 AND product LIKE '%;%'
            ORDER BY order_ref`,
    normalized: `SELECT o.order_ref, p.name AS product, i.quantity, i.unit_price::float8 AS unit_price
                   FROM orders o
                   JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
                   JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
                  WHERE o.org_id = $1
                    AND o.order_ref IN (SELECT order_ref FROM staging.flat_sales WHERE org_id = $1 AND product LIKE '%;%')
                  ORDER BY o.order_ref, i.line_no`,
    explain:
      "Some spreadsheet rows hold a whole order in one cell, like 'Black tea 950g; Sugar 1kg' with prices '1450; 155'. Those can't be summed or grouped by product, so totals by product silently miss them. After 1NF every product is its own row with real numbers.",
  },
  revenue_totals: {
    anomaly: "Wrong totals from the flat design",
    rule: "Numbers must be stored as numbers, one per cell, to be added up.",
    flat: `SELECT count(*)::int AS rows,
                  count(*) FILTER (WHERE unit_price ~ '^[0-9.]+$' AND quantity ~ '^[0-9]+$')::int AS rows_that_can_be_summed,
                  round(sum(unit_price::numeric * quantity::int) FILTER (WHERE unit_price ~ '^[0-9.]+$' AND quantity ~ '^[0-9]+$'), 2)::float8 AS naive_revenue
             FROM staging.flat_sales WHERE org_id = $1`,
    normalized: `SELECT count(*)::int AS order_lines, round(sum(quantity * unit_price), 2)::float8 AS revenue
                   FROM order_items WHERE org_id = $1`,
    explain:
      "Adding up the spreadsheet's price × quantity skips the rows with several products in one cell, so its revenue comes out too low. The normalized tables count every line.",
  },
  new_product: {
    anomaly: "Insert anomaly",
    rule: "A product is a fact on its own; it shouldn't need a sale to exist.",
    flat: `SELECT count(DISTINCT product)::int AS products_in_spreadsheet
             FROM staging.flat_sales WHERE org_id = $1 AND product NOT LIKE '%;%'`,
    normalized: `SELECT p.name AS product_with_no_sales, p.list_price::float8 AS list_price
                   FROM products p
                  WHERE p.org_id = $1
                    AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.org_id = p.org_id AND i.product_id = p.product_id)
                  ORDER BY p.name`,
    explain:
      "The spreadsheet only has rows for sales, so a new product that hasn't sold yet has nowhere to go without inventing a fake order. The products table holds it on its own.",
  },
  one_time_customers: {
    anomaly: "Delete anomaly",
    rule: "Facts about a customer shouldn't live only inside one of their orders.",
    flat: `SELECT customer_name AS customer, customer_email AS email, min(order_ref) AS only_order, count(*)::int AS rows
             FROM staging.flat_sales WHERE org_id = $1
            GROUP BY customer_name, customer_email
           HAVING count(DISTINCT order_ref) = 1
            ORDER BY customer`,
    normalized: `SELECT c.name AS customer, c.email, c.city, count(o.order_id)::int AS orders
                   FROM customers c
                   LEFT JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
                  WHERE c.org_id = $1
                  GROUP BY c.customer_id, c.name, c.email, c.city
                 HAVING count(o.order_id) <= 1
                  ORDER BY customer`,
    explain:
      "In the spreadsheet, a customer who ordered once exists only in that order's rows: delete or correct that order and the customer's name, email and city are gone too. In the normalized design the customer row stays when an order is removed.",
  },
} as const;

export type ComparisonName = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

export async function compareDesigns(sql: Sql, orgId: string, name: ComparisonName) {
  const c = COMPARISONS[name];
  const [flat, normalized] = await sql.transaction([sql.query(c.flat, [orgId]), sql.query(c.normalized, [orgId])], {
    readOnly: true,
  });
  return { comparison: name, anomaly: c.anomaly, rule: c.rule, explanation: c.explain, flat: flat as Row[], normalized: normalized as Row[] };
}

// ── The schema itself ───────────────────────────────────────────────────────

export const SALES_TABLES = ["categories", "customers", "products", "orders", "order_items"] as const;
export type SalesTable = (typeof SALES_TABLES)[number];

export interface TableInfo {
  table: SalesTable;
  purpose: string;
  rowsInYourCompany: number;
  columns: Array<{ name: string; type: string; nullable: boolean; note?: string }>;
  primaryKey: string;
  foreignKeys: string[];
  unique: string[];
  checks: string[];
}

/** Reads the live catalog (not a hand-written copy), so it always matches the migrations. */
export async function describeSchema(sql: Sql, orgId: string): Promise<TableInfo[]> {
  const tables = [...SALES_TABLES];
  const [columns, constraints, counts] = await sql.transaction(
    [
      sql.query(
        `SELECT c.relname AS table, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
                NOT a.attnotnull AS nullable, col_description(c.oid, a.attnum) AS note,
                obj_description(c.oid, 'pg_class') AS purpose
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
           JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
          WHERE c.relname = ANY($1::text[])
          ORDER BY c.relname, a.attnum`,
        [tables],
      ),
      sql.query(
        `SELECT c.relname AS table, k.contype AS kind, pg_get_constraintdef(k.oid) AS definition
           FROM pg_constraint k
           JOIN pg_class c ON c.oid = k.conrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
          WHERE c.relname = ANY($1::text[])
          ORDER BY c.relname, k.contype, k.conname`,
        [tables],
      ),
      sql.query(
        `SELECT 'categories' AS table, count(*)::int AS n FROM categories WHERE org_id = $1
         UNION ALL SELECT 'customers', count(*)::int FROM customers WHERE org_id = $1
         UNION ALL SELECT 'products', count(*)::int FROM products WHERE org_id = $1
         UNION ALL SELECT 'orders', count(*)::int FROM orders WHERE org_id = $1
         UNION ALL SELECT 'order_items', count(*)::int FROM order_items WHERE org_id = $1`,
        [orgId],
      ),
    ],
    { readOnly: true },
  );

  return SALES_TABLES.map((table) => {
    const cols = (columns as Row[]).filter((c) => c.table === table);
    const cons = (constraints as Row[]).filter((c) => c.table === table);
    const defs = (kind: string) => cons.filter((c) => c.kind === kind).map((c) => String(c.definition));
    return {
      table,
      purpose: String(cols[0]?.purpose ?? ""),
      rowsInYourCompany: Number((counts as Row[]).find((r) => r.table === table)?.n ?? 0),
      columns: cols.map((c) => ({
        name: String(c.name),
        type: String(c.type),
        nullable: Boolean(c.nullable),
        ...(c.note ? { note: String(c.note) } : {}),
      })),
      primaryKey: defs("p")[0] ?? "",
      foreignKeys: defs("f"),
      unique: defs("u"),
      checks: defs("c"),
    };
  });
}

/** The ER diagram, kept next to the migrations it describes (also in NOTES.md). */
export const ER_DIAGRAM = `erDiagram
    categories ||--o{ products : "groups"
    customers ||--o{ orders : "places"
    orders ||--|{ order_items : "has lines"
    products ||--o{ order_items : "sold as"
    categories {
        text org_id PK
        bigint category_id PK
        text name "unique per company"
    }
    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email "unique per company"
        text city
    }
    products {
        text org_id PK
        bigint product_id PK
        bigint category_id FK
        text name "unique per company"
        numeric list_price "today's price"
    }
    orders {
        text org_id PK
        bigint order_id PK
        text order_ref "unique per company"
        bigint customer_id FK
        date ordered_at
    }
    order_items {
        text org_id PK
        bigint order_id PK
        smallint line_no PK
        bigint product_id FK
        integer quantity
        numeric unit_price "price at time of sale"
    }`;
