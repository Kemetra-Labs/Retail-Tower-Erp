/** RTV-147: what an answer of the Connector means for one product (`item-setup.rules.ts`). Pure. */
import type { ItemFacts, LineResult } from "../../src/erp-sync/erpnext-item-setup/dto/item-setup-report.dto";
import { judge, lineUnit, type Creation, type OfferedProduct } from "../../src/erp-sync/erpnext-item-setup/item-setup.rules";

const PRODUCT = "0a000000-0000-7000-8000-000000147001";
const OTHER = "0a000000-0000-7000-8000-000000147002";
const APPROVER = "0a000000-0000-7000-8000-000000147003";
const offered = (over: Partial<OfferedProduct> = {}): OfferedProduct => ({
  name: "Tea",
  identifiers: [],
  trackingMode: "none",
  expiryRequired: false,
  units: ["each"],
  ...over,
});
const item = (over: Partial<ItemFacts> = {}): ItemFacts => ({
  itemCode: "TEA",
  itemName: "Tea",
  stockUnit: "Nos",
  disabled: false,
  isStockItem: true,
  isTemplate: false,
  isFixedAsset: false,
  hasBatchNo: false,
  hasSerialNo: false,
  hasExpiryDate: false,
  itemProductRef: null,
  ...over,
});
type Found = Extract<LineResult, { result: "candidates" }>["candidates"][number];
const candidates = (...list: Found[]): LineResult => ({ productRef: PRODUCT, result: "candidates", candidates: list, more: false });
const own = (over: Partial<ItemFacts> = {}): LineResult => ({
  productRef: PRODUCT,
  result: "own_item",
  createdNow: true,
  item: item({ itemProductRef: PRODUCT, ...over }),
});
const creation = (over: Partial<OfferedProduct> = {}): Creation => ({ approvedBy: APPROVER, product: offered(over) });
const free = (): boolean => false;

describe("lineUnit", () => {
  it("takes the first unit, and names every other name of one piece", () => {
    expect(lineUnit([])).toBeNull();
    expect(lineUnit(["Carton"])).toEqual({ name: "Carton", sameAs: [] });
    const piece = lineUnit(["Nos", "each"])!;
    expect(piece.name).toBe("Nos");
    expect(piece.sameAs).toEqual(expect.arrayContaining(["each", "unit", "قطعة"]));
    expect(piece.sameAs).not.toContain("Nos");
    expect(new Set(piece.sameAs).size).toBe(piece.sameAs.length);
  });
  it("gives no unit when they really differ", () => {
    expect(lineUnit(["each", "Carton"])).toBeNull();
    expect(lineUnit(["KG", "kg"])).toBeNull();
  });
});

describe("judge", () => {
  it("links the product's own Item in the name of the approver, and only suggests it without an approved request", () => {
    expect(judge(own(), offered(), creation(), free)).toMatchObject({ outcome: "link", itemCode: "TEA", source: "created", confirmedBy: APPROVER });
    expect(judge(own(), offered(), null, free)).toMatchObject({ outcome: "link", source: "created", confirmedBy: null });
  });

  it.each<[string, Partial<ItemFacts>, Partial<OfferedProduct>, string]>([
    ["disabled", { disabled: true }, {}, "item_not_usable"],
    ["not a stock Item", { isStockItem: false }, {}, "item_not_usable"],
    ["a template", { isTemplate: true }, {}, "item_not_usable"],
    ["a fixed asset", { isFixedAsset: true }, {}, "item_not_usable"],
    ["serial numbers", { hasSerialNo: true }, {}, "tracking_differs"],
    ["batches the product does not have", { hasBatchNo: true }, {}, "tracking_differs"],
    ["no batches", {}, { trackingMode: "batch" }, "tracking_differs"],
    ["no expiry", { hasBatchNo: true }, { trackingMode: "batch", expiryRequired: true }, "tracking_differs"],
  ])("holds an Item with %s, own or found", (_, facts, product, reason) => {
    expect(judge(own(facts), offered(product), creation(product), free)).toMatchObject({ outcome: "held", reason });
    expect(judge(candidates({ matchedBy: ["barcode"], item: item(facts) }), offered(product), null, free)).toMatchObject({ outcome: "held", reason });
  });

  it("holds the own Item when the unit changed since it was created, not when only the name for a piece did", () => {
    expect(judge(own(), offered({ units: ["Carton"] }), creation(), free)).toMatchObject({ outcome: "held", reason: "unit_changed" });
    expect(judge(own(), offered({ units: ["Nos"] }), creation(), free)).toMatchObject({ outcome: "link" });
    // Unclear now: a person decides.
    for (const units of [[], ["each", "Carton"]]) {
      expect(judge(own(), offered({ units }), creation(), free)).toMatchObject({ outcome: "held", reason: "unit_changed" });
    }
  });

  it("suggests one Item found by barcode or SKU, never confirms it, and shows everything that was found", () => {
    const byName: Found = { matchedBy: ["name"], item: item({ itemCode: "TEA-2" }) };
    const verdict = judge(candidates({ matchedBy: ["barcode", "name"], item: item() }, byName), offered(), creation(), free);
    expect(verdict).toMatchObject({ outcome: "link", itemCode: "TEA", source: "barcode", confirmedBy: null });
    expect(verdict).toMatchObject({ found: [{ itemCode: "TEA" }, { itemCode: "TEA-2", matchedBy: ["name"] }] });
    expect(judge(candidates({ matchedBy: ["sku"], item: item() }), offered(), null, free)).toMatchObject({ source: "item_code" });
  });

  it("leaves the choice to a person when the match is not clear", () => {
    const hold = (r: LineResult, linked: (code: string) => boolean = free): unknown => judge(r, offered(), null, linked);
    const barcode = (over: Partial<ItemFacts> = {}, barcodeUnit?: string): Found => ({
      matchedBy: ["barcode"],
      item: item(over),
      ...(barcodeUnit === undefined ? {} : { barcodeUnit }),
    });
    expect(hold(candidates({ matchedBy: ["name"], item: item() }))).toMatchObject({ reason: "name_match_only" });
    expect(hold(candidates(barcode(), { matchedBy: ["sku"], item: item({ itemCode: "B" }) }))).toMatchObject({ reason: "several_matches" });
    expect(hold(candidates(barcode({}, "Box")))).toMatchObject({ reason: "barcode_other_unit" });
    expect(hold(candidates(barcode({}, "Nos")))).toMatchObject({ outcome: "link" });
    expect(hold(candidates(barcode({ itemProductRef: OTHER })))).toMatchObject({ reason: "item_linked_elsewhere" });
    expect(hold(candidates(barcode()), (code) => code === "TEA")).toMatchObject({ reason: "item_linked_elsewhere" });
    expect(judge(own(), offered(), creation(), () => true)).toMatchObject({ reason: "item_linked_elsewhere" });
  });

  it("passes the rest on", () => {
    expect(judge({ productRef: PRODUCT, result: "held", reason: "no_item_group" }, offered(), null, free)).toEqual({
      outcome: "held",
      reason: "no_item_group",
      found: [],
    });
    expect(judge({ productRef: PRODUCT, result: "none" }, offered(), null, free)).toEqual({ outcome: "none" });
    expect(judge({ productRef: PRODUCT, result: "not_reached" }, offered(), null, free)).toEqual({ outcome: "not_reached" });
  });
});
