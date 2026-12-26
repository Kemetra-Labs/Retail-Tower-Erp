/**
 * RTV-170: the captureSale boundary for `mobile_wallet` and `instapay`, Docker-free.
 *
 *   - `POS_SALE_TRANSFER_TENDER_ENABLED` is OFF by default, and while it is off
 *     either method is a 400 with every combination of the other tender gates;
 *   - the gate does nothing while `POS_SALE_TENDERS_ENABLED` is off;
 *   - gate on: both methods, alone or split, with an optional short reference,
 *     and no other field; the same-method and voucher gates keep their meaning;
 *   - a body without the new methods hashes the same whichever schema parsed it.
 */
import { ZodError } from "zod";

import { sha256CanonicalHex } from "../../../../src/common/hashing/payload-hash";
import {
  CaptureSaleRequestWithTendersSchema,
  CaptureSaleRequestWithTransferTendersSchemas,
} from "../../../../src/sales/dto/capture-sale-request.dto";
import { CaptureSaleRequestPipe } from "../../../../src/sales/dto/capture-sale-request.pipe";
import { isPosSaleTransferTenderEnabled } from "../../../../src/sales/sale-tenders-gate";

const TENDERS = "POS_SALE_TENDERS_ENABLED";
const SAME_METHOD = "POS_SALE_TENDERS_SAME_METHOD_ENABLED";
const VOUCHER = "POS_SALE_VOUCHER_TENDER_ENABLED";
const TRANSFER = "POS_SALE_TRANSFER_TENDER_ENABLED";
const REF_A = "3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b";
const REF_B = "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d";
const REDEMPTION = "0197d3a0-1111-7000-8000-00000000a001";

const METHODS = ["mobile_wallet", "instapay"] as const;

function body(tenders: unknown[]): Record<string, unknown> {
  return {
    sourceSystem: "pos-1",
    externalId: "ext-rtv170-dto",
    currencyCode: "EGP",
    posTotal: "100.0000",
    occurredAt: "2026-12-26T10:00:00.000Z",
    lines: [
      { lineName: "Widget", unitPrice: "100", currencyCode: "EGP", quantity: "1", lineAmount: "100", unit: "ea" },
    ],
    tenders,
  };
}

const pipe = new CaptureSaleRequestPipe();
const parse = (tenders: unknown[]) => pipe.transform(body(tenders), { type: "body" });
const on = (...flags: string[]) => flags.forEach((f) => (process.env[f] = "true"));

afterEach(() => {
  for (const f of [TENDERS, SAME_METHOD, VOUCHER, TRANSFER]) delete process.env[f];
});

describe("RTV-170: the gate is off by default", () => {
  it("reads as off when unset", () => {
    expect(isPosSaleTransferTenderEnabled()).toBe(false);
  });

  it.each([[[TENDERS]], [[TENDERS, SAME_METHOD]], [[TENDERS, VOUCHER]], [[TENDERS, SAME_METHOD, VOUCHER]], [[TRANSFER]]])(
    "refuses both methods with only %j on",
    (flags) => {
      on(...flags);
      for (const method of METHODS) expect(() => parse([{ method, amount: "100" }])).toThrow(ZodError);
    },
  );
});

describe.each(METHODS)("RTV-170: %s with the gate on", (method) => {
  beforeEach(() => on(TENDERS, TRANSFER));

  it("pays a whole sale, with or without a reference", () => {
    expect(parse([{ method, amount: "100" }]).tenders).toEqual([{ method, amount: "100" }]);
    expect(parse([{ method, amount: "100", reference: "4821AB" }]).tenders?.[0]).toMatchObject({ reference: "4821AB" });
  });

  it("splits with cash, a card and the other phone method", () => {
    const other = METHODS.find((m) => m !== method);
    const split = [
      { method: "cash", amount: "10" },
      { method: "card_external", amount: "20" },
      { method, amount: "30" },
      { method: other, amount: "40" },
    ];
    expect(parse(split).tenders).toHaveLength(4);
  });

  it.each([["a phone number", "01001234567"], ["lower case", "ab12"], ["an address", "a@b"], ["empty", ""]])(
    "refuses %s as the reference",
    (_label, reference) => {
      expect(() => parse([{ method, amount: "100", reference }])).toThrow(ZodError);
    },
  );

  it("refuses a redemptionId and any unknown field", () => {
    expect(() => parse([{ method, amount: "100", redemptionId: REDEMPTION }])).toThrow(ZodError);
    expect(() => parse([{ method, amount: "100", phone: "1" }])).toThrow(ZodError);
  });

  it("twice in one sale only with the same-method gate and a tenderRef each", () => {
    const twice = [
      { method, amount: "60", tenderRef: REF_A },
      { method, amount: "40", tenderRef: REF_B },
    ];
    expect(() => parse(twice)).toThrow(ZodError);
    on(SAME_METHOD);
    expect(parse(twice).tenders).toHaveLength(2);
    expect(() => parse(twice.map(({ tenderRef: _ref, ...t }) => t))).toThrow(ZodError);
  });

  it("does not switch vouchers on, and sits beside one when they are on", () => {
    const split = [
      { method, amount: "60" },
      { method: "voucher", amount: "40", redemptionId: REDEMPTION },
    ];
    expect(() => parse(split)).toThrow(ZodError);
    on(VOUCHER);
    expect(parse(split).tenders).toHaveLength(2);
    on(SAME_METHOD);
    expect(parse(split).tenders).toHaveLength(2);
  });
});

it("RTV-170: a cash and card body hashes the same whichever schema parsed it", () => {
  const raw = body([{ method: "cash", amount: "70" }, { method: "card_external", amount: "30", reference: "AB12" }]);
  const before = sha256CanonicalHex(CaptureSaleRequestWithTendersSchema.parse(raw));
  for (const schema of Object.values(CaptureSaleRequestWithTransferTendersSchemas)) {
    expect(sha256CanonicalHex(schema.parse(raw))).toBe(before);
  }
});
