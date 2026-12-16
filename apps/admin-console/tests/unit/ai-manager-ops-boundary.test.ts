import * as queries from "@/lib/ai-manager-ops-queries";
import { describe, expect, test } from "vitest";
import { readSource, sourcesUnder } from "./source-scan";

/**
 * RT-1850 boundary: the sync-doctor panel reads one operation through the generated client, never
 * calls a repair or any other write, renders untrusted text as text, does no arithmetic on values,
 * logs nothing, and the shared answer parts it uses keep the same rules. `src/next` reaches it only
 * through the `booksAsk` adapter slot.
 */
const wrapperSrc = readSource("src/lib/ai-manager-ops-queries.ts");
const feature = [...sourcesUnder("src/sale-sync/ask"), ...sourcesUnder("src/components/ai-answer")];

describe("data boundary", () => {
  test("exactly one wrapper is exported, a POST to the one operation with an Idempotency-Key", () => {
    const functions = Object.entries(queries)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name);
    expect(functions).toEqual(["consoleExplainOps"]);
    expect(wrapperSrc).toContain('"/api/v1/ai/manager-ops/explain"');
    expect(wrapperSrc.match(/apiClient\.POST/g)).toHaveLength(1);
    expect(wrapperSrc).toContain('"Idempotency-Key"');
    expect(wrapperSrc).not.toMatch(/apiClient\.(GET|PUT|PATCH|DELETE)/);
  });

  test("the feature never calls the client, fetch, ERPNext, a repair or builds an auth header", () => {
    for (const { file, src } of feature) {
      expect(src, file).not.toContain("@/generated/client");
      expect(src, file).not.toMatch(/\bfetch\s*\(/);
      expect(src, file).not.toMatch(/[Aa]uthorization\s*:|[Bb]earer\s+/);
      expect(src, file).not.toMatch(/frappe|\/api\/resource|\/api\/method|ERPNext-Connector/i);
      expect(src, file).not.toMatch(
        /sale-sync-ops-queries|consoleRepairSaleSync|useRepairSale|RepairControl|writeOff/,
      );
    }
  });

  test("a fresh Idempotency-Key is minted per call", () => {
    const hook = readSource("src/sale-sync/ask/useOpsAsk.ts");
    expect(hook).toContain("newIdempotencyKey()");
    expect(hook).not.toMatch(/useRef|useState|localStorage|sessionStorage/);
  });

  test("src/next never imports the panel: it arrives through the booksAsk slot", () => {
    for (const { file, src } of sourcesUnder("src/next")) {
      expect(src, file).not.toMatch(/@\/sale-sync/);
    }
    expect(readSource("src/shell/NextArea.tsx")).toContain("booksAsk:");
  });
});

describe("untrusted text, privacy and values", () => {
  test("no HTML injection, logging, storage or arithmetic on values", () => {
    for (const { file, src } of feature) {
      expect(src, file).not.toMatch(
        /dangerouslySetInnerHTML|\.innerHTML|insertAdjacentHTML|\beval\s*\(|new Function/,
      );
      expect(src, file).not.toMatch(
        /console\.|localStorage|sessionStorage|indexedDB|sendBeacon|captureMessage/,
      );
      expect(src, file).not.toMatch(
        /parseFloat|\bNumber\(|\.toFixed|Math\.(round|floor|ceil|sum)|BigInt|\.reduce\(/,
      );
      expect(src, file).not.toMatch(/\.value\s*[-+*/]\s|\bvalue\s*[-+*/]\s*\d/);
    }
  });

  test("no build-time switch: availability is the server's entitlements answer", () => {
    for (const { file, src } of feature) expect(src, file).not.toContain("import.meta.env");
    expect(readSource("src/sale-sync/ask/OpsAskMount.tsx")).toContain("MANAGER_OPS_FEATURE_ID");
    expect(readSource("src/sale-sync/ask/opsAskLogic.ts")).toContain(
      '"ai.manager_ops.ask_explain"',
    );
  });
});
