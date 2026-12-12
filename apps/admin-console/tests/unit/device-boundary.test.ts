import * as queries from "@/lib/device-queries";
import { describe, expect, test } from "vitest";
import { readSource, sourcesUnder } from "./source-scan";

/**
 * RT-371 / RT-372 boundary. The registry consumes the device operations of the
 * generated client and nothing else: the two reads, the impact preview, the
 * revoke and retire writes and the three pairing-code operations. No DELETE (a
 * device row is never removed), no bulk action, no hand-rolled fetch, no Authorization header (cookie transport). The
 * revoke note is operator text returned on the detail only: it renders in the
 * History tab and nowhere else. Static source scan, comments stripped.
 */
const wrapperSrc = readSource("src/lib/device-queries.ts");
const featureFiles = sourcesUnder("src/devices");
const featureSrc = featureFiles.map((f) => f.src).join("\n");

describe("device registry boundary (RT-371, RT-372)", () => {
  test("the data layer wraps the device reads, the lifecycle writes and the pairing-code operations", () => {
    const wrappers = new Set(
      Object.keys(queries).filter((name) => typeof Reflect.get(queries, name) === "function"),
    );
    expect(wrappers).toEqual(
      new Set([
        "consoleListDevices",
        "consoleGetDevice",
        "consoleGetDeviceImpact",
        "consoleRevokeDevice",
        "consoleRetireDevice",
        "consoleListPairingCodes",
        "consoleIssuePairingCode",
        "consoleCancelPairingCode",
      ]),
    );
  });

  test("the wrappers call the generated device paths; writes are POST on revoke, retire, issue and cancel only", () => {
    for (const path of [
      '"/api/v1/devices"',
      '"/api/v1/devices/{deviceId}"',
      '"/api/v1/devices/{deviceId}/impact"',
      '"/api/v1/devices/{deviceId}/revoke"',
      '"/api/v1/devices/{deviceId}/retire"',
      '"/api/v1/pairing-codes"',
      '"/api/v1/pairing-codes/{pairingCodeId}/cancel"',
    ]) {
      expect(wrapperSrc).toContain(path);
    }
    for (const src of [wrapperSrc, featureSrc]) {
      expect(src).not.toMatch(/apiClient\.(PUT|PATCH|DELETE)/);
    }
    const posts = [...wrapperSrc.matchAll(/apiClient\.POST\(\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(posts.sort()).toEqual([
      "/api/v1/devices/{deviceId}/retire",
      "/api/v1/devices/{deviceId}/revoke",
      "/api/v1/pairing-codes",
      "/api/v1/pairing-codes/{pairingCodeId}/cancel",
    ]);
  });

  test("the secret pairing code is read in one place only, and its mutation is not cached", () => {
    const readers = featureFiles
      .filter((f) => /issued\??\.code|\.data\??\.code/.test(f.src))
      .map((f) => f.file);
    // RT-1750: the classic pairing screen is retired; VNext reads it (the next test).
    expect(readers).toEqual([]);
    // RT-1798 moved the issue hook to lib (`useDeviceLifecycle` re-exports it), unchanged.
    expect(readSource("src/lib/useIssuePairingCode.ts")).toMatch(
      /gcTime: 0,\s+mutationFn: \(body: PairingCodeIssueRequest\)/,
    );
    // never in a query key, the URL, the title or storage
    expect(featureSrc).not.toMatch(/queryKey:[^\]]*\.code/);
    expect(featureSrc).not.toMatch(/location\.(search|hash)\s*=|history\.(push|replace)State/);
  });

  test("in VNext the secret code is read in the issue sheet only, never into a key, URL or storage (RT-1798)", () => {
    const next = sourcesUnder("src/next");
    const readers = next
      .filter((f) => /issued\??\.code|\.data\??\.code/.test(f.src))
      .map((f) => f.file);
    expect(readers).toEqual([expect.stringMatching(/src\/next\/network\/PairingSheets\.tsx$/)]);
    const sheet = next.find((f) => f.file.endsWith("PairingSheets.tsx"))?.src ?? "";
    expect(sheet).not.toMatch(/queryKey|localStorage|sessionStorage|history\.(push|replace)State/);
    expect(sheet).not.toMatch(/note\(|setSearchParams|navigate\(/);
  });

  test("no bulk action: nothing sends more than one device id", () => {
    expect(featureSrc).not.toMatch(/bulk|deviceIds|selectAll|select-all/i);
  });

  test("no hand-rolled fetch, and no Authorization/Bearer header", () => {
    for (const src of [wrapperSrc, featureSrc]) {
      expect(src).not.toMatch(/\bfetch\s*\(/);
      expect(src).not.toMatch(/[Aa]uthorization\s*:/);
      expect(src).not.toMatch(/[Bb]earer\s+/);
    }
  });

  test("the revoke note renders only in the History tab", () => {
    // RT-1750: the classic device page is retired; VNext shows the note on the History tab only.
    const readers = [...featureFiles, ...sourcesUnder("src/next")]
      .filter((f) => f.src.includes("revokeNote"))
      .map((f) => f.file);
    expect(readers).toEqual([expect.stringMatching(/src\/next\/pages\/DevicePage\.tsx$/)]);
  });

  test("the revoke note never reaches a log, the URL, the title or storage", () => {
    expect(featureSrc).not.toMatch(/console\.(log|info|warn|error|debug)/);
    expect(featureSrc).not.toMatch(/document\.title|localStorage|sessionStorage/);
  });

  test("no health verdict is computed or rendered", () => {
    expect(featureSrc).not.toMatch(/healthy|isHealthy|health:|"devices\.health/i);
  });

  test("RT-1312: device health is read for the sale queue only, by the two console GETs", () => {
    const healthSrc = readSource("src/lib/device-health-queries.ts");
    const calls = [...healthSrc.matchAll(/apiClient\.(\w+)\(\s*"([^"]+)"/g)].map(
      (m) => `${m[1]} ${m[2]}`,
    );
    expect(calls.sort()).toEqual([
      "GET /api/v1/device-health",
      "GET /api/v1/device-health/{deviceId}",
    ]);
    // No liveness or compliance verdict reaches the Devices surface (RT-327's scope).
    expect(featureSrc).not.toMatch(/\.liveness|\.compliance/);
  });
});
