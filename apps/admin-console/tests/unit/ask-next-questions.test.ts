import { SALES_NEXT, TEMPLATE_CHIPS } from "@/ai-manager-sales/managerSalesLogic";
import { CATALOG_NEXT, catalogChipsFor } from "@/catalog-ask/catalogAskLogic";
import { OPS_NEXT, opsChipsFor } from "@/sale-sync/ask/opsAskLogic";
import { SHIFT_NEXT, chipsFor } from "@/shift-closes/ask/shiftAskLogic";
import { STOCK_NEXT, stockChipsFor } from "@/stock-ask/stockAskLogic";
import { expect, test } from "vitest";

/** RTV-78: a next question is one a screen really offers, never the one just answered, never twice. */
const ids = (chips: readonly { id: string }[]) => chips.map((c) => c.id);
const AREAS: ReadonlyArray<[string, Readonly<Record<string, readonly string[]>>, string[]]> = [
  ["sales", SALES_NEXT, ids(TEMPLATE_CHIPS)],
  [
    "shifts",
    SHIFT_NEXT,
    ids([...chipsFor(null, true), ...chipsFor({ shiftId: "x", storeId: "y" }, true)]),
  ],
  [
    "sync",
    OPS_NEXT,
    ids([
      ...opsChipsFor({ kind: "sync", storeId: "", valid: true }, true),
      ...opsChipsFor({ kind: "sale", saleRef: "r", storeId: "s" }, true),
    ]),
  ],
  [
    "stock",
    STOCK_NEXT,
    ids([
      ...stockChipsFor({ storeId: null, productId: null }),
      ...stockChipsFor({ storeId: "s", productId: "p" }),
    ]),
  ],
  [
    "catalog",
    CATALOG_NEXT,
    ids([
      ...catalogChipsFor({ kind: "products" }, "owner"),
      ...catalogChipsFor({ kind: "import", batchId: "b" }, "owner"),
    ]),
  ],
];

test.each(AREAS)("%s", (_, next, offered) => {
  for (const [answered, following] of Object.entries(next)) {
    expect(offered, answered).toContain(answered);
    expect(following, answered).not.toContain(answered);
    expect(new Set(following).size, answered).toBe(following.length);
    for (const id of following) expect(offered, `${answered} -> ${id}`).toContain(id);
  }
});

test("a question that needs more than the answered one had is never next", () => {
  // C-05 needs days; the closes questions need a picked store, which the open-shifts summary does not.
  expect(Object.values(CATALOG_NEXT).flat()).not.toContain("C-05");
  expect(SHIFT_NEXT["T-S5"]).toEqual(["T-S8"]);
});
