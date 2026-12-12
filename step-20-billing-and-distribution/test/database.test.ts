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
  it("recorded all twenty-two numbered migrations, once each, in order", async () => {
    const rows = await owner().query(`SELECT version, name FROM public.schema_migrations ORDER BY applied_at, version`);
    expect(rows.map((r) => r.version)).toEqual(["0001", "0002", "0003", "0004", "0005", "0006", "0007", "0008", "0009", "0010", "0011", "0012", "0013", "0014", "0015", "0016", "0017", "0018", "0019", "0020", "0021", "0022"]);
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

// Step 8: policy passages and their embeddings live under the same forced
// row-level security as the sales tables (migration 0011).
describe("policy passages and embeddings (0011) stay inside one company", () => {
  /** A pgvector literal with `n` numbers. */
  const vector = (n: number, x = 0.01) => `[${Array.from({ length: n }, () => x).join(",")}]`;
  const addDocument = (orgId: string, writeAs: string) =>
    asApp(
      orgId,
      `WITH d AS (INSERT INTO public.policy_documents (org_id, document_id, title, updated_by) VALUES ($1, 'discounts', 'Discounts', 'test') RETURNING org_id)
       INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding, embedding_model)
       SELECT org_id, 'discounts', 1, 'New customers may get at most 10% off.', $2::vector, 'test' FROM d`,
      [writeAs, vector(1024)],
    );

  it("app_rw can add its own company's passage, and no other company (or no company) can see it", async () => {
    await addDocument(acme, acme);
    const own = await asApp(acme, `SELECT count(*)::int AS n FROM public.policy_passages WHERE org_id = $1`, [acme]);
    expect(own).toEqual([{ n: 1 }]);
    // Bolt asks for Acme's rows by name: the policy hides them anyway.
    const other = await asApp(bolt, `SELECT count(*)::int AS n FROM public.policy_passages WHERE org_id = $1`, [acme]);
    expect(other).toEqual([{ n: 0 }]);
    const none = await asApp(null, `SELECT count(*)::int AS n FROM public.policy_passages`);
    expect(none).toEqual([{ n: 0 }]);
  });

  it("app_rw can't write a document or passage for another company (WITH CHECK)", async () => {
    await expect(addDocument(bolt, acme)).rejects.toThrow(/row-level security/);
  });

  it("a vector must have exactly 1,024 numbers", async () => {
    await expect(
      owner().query(
        `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, 'discounts', 2, 'x', $2::vector, 'test')`,
        [acme, vector(3)],
      ),
    ).rejects.toThrow(/expected 1024 dimensions/);
  });

  it.each([
    ["moving a passage to another company", `UPDATE public.policy_passages SET org_id = 'x' WHERE org_id = $1`],
    ["moving a document to another company", `UPDATE public.policy_documents SET org_id = 'x' WHERE org_id = $1`],
    ["renaming a document", `UPDATE public.policy_documents SET document_id = 'x' WHERE org_id = $1`],
    ["deleting a document row directly", `DELETE FROM public.policy_documents WHERE org_id = $1`],
    ["TRUNCATE", `TRUNCATE public.policy_passages`],
  ])("is refused: %s", async (_label, statement) => {
    await expect(asApp(acme, statement, statement.includes("$1") ? [acme] : [])).rejects.toThrow(/permission denied/);
  });

  // 0012: the HNSW indexes must use cosine distance, the `<=>` the searches use,
  // or the planner can never pick them.
  it("both embeddings have an HNSW index for cosine distance (0012)", async () => {
    const rows = await owner().query(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexdef LIKE '%USING hnsw%' ORDER BY indexname`,
    );
    expect(rows.map((r) => r.indexname)).toEqual(["policy_passages_embedding_hnsw", "products_description_embedding_hnsw"]);
    for (const r of rows) expect(r.indexdef).toMatch(/vector_cosine_ops/);
  });

  it("every sample product has a description, and a newly seeded company gets them too", async () => {
    const rows = await owner().query(
      `SELECT org_id, count(*)::int AS n, count(description)::int AS described FROM public.products WHERE org_id = ANY($1) GROUP BY org_id ORDER BY org_id`,
      [["demo", acme]],
    );
    expect(rows.map((r) => [r.n, r.described])).toEqual([[17, 17], [17, 17]]);
  });
});
