/**
 * RTV-133: the worker keeps the VAT category when the posting intent is created and the api when an operator repairs or
 * re-resolves it. The worker cannot import the api, so each has its own copy of the statement; they must stay equal.
 */
import { VAT_TREATMENTS_SQL as apiSql } from "../../src/catalog/vat-treatment";
import { VAT_TREATMENTS_SQL as workerSql } from "../../../worker/src/catalog/vat-treatment";

describe("RTV-133 VAT category statement", () => {
  it("is the same in the api and the worker", () => {
    expect(workerSql).toBe(apiSql);
  });
});
