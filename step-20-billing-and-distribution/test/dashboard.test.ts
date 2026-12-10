/**
 * Step 19: the pure rules of the dashboard (src/dashboard.ts): what "the
 * period before" is, when a change is not shown, the straight-line projection
 * and when it refuses, and how a question's columns are typed for the table.
 */
import { describe, expect, it } from "vitest";
import { addMonths, columnsFor, labelOf, linearProjection, monthsBetween, percentChange, previousPeriod } from "../src/dashboard";

describe("previousPeriod", () => {
  it("is the period of the same length that ends the day before", () => {
    expect(previousPeriod({ from: "2026-07-01", to: "2026-09-30" })).toEqual({ from: "2026-03-31", to: "2026-06-30" });
    expect(previousPeriod({ from: "2026-11-01", to: "2026-11-30" })).toEqual({ from: "2026-10-02", to: "2026-10-31" });
    expect(previousPeriod({ from: "2026-03-01", to: "2026-03-01" })).toEqual({ from: "2026-02-28", to: "2026-02-28" });
  });
});

describe("percentChange", () => {
  it("rounds to one decimal, and is null when there is nothing earlier or a number is not finite", () => {
    expect(percentChange(125, 100)).toBe(25);
    expect(percentChange(90, 120)).toBe(-25);
    expect(percentChange(1, 3)).toBe(-66.7);
    expect(percentChange(50, 0)).toBeNull();
    expect(percentChange(Number.NaN, 10)).toBeNull();
  });
});

describe("months", () => {
  it("add and span across a year end", () => {
    expect(addMonths("2026-11", 3)).toBe("2027-02");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(monthsBetween("2026-10", "2027-01")).toEqual(["2026-10", "2026-11", "2026-12", "2027-01"]);
  });
});

describe("linearProjection", () => {
  const rising = ["2026-06", "2026-07", "2026-08", "2026-09"].map((month, i) => ({ month, revenue: 1000 + i * 100 }));

  it("continues a straight trend from the month after the last one", () => {
    expect(linearProjection(rising, "2026-09", 2)).toEqual([
      { month: "2026-10", revenue: 1400 },
      { month: "2026-11", revenue: 1500 },
    ]);
  });

  it("counts a month with no sales as zero instead of skipping it", () => {
    const gap = [{ month: "2026-07", revenue: 600 }, { month: "2026-09", revenue: 900 }, { month: "2026-10", revenue: 900 }];
    // 600, 0, 900, 900 projects 1050. Skipping the empty month (600, 900, 900) would give 1100.
    expect(linearProjection(gap, "2026-10", 1)).toEqual([{ month: "2026-11", revenue: 1050 }]);
  });

  it("never goes below zero, and caps how far ahead it goes", () => {
    const falling = ["2026-06", "2026-07", "2026-08"].map((month, i) => ({ month, revenue: 300 - i * 140 }));
    expect(linearProjection(falling, "2026-08", 3)!.every((p) => p.revenue >= 0)).toBe(true);
    expect(linearProjection(rising, "2026-09", 99)).toHaveLength(6);
    expect(linearProjection(rising, "2026-09", 0)).toHaveLength(1);
  });

  it("refuses with too little history, or with history that is all empty", () => {
    expect(linearProjection([], "2026-09", 3)).toBeNull();
    expect(linearProjection(rising.slice(0, 2), "2026-07", 3)).toBeNull();
    expect(linearProjection([{ month: "2026-07", revenue: 0 }, { month: "2026-08", revenue: 0 }, { month: "2026-09", revenue: 0 }], "2026-09", 3)).toBeNull();
  });
});

describe("columnsFor", () => {
  it("types each column from its name and values", () => {
    expect(columnsFor([{ product: "Tea", units_sold: 7, revenue: 300.5, last_order_date: "2026-10-01", share_percent: 12.5 }])).toEqual([
      { key: "product", label: "Product", kind: "text" },
      { key: "units_sold", label: "Units sold", kind: "number" },
      { key: "revenue", label: "Revenue", kind: "pkr" },
      { key: "last_order_date", label: "Last order date", kind: "date" },
      { key: "share_percent", label: "Share percent", kind: "number" },
    ]);
  });

  it("has no columns for no rows, and labels any key", () => {
    expect(columnsFor([])).toEqual([]);
    expect(labelOf("average_order_value")).toBe("Average order value");
  });
});
