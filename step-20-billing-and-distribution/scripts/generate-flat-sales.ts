/**
 * Writes db/migrations/0002_flat_sales_data.sql: a year of sales for the demo
 * company (Dec 2025 to Nov 2026), exported the way a small distributor keeps
 * them in a spreadsheet: one row per order line, with the customer's and the
 * product's details repeated on every row.
 *
 * The data is generated, but deterministic (a fixed random seed), so the file
 * is the same every time and the tests can rely on it. The mess is on purpose:
 *  - Al-Noor General Store moved from Karachi to Hyderabad in June, but only
 *    rows typed after the move say so (two cities for one customer);
 *  - Madina's name is typed two ways ("&" and "and");
 *  - catalog prices changed on 1 July, so the same product sells at two prices;
 *  - a few rows cram a whole order into one cell ("Black tea 950g; Sugar 1kg");
 *  - Gulshan Mart ordered exactly once, so deleting that row deletes the customer.
 *
 * Run: node scripts/generate-flat-sales.ts
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

// mulberry32: a tiny seeded random generator, so the output never changes.
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = rng(20251201);
const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)]!;
const between = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1));

// [name, category, price until 30 June 2026, price from 1 July 2026] in PKR.
const products: Array<[string, string, number, number]> = [
  ["Black tea 950g", "Beverages", 1450, 1550],
  ["Instant coffee 200g", "Beverages", 1890, 1890],
  ["Mango juice 1L", "Beverages", 360, 390],
  ["Mineral water 1.5L (6-pack)", "Beverages", 540, 540],
  ["Basmati rice 5kg", "Groceries", 2350, 2490],
  ["Sugar 1kg", "Groceries", 155, 155],
  ["Cooking oil 5L", "Groceries", 2780, 2650],
  ["Red lentils 1kg", "Groceries", 420, 420],
  ["Salted crisps 120g", "Snacks", 120, 120],
  ["Chocolate biscuits (12-pack)", "Snacks", 480, 480],
  ["Mixed nuts 250g", "Snacks", 1250, 1250],
  ["Dishwashing liquid 750ml", "Household", 390, 390],
  ["Laundry powder 1kg", "Household", 520, 560],
  ["Paper towels (2 rolls)", "Household", 330, 330],
  ["Bath soap (4-pack)", "Personal care", 560, 560],
  ["Shampoo 400ml", "Personal care", 890, 890],
];

// [name, email, city, weight]. Emails use the reserved .example domain.
const customers: Array<[string, string, string, number]> = [
  ["Al-Noor General Store", "orders@al-noor.example", "Karachi", 6],
  ["Madina Cash & Carry", "buying@madina-cc.example", "Lahore", 7],
  ["City Mart", "purchasing@citymart.example", "Islamabad", 5],
  ["Shaheen Superstore", "orders@shaheen.example", "Rawalpindi", 4],
  ["Fresh Basket", "hello@freshbasket.example", "Karachi", 5],
  ["Green Valley Grocers", "orders@greenvalley.example", "Peshawar", 3],
  ["Royal Traders", "accounts@royaltraders.example", "Faisalabad", 4],
  ["Sea Breeze Mart", "orders@seabreeze.example", "Karachi", 3],
  ["Hilltop Store", "hilltop@hilltop.example", "Abbottabad", 2],
  ["Corner Shop Multan", "corner@cornershop.example", "Multan", 3],
  ["Quetta Wholesale", "orders@quettawholesale.example", "Quetta", 2],
];
const gulshan: [string, string, string] = ["Gulshan Mart", "gulshan@gulshanmart.example", "Karachi"];

// More orders before Eid and Ramadan (Feb to Mar 2026), fewer in the summer.
const monthWeights = [5, 6, 8, 9, 7, 5, 4, 4, 5, 6, 6, 7]; // Dec 2025 .. Nov 2026
const PRICE_CHANGE = "2026-07-01";
const MOVE_DATE = "2026-06-15";

interface Line { product: string; category: string; price: number; qty: number }
interface Order { date: string; customer: [string, string, string]; lines: Line[] }

const orders: Order[] = [];
const weighted = customers.flatMap((c) => Array<typeof c>(c[3]).fill(c));
for (let m = 0; m < 12; m++) {
  const year = m === 0 ? 2025 : 2026;
  const month = m === 0 ? 12 : m;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  for (let i = 0; i < monthWeights[m]! * 3; i++) {
    const date = `${year}-${String(month).padStart(2, "0")}-${String(between(1, days)).padStart(2, "0")}`;
    const [name, email, city] = pick(weighted);
    const lineCount = between(1, 4);
    const chosen = new Set<number>();
    while (chosen.size < lineCount) chosen.add(between(0, products.length - 1));
    const lines = [...chosen].map((p) => {
      const [product, category, before, after] = products[p]!;
      return { product, category, price: date < PRICE_CHANGE ? before : after, qty: between(1, 24) };
    });
    orders.push({ date, customer: [name, email, city], lines });
  }
}
// Gulshan Mart's one and only order.
orders.push({ date: "2026-03-09", customer: gulshan, lines: [{ product: "Sugar 1kg", category: "Groceries", price: 155, qty: 40 }] });
orders.sort((a, b) => a.date.localeCompare(b.date));

const sqlText = (s: string) => `'${s.replaceAll("'", "''")}'`;
const rows: string[] = [];
let multiCellOrders = 0;
orders.forEach((order, index) => {
  const ref = `SO-${1001 + index}`;
  let [name, email, city] = order.customer;
  // The spreadsheet's mess, typed in by hand:
  if (email === "orders@al-noor.example" && order.date >= MOVE_DATE) city = "Hyderabad";
  if (email === "buying@madina-cc.example" && index % 3 === 0) name = "Madina Cash and Carry";

  const values = (product: string, category: string, price: string, qty: string) =>
    `  ('demo', ${sqlText(ref)}, '${order.date}', ${sqlText(name)}, ${sqlText(email)}, ${sqlText(city)}, ${sqlText(product)}, ${sqlText(category)}, ${sqlText(price)}, ${sqlText(qty)})`;

  // Every 25th order with several lines was typed into ONE row (breaks 1NF).
  if (order.lines.length > 1 && index % 25 === 0) {
    multiCellOrders++;
    const join = (f: (l: Line) => string | number) => order.lines.map((l) => String(f(l))).join("; ");
    rows.push(values(join((l) => l.product), join((l) => l.category), join((l) => l.price), join((l) => l.qty)));
  } else {
    for (const l of order.lines) rows.push(values(l.product, l.category, String(l.price), String(l.qty)));
  }
});

const header = `-- 0002: a year of the demo company's sales, as the flat spreadsheet export.
-- GENERATED by scripts/generate-flat-sales.ts (deterministic). Do not edit by hand.
-- ${orders.length} orders, ${rows.length} rows, ${multiCellOrders} rows with several products in one cell.
-- The org_id 'demo' is a placeholder company: real companies are Better Auth
-- organization IDs, and scripts/seed-company.ts copies this data into one.

INSERT INTO staging.flat_sales
  (org_id, order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity)
VALUES
`;
writeFileSync(join(import.meta.dirname, "..", "db", "migrations", "0002_flat_sales_data.sql"), header + rows.join(",\n") + ";\n");
console.log(`Wrote ${orders.length} orders as ${rows.length} rows (${multiCellOrders} multi-product cells).`);
