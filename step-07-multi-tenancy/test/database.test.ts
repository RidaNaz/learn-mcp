/**
 * The database enforces the design itself, not just the tools: migrations ran
 * once and in order, constraints reject bad rows, foreign keys can't cross
 * companies, and the Worker's role can only do what the tools need.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asApp, dropCompany, owner, seedCompany } from "./neon";

const acme = `test-acme-${crypto.randomUUID().slice(0, 8)}`;
const bolt = `test-bolt-${crypto.randomUUID().slice(0, 8)}`;

beforeAll(async () => {
  await seedCompany(acme);
  await seedCompany(bolt);
});
afterAll(async () => {
  await dropCompany(acme);
  await dropCompany(bolt);
});

describe("migrations", () => {
  it("recorded all ten numbered migrations, once each, in order", async () => {
    const rows = await owner().query(`SELECT version, name FROM public.schema_migrations ORDER BY applied_at, version`);
    expect(rows.map((r) => r.version)).toEqual(["0001", "0002", "0003", "0004", "0005", "0006", "0007", "0008", "0009", "0010"]);
    expect(rows.map((r) => r.name)).toContain("0005_third_normal_form.sql");
  });

  it("seeding a company twice changes nothing the second time", async () => {
    expect(await seedCompany(acme)).toBe(0);
    const [{ n }] = (await owner().query(`SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1`, [acme])) as [{ n: number }];
    expect(n).toBe(217);
  });
});

describe("constraints enforce the rules", () => {
  const expectRejected = async (statement: string, params: unknown[], message: RegExp) => {
    await expect(owner().query(statement, params)).rejects.toThrow(message);
  };

  it("an order can't point at another company's customer (the company is in every foreign key)", async () => {
    const [boltCustomer] = await owner().query(`SELECT customer_id FROM public.customers WHERE org_id = $1 LIMIT 1`, [bolt]);
    await expectRejected(
      `INSERT INTO public.orders (org_id, order_ref, customer_id, ordered_at) VALUES ($1, 'SO-9999', $2, '2026-12-01')`,
      [acme, boltCustomer!.customer_id],
      /foreign key/,
    );
  });

  it("one customer per email within a company, but two companies may share a customer's email", async () => {
    await expectRejected(
      `INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, 'Copy', 'orders@al-noor.example', 'Karachi')`,
      [acme],
      /duplicate key/,
    );
    const both = await owner().query(`SELECT org_id FROM public.customers WHERE email = 'orders@al-noor.example' AND org_id = ANY($1)`, [[acme, bolt]]);
    expect(both).toHaveLength(2);
  });

  it("rejects a zero quantity, a negative price and a malformed email", async () => {
    const [line] = await owner().query(`SELECT order_id, product_id FROM public.order_items WHERE org_id = $1 LIMIT 1`, [acme]);
    await expectRejected(
      `UPDATE public.order_items SET quantity = 0 WHERE org_id = $1 AND order_id = $2 AND product_id = $3`,
      [acme, line!.order_id, line!.product_id],
      /check constraint/,
    );
    await expectRejected(`UPDATE public.products SET list_price = -1 WHERE org_id = $1`, [acme], /check constraint/);
    await expectRejected(
      `INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, 'Bad', 'not-an-email', 'Lahore')`,
      [acme],
      /check constraint/,
    );
  });

  it("a product appears once per order", async () => {
    const [line] = await owner().query(`SELECT order_id, product_id FROM public.order_items WHERE org_id = $1 LIMIT 1`, [acme]);
    await expectRejected(
      `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, $2, 99, $3, 1, 1)`,
      [acme, line!.order_id, line!.product_id],
      /duplicate key/,
    );
  });
});

describe("the Worker's database role (app_rw) can read, insert orders, and nothing more", () => {
  it("connects as app_rw and reads its company's sales", async () => {
    const [row] = await asApp(acme, `SELECT current_user AS who, count(*)::int AS n FROM public.orders WHERE org_id = $1`, [acme]);
    expect(row).toEqual({ who: "app_rw", n: 217 });
  });

  it.each([
    ["DELETE", `DELETE FROM public.orders WHERE org_id = $1`],
    ["UPDATE", `UPDATE public.products SET list_price = 0 WHERE org_id = $1`],
    ["INSERT a category", `INSERT INTO public.categories (org_id, name) VALUES ($1, 'Hacked')`],
    ["INSERT a customer", `INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, 'X', 'x@x.example', 'Lahore')`],
    ["TRUNCATE", `TRUNCATE public.order_items`],
    ["the seeding function", `SELECT public.copy_demo_company($1)`],
    ["the migrations table", `SELECT * FROM public.schema_migrations WHERE $1 <> ''`],
    ["a step 5 staging table", `SELECT * FROM staging.sales_1nf WHERE org_id = $1`],
    ["creating a table", `CREATE TABLE public.sneaky (id int)`],
  ])("is refused: %s", async (_label, statement) => {
    await expect(asApp(acme, statement, statement.includes("$1") ? [acme] : [])).rejects.toThrow(/permission denied/);
  });
});
