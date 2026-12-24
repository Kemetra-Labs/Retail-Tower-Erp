/**
 * RTV-144 — the cash differences contract (`console-cash-differences.openapi.yaml` 1.0.0-draft).
 * Load-only: one read, cookie auth only, no write, no person in the body.
 */
import "reflect-metadata";

import { allContracts, contractDocument, contractReader, operationIdsExcept } from "../_helpers/openapi-contract";

const CONTRACT_ID = "console-cash-differences.openapi";
const PATH = "/api/v1/cash-differences";

describe("RTV-144 cash differences contract", () => {
  const contracts = allContracts();
  const doc = contractDocument(contracts, CONTRACT_ID);
  const api = contractReader(doc);

  it("is one GET with a unique operation id, cookie auth and its audit action", () => {
    expect(Object.keys(doc.paths!)).toEqual([PATH]);
    expect(Object.keys(doc.paths![PATH]!)).toEqual(["get"]);
    const get = (doc.paths![PATH] as Record<string, Record<string, unknown>>)["get"]!;
    expect(get["operationId"]).toBe("consoleGetCashDifferences");
    expect(get["x-audit-action"]).toBe("cash_differences.read");
    expect(operationIdsExcept(contracts, CONTRACT_ID).has("consoleGetCashDifferences")).toBe(false);
    expect((doc as unknown as { security: unknown }).security).toEqual([{ cookieAuth: [] }]);
  });

  it("names no user, device or shift in the body", () => {
    const store = api.schema("StoreCashDifferences") as { properties: Record<string, unknown> };
    expect(Object.keys(store.properties)).toEqual([
      "storeRef",
      "storeName",
      "currencies",
      "repeatedShortage",
      "uncountedForcedCloses",
      "openShifts",
      "silentTills",
    ]);
  });
});
