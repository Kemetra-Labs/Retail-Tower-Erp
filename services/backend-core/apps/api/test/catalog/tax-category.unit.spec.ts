/**
 * RTV-123 (RTV-31 slice 6a, part 2): the one converter from free text to the
 * product tax category list.
 */

import { clearTaxCategoryOf, importedTaxCategoryOf, storedTaxCategoryOf, TAX_CATEGORIES } from "../../src/catalog/tax-category";

describe("tax category converter", () => {
  it("is the five values", () => {
    expect(TAX_CATEGORIES).toEqual(["standard", "zero_rated", "exempt", "other", "unclassified"]);
  });

  it.each(TAX_CATEGORIES)("keeps the list value %s", (value) => {
    expect(clearTaxCategoryOf(value)).toBe(value);
  });

  it.each([
    ["Standard", "standard"],
    ["  standard rate ", "standard"],
    ["14%", "standard"],
    ["14 %", "standard"],
    ["14.00%", "standard"],
    ["14", "standard"],
    ["0.14", "standard"],
    ["0.14000000000000001", "standard"],
    ["VAT 14%", "standard"],
    ["14% VAT", "standard"],
    ["١٤٪", "standard"],
    ["ضريبة ١٤٪", "standard"],
    ["Zero-rated", "zero_rated"],
    ["zero rate", "zero_rated"],
    ["صفرية", "zero_rated"],
    ["خاضعة بسعر صفر", "zero_rated"],
    ["Exempt", "exempt"],
    ["VAT exempt", "exempt"],
    ["معفى", "exempt"],
    ["معفاة من الضريبة", "exempt"],
    ["Other", "other"],
    ["5%", "other"],
    ["150%", "other"],
    ["١٠٪", "other"],
    ["schedule tax", "other"],
    ["ضريبة الجدول", "other"],
    ["نسبة أخرى أو ضريبة جدول", "other"],
    ["not decided yet", "unclassified"],
    ["غير محددة", "unclassified"],
  ])("reads %j as %s", (text, expected) => {
    expect(clearTaxCategoryOf(text)).toBe(expected);
    expect(storedTaxCategoryOf(text)).toBe(expected);
  });

  it("an import leaves an existing product alone unless the cell names a decided category", () => {
    expect(importedTaxCategoryOf("exempt")).toBe("exempt");
    expect(["unclassified", "غير محدد", "0%"].map(importedTaxCategoryOf)).toEqual([null, null, null]);
  });

  // "0%" may mean zero-rated or exempt; nobody has decided which.
  it.each(["0%", "0", "0.05", "0.141", "٠٪", "VAT", "taxable", "reduced", "vat_14_or_0", "14%%", "-14%", "100.5.1%", "exempted?no", ""])(
    "leaves %j unclear, stored as unclassified",
    (text) => {
      expect(clearTaxCategoryOf(text)).toBeNull();
      expect(storedTaxCategoryOf(text)).toBe("unclassified");
    },
  );
});
