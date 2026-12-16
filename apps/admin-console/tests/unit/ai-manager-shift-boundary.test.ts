import * as queries from "@/lib/ai-manager-shift-queries";
import { describe, expect, test } from "vitest";
import { readSource, sourcesUnder } from "./source-scan";

/**
 * RT-1849 boundary: the Shift & Cash panel reads one operation through the generated client,
 * renders untrusted text as text, does no arithmetic on figures, logs nothing, and the shared
 * answer parts it uses keep the same rules.
 */
const wrapperSrc = readSource("src/lib/ai-manager-shift-queries.ts");
const feature = [
  ...sourcesUnder("src/shift-closes/ask"),
  ...sourcesUnder("src/components/ai-answer"),
];

describe("data boundary", () => {
  test("exactly one wrapper is exported, a POST to the one operation with an Idempotency-Key", () => {
    const functions = Object.entries(queries)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name);
    expect(functions).toEqual(["consoleExplainShift"]);
    expect(wrapperSrc).toContain('"/api/v1/ai/manager-shift/explain"');
    expect(wrapperSrc.match(/apiClient\.POST/g)).toHaveLength(1);
    expect(wrapperSrc).toContain('"Idempotency-Key"');
    expect(wrapperSrc).not.toMatch(/apiClient\.(GET|PUT|PATCH|DELETE)/);
  });

  test("the feature never calls the client, fetch, ERPNext or builds an auth header", () => {
    for (const { file, src } of feature) {
      expect(src, file).not.toContain("@/generated/client");
      expect(src, file).not.toMatch(/\bfetch\s*\(/);
      expect(src, file).not.toMatch(/[Aa]uthorization\s*:|[Bb]earer\s+/);
      expect(src, file).not.toMatch(/frappe|\/api\/resource|\/api\/method|ERPNext-Connector/i);
    }
  });

  test("a fresh Idempotency-Key is minted per call", () => {
    const hook = readSource("src/shift-closes/ask/useShiftAsk.ts");
    expect(hook).toContain("newIdempotencyKey()");
    expect(hook).not.toMatch(/useRef|useState|localStorage|sessionStorage/);
  });
});

describe("untrusted text, privacy and figures", () => {
  test("no HTML injection, logging, storage or arithmetic on figures", () => {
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
    expect(readSource("src/shift-closes/ask/ShiftAskMount.tsx")).toContain(
      "MANAGER_SHIFT_FEATURE_ID",
    );
    expect(readSource("src/shift-closes/ask/shiftAskLogic.ts")).toContain(
      '"ai.manager_shift.ask_explain"',
    );
  });
});
