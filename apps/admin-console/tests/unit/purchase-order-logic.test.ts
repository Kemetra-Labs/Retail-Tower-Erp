import type { PurchaseOrder } from "@/lib/purchase-order-queries";
import {
  buildOrder,
  isOverdue,
  linesFromOrder,
  overOrderLines,
  overdueFirst,
  replayOrNew,
  withAcceptedExtra,
} from "@/lib/purchaseOrderLogic";
import { buildReceipt, classifyWrite } from "@/lib/purchasingLogic";
import { describe, expect, test } from "vitest";

/** RTV-59 the pure purchase order rules. */

const line = {
  key: "l1",
  productId: "p1",
  productName: "Oil",
  quantity: "٣",
  unit: "bottle",
  unitCost: "10.5",
};
const draft = { supplierId: "s1", orderDate: "2026-12-10", expectedDate: "", lines: [line] };

describe("a new order", () => {
  test("sends exact strings, with no expected date when none is set", () => {
    expect(buildOrder(draft, "2026-12-10").body).toEqual({
      supplierId: "s1",
      orderDate: "2026-12-10",
      lines: [{ tenantProductRef: "p1", quantity: "3", stockingUnit: "bottle", unitCost: "10.5" }],
    });
  });

  test("refuses a future order date and an expected date before it", () => {
    expect(buildOrder(draft, "2026-12-09").errors.orderDate).toBe(
      "purchaseOrders.errors.orderInFuture",
    );
    expect(buildOrder({ ...draft, expectedDate: "2026-12-09" }, "2026-12-10").errors).toEqual({
      expectedDate: "purchaseOrders.errors.expectedBeforeOrder",
    });
    expect(buildOrder({ ...draft, lines: [] }, "2026-12-10").errors.lines).toBe(
      "purchasing.errors.noLines",
    );
  });
});

const order = (orderId: string, status: string, expectedDate: string | null) =>
  ({ orderId, status, expectedDate }) as PurchaseOrder;

describe("overdue", () => {
  test("only an order still expecting goods, after its date; the longest overdue first", () => {
    expect(isOverdue(order("a", "open", "2026-12-09"), "2026-12-10")).toBe(true);
    expect(isOverdue(order("a", "open", "2026-12-10"), "2026-12-10")).toBe(false);
    expect(isOverdue(order("a", "closed", "2026-12-01"), "2026-12-10")).toBe(false);
    const rows = [
      order("new", "open", null),
      order("late", "partly_received", "2026-12-08"),
      order("later", "open", "2026-12-20"),
      order("latest", "open", "2026-12-01"),
    ];
    expect(overdueFirst(rows, "2026-12-10").map((o) => o.orderId)).toEqual([
      "latest",
      "late",
      "new",
      "later",
    ]);
  });
});

const trim = (v: string) => v.replace(/\.0+$/, "");

describe("receiving against an order", () => {
  test("fills one line per order line with something left", () => {
    const filled = linesFromOrder(
      {
        lines: [
          { lineRef: "o1", tenantProductRef: "p1", onTheWayQuantity: "0", unitCost: "1" },
          { lineRef: "o2", tenantProductRef: "p2", onTheWayQuantity: "4.0000", unitCost: "2" },
        ],
      } as PurchaseOrder,
      trim,
    );
    expect(filled.map((l) => [l.orderLineRef, l.quantity])).toEqual([["o2", "4"]]);
  });

  const receipt = {
    supplierId: "s1",
    businessDate: "2026-12-10",
    supplierDeliveryNote: "",
    note: "",
    lines: [{ ...line, orderLineRef: "o1" }],
    order: { orderId: "ord", orderDate: "2026-12-10" },
  };

  test("names the order and its line", () => {
    expect(buildReceipt(receipt).body).toMatchObject({
      purchaseOrderId: "ord",
      lines: [{ orderLineRef: "o1", quantity: "3" }],
    });
  });

  test("is not dated before the order and keeps at least one ordered item", () => {
    expect(buildReceipt({ ...receipt, businessDate: "2026-12-09" }).errors.businessDate).toBe(
      "purchaseOrders.errors.receiptBeforeOrder",
    );
    expect(buildReceipt({ ...receipt, lines: [line] }).errors.lines).toBe(
      "purchaseOrders.errors.noOrderedLine",
    );
  });

  test("adds the accepted extra only to the lines the server named", () => {
    const body = buildReceipt(receipt).body;
    if (!body) throw new Error("not built");
    const over = overOrderLines([{ orderLineRef: "o1", leftQuantity: "1", extraQuantity: "2" }]);
    const accepted = withAcceptedExtra(body, over);
    expect(accepted.lines[0]?.acceptedExtraQuantity).toBe("2");
    expect(overOrderLines([{ orderLineRef: "o1" }])).toEqual([]);
    expect(overOrderLines(undefined)).toEqual([]);
    // The same receipt typed again is the unclear one; any change is a new one.
    expect(replayOrNew(body, accepted)).toBe(accepted);
    const changed = { ...body, businessDate: "2026-12-11" };
    expect(replayOrNew(changed, accepted)).toBe(changed);
    expect(replayOrNew(body, undefined)).toBe(body);
  });
});

test("every order refusal has its own words", () => {
  for (const [status, code] of [
    [422, "purchase_orders_off"],
    [409, "purchase_orders_open"],
    [422, "order_not_open"],
    [422, "order_has_receipts"],
    [422, "order_mismatch"],
    [422, "receipt_exceeds_order"],
  ] as const) {
    const outcome = classifyWrite(status, code);
    expect(outcome.kind).toBe("refused");
    expect(outcome.kind !== "ok" && outcome.messageKey).toMatch(/^purchaseOrders\.errors\./);
  }
});
