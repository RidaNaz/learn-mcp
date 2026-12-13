/**
 * Loads sample inventory into one company, so a signed-in account has stock to
 * ask about. Two different datasets, so the same question gives different
 * answers in two companies (a distributor of groceries, a hardware retailer).
 * Every name and number is made up.
 *
 *   npm run db:seed -- <organizationId> [distributor|hardware]   shared dev database
 *   npm run db:seed:prod -- <organizationId> [distributor|hardware]   shared live database
 *   add --database HYPERDRIVE_ENTERPRISE   a dedicated company's database instead
 *
 * The organization ID is the company's ID in the auth database (D1):
 *   npx cf d1 query <AUTH_DATABASE_ID> --sql "SELECT id, name FROM organization"
 *
 * It runs as the Neon OWNER role (migrations and seeding only), is safe to run
 * twice (a company that already has products is left alone), and never
 * touches another company's rows.
 */
import { describeTarget, ownerPool, ownerUrl, targetFromArgs } from "./db.ts";

interface SeedProduct {
  sku: string;
  name: string;
  unit: string;
  cost: number;
  reorderPoint: number;
  reorderQty: number;
  supplier: number; // index into suppliers
  onHand: number; // the stock level after the movements below
  sold: number; // units sold since the opening count
}
interface Dataset {
  suppliers: Array<{ name: string; contact: string; leadDays: number; terms: string }>;
  products: SeedProduct[];
}

const DATASETS: Record<string, Dataset> = {
  distributor: {
    suppliers: [
      { name: "Al-Noor Foods", contact: "Orders desk, 042-555-0101", leadDays: 5, terms: "Net 30" },
      { name: "Karachi Packaging", contact: "Sales, 021-555-0102", leadDays: 3, terms: "Net 15" },
      { name: "Sunrise Beverages", contact: "Dispatch, 051-555-0103", leadDays: 7, terms: "Net 30" },
      { name: "Metro Wholesale", contact: "Account manager, 042-555-0104", leadDays: 10, terms: "Cash on delivery" },
    ],
    products: [
      { sku: "RICE-5K", name: "Basmati rice 5 kg", unit: "bag", cost: 1450, reorderPoint: 40, reorderQty: 200, supplier: 0, onHand: 18, sold: 260 },
      { sku: "FLOUR-10K", name: "Wheat flour 10 kg", unit: "bag", cost: 1320, reorderPoint: 50, reorderQty: 250, supplier: 0, onHand: 160, sold: 190 },
      { sku: "OIL-5L", name: "Cooking oil 5 litre", unit: "tin", cost: 2650, reorderPoint: 30, reorderQty: 120, supplier: 0, onHand: 22, sold: 140 },
      { sku: "SUGAR-1K", name: "Sugar 1 kg", unit: "bag", cost: 165, reorderPoint: 200, reorderQty: 1000, supplier: 3, onHand: 640, sold: 900 },
      { sku: "TEA-450", name: "Black tea 450 g", unit: "pack", cost: 690, reorderPoint: 60, reorderQty: 240, supplier: 2, onHand: 75, sold: 210 },
      { sku: "COLA-1L", name: "Cola 1 litre (12 pack)", unit: "case", cost: 1320, reorderPoint: 25, reorderQty: 100, supplier: 2, onHand: 9, sold: 130 },
      { sku: "WATER-1.5", name: "Mineral water 1.5 litre (6 pack)", unit: "case", cost: 420, reorderPoint: 40, reorderQty: 160, supplier: 2, onHand: 210, sold: 180 },
      { sku: "BOX-S", name: "Carton box, small", unit: "each", cost: 38, reorderPoint: 300, reorderQty: 2000, supplier: 1, onHand: 1450, sold: 1100 },
      { sku: "BOX-L", name: "Carton box, large", unit: "each", cost: 72, reorderPoint: 150, reorderQty: 1000, supplier: 1, onHand: 90, sold: 700 },
      { sku: "TAPE-48", name: "Packing tape 48 mm", unit: "roll", cost: 95, reorderPoint: 100, reorderQty: 600, supplier: 1, onHand: 240, sold: 380 },
      { sku: "LENTIL-1K", name: "Red lentils 1 kg", unit: "bag", cost: 380, reorderPoint: 80, reorderQty: 400, supplier: 3, onHand: 310, sold: 260 },
      { sku: "SALT-800", name: "Iodized salt 800 g", unit: "pack", cost: 48, reorderPoint: 150, reorderQty: 800, supplier: 3, onHand: 520, sold: 410 },
    ],
  },
  hardware: {
    suppliers: [
      { name: "Faisal Tools Trading", contact: "Counter sales, 042-555-0201", leadDays: 4, terms: "Net 30" },
      { name: "Indus Paints", contact: "Dealer desk, 021-555-0202", leadDays: 6, terms: "Net 45" },
      { name: "Bolt & Nut Works", contact: "Orders, 051-555-0203", leadDays: 2, terms: "Net 15" },
    ],
    products: [
      { sku: "HAMMER-16", name: "Claw hammer 16 oz", unit: "each", cost: 780, reorderPoint: 10, reorderQty: 40, supplier: 0, onHand: 31, sold: 29 },
      { sku: "DRILL-13", name: "Cordless drill 13 mm", unit: "each", cost: 11800, reorderPoint: 5, reorderQty: 12, supplier: 0, onHand: 3, sold: 14 },
      { sku: "SAW-HAND", name: "Hand saw 18 inch", unit: "each", cost: 640, reorderPoint: 8, reorderQty: 30, supplier: 0, onHand: 17, sold: 20 },
      { sku: "PAINT-W4", name: "White emulsion paint 4 L", unit: "tin", cost: 3350, reorderPoint: 20, reorderQty: 80, supplier: 1, onHand: 12, sold: 96 },
      { sku: "PAINT-B1", name: "Wood varnish 1 L", unit: "tin", cost: 1250, reorderPoint: 15, reorderQty: 60, supplier: 1, onHand: 44, sold: 38 },
      { sku: "BRUSH-3", name: "Paint brush 3 inch", unit: "each", cost: 190, reorderPoint: 30, reorderQty: 150, supplier: 1, onHand: 85, sold: 120 },
      { sku: "SCREW-50", name: "Wood screws 50 mm (box of 100)", unit: "box", cost: 260, reorderPoint: 40, reorderQty: 200, supplier: 2, onHand: 28, sold: 310 },
      { sku: "BOLT-M10", name: "Hex bolt M10 (box of 50)", unit: "box", cost: 540, reorderPoint: 20, reorderQty: 100, supplier: 2, onHand: 66, sold: 70 },
      { sku: "NAIL-75", name: "Nails 75 mm, 1 kg", unit: "pack", cost: 310, reorderPoint: 25, reorderQty: 120, supplier: 2, onHand: 90, sold: 105 },
    ],
  },
};

const target = targetFromArgs();
const args = process.argv.slice(2).filter((a, i, all) => a !== "--database" && all[i - 1] !== "--database");
const orgId = args[0];
const datasetName = args[1] ?? "distributor";
if (!orgId || !/^[A-Za-z0-9_-]{1,64}$/.test(orgId) || orgId === "demo") {
  console.error("Usage: npm run db:seed -- <organizationId> [distributor|hardware]   (id: letters, digits, _ and -, up to 64)");
  process.exit(1);
}
const data = DATASETS[datasetName];
if (!data) {
  console.error(`Unknown dataset "${datasetName}". Choose one of: ${Object.keys(DATASETS).join(", ")}.`);
  process.exit(1);
}

const pool = ownerPool(target);
const client = await pool.connect();
try {
  await client.query("BEGIN");
  const existing = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.product WHERE org_id = $1`, [orgId]);
  if (existing.rows[0]!.n > 0) {
    await client.query("ROLLBACK");
    console.log(`Company ${orgId} already has products; nothing was changed.`);
  } else {
    const supplierIds: number[] = [];
    for (const s of data.suppliers) {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO public.supplier (org_id, name, contact, lead_time_days, payment_terms) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [orgId, s.name, s.contact, s.leadDays, s.terms],
      );
      supplierIds.push(Number(rows[0]!.id));
    }
    const productIds = new Map<string, number>();
    for (const p of data.products) {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO public.product (org_id, sku, name, unit, unit_cost, reorder_point, reorder_quantity, supplier_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [orgId, p.sku, p.name, p.unit, p.cost, p.reorderPoint, p.reorderQty, supplierIds[p.supplier]],
      );
      const id = Number(rows[0]!.id);
      productIds.set(p.sku, id);
      // The opening count, then the sales since: the ledger adds up to onHand.
      await client.query(
        `INSERT INTO public.stock_movement (org_id, product_id, quantity, reason, note, request_key, user_id) VALUES ($1, $2, $3, 'count', 'Opening count', $4, 'seed')`,
        [orgId, id, p.onHand + p.sold, `seed-${datasetName}-${p.sku}-open`],
      );
      if (p.sold > 0) {
        await client.query(
          `INSERT INTO public.stock_movement (org_id, product_id, quantity, reason, note, request_key, user_id) VALUES ($1, $2, $3, 'sale', 'Sales since the count', $4, 'seed')`,
          [orgId, id, -p.sold, `seed-${datasetName}-${p.sku}-sales`],
        );
      }
    }

    // Purchase orders in each state, for the first two suppliers' low products.
    const low = data.products.filter((p) => p.onHand <= p.reorderPoint);
    const orderFor = async (supplier: number, status: string, lines: SeedProduct[]) => {
      const stamps = {
        draft: "NULL, NULL, NULL, NULL",
        submitted: "now() - interval '2 days', NULL, NULL, NULL",
        approved: "now() - interval '3 days', now() - interval '2 days', NULL, NULL",
        received: "now() - interval '9 days', now() - interval '8 days', now() - interval '3 days', NULL",
      }[status];
      const approved = status === "approved" || status === "received";
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO public.purchase_order (org_id, supplier_id, status, created_by, approved_by, submitted_at, approved_at, received_at, cancelled_at)
         VALUES ($1, $2, $3, 'seed', $4, ${stamps}) RETURNING id`,
        [orgId, supplierIds[supplier], status, approved ? "seed" : null],
      );
      const poId = Number(rows[0]!.id);
      for (const p of lines) {
        const qty = p.reorderQty;
        await client.query(
          `INSERT INTO public.purchase_order_line (org_id, po_id, product_id, quantity, unit_cost, received_quantity) VALUES ($1, $2, $3, $4, $5, $6)`,
          [orgId, poId, productIds.get(p.sku), qty, p.cost, status === "received" ? qty : 0],
        );
        if (status === "received") {
          await client.query(
            `INSERT INTO public.stock_movement (org_id, product_id, quantity, reason, po_id, note, request_key, user_id) VALUES ($1, $2, $3, 'receipt', $4, 'Delivery received', $5, 'seed')`,
            [orgId, productIds.get(p.sku), qty, poId, `seed-${datasetName}-po${poId}-${p.sku}`],
          );
        }
      }
    };
    const notLow = data.products.filter((p) => p.onHand > p.reorderPoint);
    // One order for each state, each for one product from that product's own supplier.
    await orderFor(low[0]!.supplier, "approved", [low[0]!]);
    await orderFor(notLow[0]!.supplier, "received", [notLow[0]!]);
    await orderFor(low[low.length - 1]!.supplier, "draft", [low[low.length - 1]!]);
    await orderFor(notLow[notLow.length - 1]!.supplier, "submitted", [notLow[notLow.length - 1]!]);

    await client.query("COMMIT");
    console.log(
      `Loaded the "${datasetName}" dataset into company ${orgId} on ${describeTarget(ownerUrl(target))}: ${data.suppliers.length} suppliers, ${data.products.length} products, ${low.length} below their reorder point.`,
    );
  }
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  client.release();
  await pool.end();
}
