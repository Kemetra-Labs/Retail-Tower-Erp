import {
  DEFAULT_RESULT_CLASS,
  STOCK_RESULT_CLASSES,
  resultClassFilter,
  resultDetail,
  resultTone,
} from "@/lib/stockRunLogic";
import { describe, expect, test } from "vitest";

describe("stock reconciliation results (RTV-41)", () => {
  test("the list opens on what differs, and all shows every result", () => {
    expect(resultClassFilter(null)).toBe(DEFAULT_RESULT_CLASS);
    expect(resultClassFilter("nonsense")).toBe("quantity_divergence");
    expect(resultClassFilter("all")).toBe("");
    for (const cls of STOCK_RESULT_CLASSES) expect(resultClassFilter(cls)).toBe(cls);
  });

  test("an unknown class is not given a known tone", () => {
    expect(resultTone("quantity_divergence")).toBe("crit");
    expect(resultTone("match")).toBe("info");
    expect(resultTone("a_future_class")).toBe("unknown");
  });

  test("a free detail object is read defensively", () => {
    expect(resultDetail({ mismatchClass: "match", detail: null })).toEqual({
      reasons: [],
      expected: null,
      itemRef: null,
      batchRef: null,
      unit: null,
      erpUnit: null,
      untrackedSwitchDifference: false,
      uncountable: false,
      coveredByCount: false,
    });
    const read = resultDetail({
      mismatchClass: "quantity_divergence",
      detail: {
        reasons: ["erp_book_differs", 7],
        expected_erp_book: "4.000000",
        erpnext_item_ref: "ITEM-1",
        erpnext_batch_ref: "",
        operational_unit: "kg",
        erpnext_stock_uom: "Nos",
      } as never,
    });
    expect(read).toMatchObject({
      reasons: ["erp_book_differs"],
      expected: "4.000000",
      itemRef: "ITEM-1",
      batchRef: null,
      unit: "kg",
      erpUnit: "Nos",
    });
  });

  test("an old difference with no reason of its own is the batch or serial one", () => {
    const untracked = (detail: Record<string, unknown>) =>
      resultDetail({ mismatchClass: "quantity_divergence", detail: detail as never })
        .untrackedSwitchDifference;
    expect(untracked({ switch_difference: "3.000000" })).toBe(true);
    expect(untracked({ switch_difference: "0.000000" })).toBe(false);
    expect(
      untracked({ switch_difference: "3.000000", reasons: ["not_settled_since_switch"] }),
    ).toBe(false);
  });

  test("the expected figure shows only where the run found ERPNext holding something else", () => {
    const expected = (reasons: string[]) =>
      resultDetail({
        mismatchClass: "quantity_divergence",
        detail: { reasons, expected_erp_book: "9" } as never,
      }).expected;
    expect(expected(["erp_book_differs"])).toBe("9");
    expect(expected(["pending_covered_by_count"])).toBeNull();
    expect(expected(["not_settled_since_switch"])).toBeNull();
    expect(expected(["erp_book_differs", "not_settled_since_switch"])).toBeNull();
    expect(expected([])).toBeNull();
  });

  test("an old difference of a batch or serial product hides the expected figure too", () => {
    const serial = resultDetail({
      mismatchClass: "quantity_divergence",
      detail: {
        reasons: ["erp_book_differs"],
        switch_difference: "-4",
        expected_erp_book: "14",
      } as never,
    });
    expect(serial.expected).toBeNull();
    expect(serial.uncountable).toBe(true);
  });

  test("a per-batch line sends no reasons: its divergence is ERPNext's book", () => {
    const line = (mismatchClass: "quantity_divergence" | "expected_pending_erp") =>
      resultDetail({
        mismatchClass,
        detail: {
          grain: "tracking_identity",
          erpnext_batch_ref: "B-7",
          expected_erp_book: "13",
        } as never,
      });
    expect(line("quantity_divergence")).toMatchObject({
      reasons: ["erp_book_differs"],
      expected: "13",
      uncountable: true,
    });
    expect(line("expected_pending_erp")).toMatchObject({ reasons: [], expected: null });
  });

  test("a count covers only a quantity divergence: a negative balance keeps its label", () => {
    const covered = (mismatchClass: "quantity_divergence" | "negative_balance_flagged") =>
      resultDetail({ mismatchClass, detail: { reasons: ["pending_covered_by_count"] } as never })
        .coveredByCount;
    expect(covered("quantity_divergence")).toBe(true);
    expect(covered("negative_balance_flagged")).toBe(false);
  });
});
