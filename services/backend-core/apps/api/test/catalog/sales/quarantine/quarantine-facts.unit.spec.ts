/**
 * RT-1312 Phase 3(b): the pure rules of a quarantined sale body — the
 * sale-facts digest (RT-1206) and the decision C5 summary. Both run on an
 * unvalidated body, so neither may throw on a field's shape.
 */
import { CaptureSaleRequestWithTendersSchema } from "../../../../src/sales/dto/capture-sale-request.dto";
import { sha256CanonicalHex } from "../../../../src/common/hashing/payload-hash";
import { SalesController } from "../../../../src/sales/sales.controller";
import {
  CAPTURE_HASH_EXCLUDED_FIELDS,
  containsNul,
  saleFactsDigest,
  saleFactsOf,
  summaryOf,
} from "../../../../src/sales/quarantine/quarantine-facts";

const BODY = {
  sourceSystem: "pos-pulse",
  externalId: "ext-1",
  occurredAt: "2026-11-11T09:00:00.000+02:00",
  currencyCode: "EGP",
  posTotal: "10.0000",
  lines: [{ a: 1 }, { a: 2 }],
};

describe("saleFactsDigest (the RT-1206 same-facts rule)", () => {
  it("equals the capture payload_hash of the body without the fields capture leaves out", () => {
    const withExcluded = {
      ...BODY,
      operatorUserId: "u",
      admissionCheckAt: "2026-11-11T09:00:00Z",
      receipt: { x: 1 },
      safetyRevision: 3,
      safetySyncedAt: "2026-11-11T08:00:00Z",
      deviceSeq: 42,
    };
    // The controller hashes exactly this destructured body (SalesController.captureSale).
    expect(saleFactsDigest(withExcluded)).toBe(sha256CanonicalHex(BODY));
  });

  it("names the seven fields the capture controller leaves out (RTV-20 adds pricingContext)", () => {
    expect([...CAPTURE_HASH_EXCLUDED_FIELDS]).toEqual([
      "operatorUserId",
      "admissionCheckAt",
      "receipt",
      "safetyRevision",
      "safetySyncedAt",
      "deviceSeq",
      "pricingContext",
    ]);
  });

  it("leaves out exactly the fields the real capture controller drops before hashing", async () => {
    // Every top-level field the capture request can carry (the widest schema,
    // with tenders), each with a marker value. The controller is driven for
    // real, so a field capture starts dropping (or stops dropping) breaks this.
    const keys = Object.keys(CaptureSaleRequestWithTendersSchema.innerType().shape);
    const raw = Object.fromEntries(keys.map((k) => [k, `v-${k}`]));
    const service = {
      captureSale: jest.fn().mockResolvedValue({ created: true, projection: {} }),
      // RT-1636: the marker `deviceSeq` is recorded once the sale is settled.
      recordDeviceEventSeq: jest.fn().mockResolvedValue("recorded"),
    };
    const controller = new SalesController(service as never, undefined as never);
    const request = {
      context: { tenantId: "t", storeId: "s", userId: "u" },
      posDeviceId: "d",
    };
    await controller.captureSale(request as never, raw as never, {
      status: jest.fn(),
      setHeader: jest.fn(),
    } as never);

    const hashed = (service.captureSale.mock.calls[0]?.[0] as { body: Record<string, unknown> }).body;
    expect(hashed).toEqual(saleFactsOf(raw));
    expect(keys.filter((k) => !(k in hashed)).sort()).toEqual([...CAPTURE_HASH_EXCLUDED_FIELDS].sort());
  });

  it("ignores key order and the excluded fields, and sees every other change", () => {
    const reordered = Object.fromEntries(Object.entries(BODY).reverse());
    expect(saleFactsDigest(reordered)).toBe(saleFactsDigest(BODY));
    expect(saleFactsDigest({ ...BODY, receipt: "anything" })).toBe(saleFactsDigest(BODY));
    expect(saleFactsDigest({ ...BODY, posTotal: "10.0001" })).not.toBe(saleFactsDigest(BODY));
    expect(saleFactsDigest({ ...BODY, extra: null })).not.toBe(saleFactsDigest(BODY));
  });

  it("does not mutate the body", () => {
    const body = { ...BODY, receipt: { x: 1 } };
    saleFactsOf(body);
    expect(body.receipt).toEqual({ x: 1 });
  });

  it("returns null, not a throw, for a body nested too deeply to serialise", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 200_000; i += 1) deep = [deep];
    expect(saleFactsDigest({ lines: deep })).toBeNull();
  });
});

describe("summaryOf (decision C5)", () => {
  it("reads the time, total, currency and line count", () => {
    expect(summaryOf(BODY)).toEqual({
      occurredAt: new Date("2026-11-11T07:00:00.000Z"),
      posTotal: "10.0000",
      currencyCode: "EGP",
      lineCount: 2,
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ["missing fields", {}],
    ["wrong types", { occurredAt: 1, posTotal: 10, currencyCode: ["EGP"], lines: { a: 1 } }],
    ["malformed values", { occurredAt: "2026-11-11", posTotal: "-1", currencyCode: "egp", lines: null }],
    ["an impossible date", { occurredAt: "2026-13-45T99:99:99Z", posTotal: "1.00001", currencyCode: "EGPP" }],
  ])("gives null for %s, never a throw", (_label, body) => {
    expect(summaryOf(body)).toEqual({ occurredAt: null, posTotal: null, currencyCode: null, lineCount: null });
  });

  it("counts an empty line list as zero", () => {
    expect(summaryOf({ lines: [] }).lineCount).toBe(0);
  });
});

describe("containsNul (RT-1312 slice B: the NUL the jsonb column cannot store)", () => {
  it("finds a NUL in a string value at any depth", () => {
    expect(containsNul({ a: "x\u0000y" })).toBe(true);
    expect(containsNul({ lines: [{ note: ["ok", { deep: "\u0000" }] }] })).toBe(true);
  });

  it("finds a NUL in an object key", () => {
    expect(containsNul({ "a\u0000b": 1 })).toBe(true);
    expect(containsNul({ nested: { "\u0000": 1 } })).toBe(true);
  });

  it("is false for a body without one, and for the escaped text that is not a NUL", () => {
    expect(containsNul(BODY)).toBe(false);
    expect(containsNul({ a: "\\u0000", b: "\u0001", c: 0, d: null, e: true, f: [] })).toBe(false);
  });

  it("does not overflow the stack on a wide array (about 130k elements fit the 256 kB route limit)", () => {
    expect(containsNul({ lines: new Array<number>(400_000).fill(0) })).toBe(false);
    expect(containsNul({ lines: [...new Array<string>(400_000).fill("x"), "a\u0000"] })).toBe(true);
  });

  it("does not overflow the stack on a deeply nested body", () => {
    let deep: unknown = "end";
    for (let i = 0; i < 200_000; i += 1) deep = [deep];
    expect(containsNul({ lines: deep })).toBe(false);
  });
});
