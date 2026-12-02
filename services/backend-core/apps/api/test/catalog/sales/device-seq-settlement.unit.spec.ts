/**
 * RT-1636 (RT-1491 slice C): when a POS event's `deviceSeq` is recorded, and that the routes strip it
 * from the body they hash. Docker-free; the real-database barrier proof is in
 * `test/inventory/count-sessions/count-sessions.service.spec.ts`.
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from "@nestjs/common";

import { isFinalRefusal, settleWithDeviceSeq } from "../../../src/catalog/sales/device-seq-settlement";
import { SalesController } from "../../../src/catalog/sales/sales.controller";
import { SaleTenderMismatchError } from "../../../src/catalog/sales/sales.service";

const TENANT = "0d000000-0000-7000-8000-0000000000e1";
const STORE = "0d000000-0000-7000-8000-0000000000e2";
const USER = "0d000000-0000-7000-8000-0000000000e3";
const DEVICE = "0d000000-0000-7000-8000-0000000000e4";
const SALE_REF = "0d000000-0000-7000-8000-0000000000a1";
const settlement = { tenantId: TENANT, deviceId: DEVICE, deviceSeq: 7, kind: "sale" as const };

describe("isFinalRefusal", () => {
  it.each([
    ["400", new BadRequestException()],
    ["404", new NotFoundException()],
    ["409", new ConflictException()],
    ["422", new UnprocessableEntityException()],
  ])("a %s is a final business answer", (_s, err) => {
    expect(isFinalRefusal(err)).toBe(true);
  });

  it.each([
    ["401", new UnauthorizedException()],
    ["403", new ForbiddenException()],
    ["429", new HttpException("slow down", 429)],
    ["500", new HttpException("boom", 500)],
    ["503", new ServiceUnavailableException()],
    ["a non-HTTP error", new Error("db down")],
  ])("a %s is retried by the till, not final", (_s, err) => {
    expect(isFinalRefusal(err)).toBe(false);
  });
});

describe("settleWithDeviceSeq", () => {
  it("records the seq after a successful outcome and returns it unchanged", async () => {
    const record = jest.fn().mockResolvedValue("recorded");
    await expect(settleWithDeviceSeq(record, settlement, async () => "ok")).resolves.toBe("ok");
    expect(record).toHaveBeenCalledWith({ tenantId: TENANT, deviceId: DEVICE, deviceSeq: 7, kind: "sale" });
  });

  it("records the seq on a final refusal, then rethrows the refusal unchanged", async () => {
    const record = jest.fn().mockResolvedValue("recorded");
    const refusal = new ConflictException("already_reversed");
    await expect(settleWithDeviceSeq(record, settlement, () => Promise.reject(refusal))).rejects.toBe(refusal);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an auth refusal", new UnauthorizedException()],
    ["a server error", new Error("db down")],
  ])("does NOT record on %s (the till retries it)", async (_why, err) => {
    const record = jest.fn();
    await expect(settleWithDeviceSeq(record, settlement, () => Promise.reject(err))).rejects.toBe(err);
    expect(record).not.toHaveBeenCalled();
  });

  it("answers 503 when recording fails, after a success or a final refusal, so the till retries", async () => {
    const record = jest.fn().mockRejectedValue(new Error("insert failed"));
    await expect(settleWithDeviceSeq(record, settlement, async () => "ok")).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(
      settleWithDeviceSeq(record, settlement, () => Promise.reject(new UnprocessableEntityException())),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it("an event without a seq (an older POS) records nothing and is handled as before", async () => {
    const record = jest.fn();
    await expect(settleWithDeviceSeq(record, { ...settlement, deviceSeq: undefined }, async () => 1)).resolves.toBe(1);
    expect(record).not.toHaveBeenCalled();
  });
});

describe("the routes strip deviceSeq from the hashed body and record it for the guard's device", () => {
  const ctx = { tenantId: TENANT, storeId: STORE, userId: USER };
  const res = (): { status: jest.Mock; setHeader: jest.Mock } => ({ status: jest.fn(), setHeader: jest.fn() });

  it("captureSale: the service never sees deviceSeq; the seq is recorded as a sale", async () => {
    const svc = {
      captureSale: jest.fn().mockResolvedValue({ projection: { saleRef: SALE_REF }, created: true }),
      recordDeviceEventSeq: jest.fn().mockResolvedValue("recorded"),
    };
    const c = new SalesController(svc as never, undefined as never);
    const body = { sourceSystem: "pos", externalId: "e-1", lines: [], deviceSeq: 11 };
    await c.captureSale({ context: ctx, posDeviceId: DEVICE } as never, body as never, res() as never);
    expect(svc.captureSale.mock.calls[0][0].body).not.toHaveProperty("deviceSeq");
    expect(svc.recordDeviceEventSeq).toHaveBeenCalledWith({ tenantId: TENANT, deviceId: DEVICE, deviceSeq: 11, kind: "sale" });
  });

  it("captureSale: a refused sale (422) still records its seq; the refusal is returned", async () => {
    const svc = {
      captureSale: jest.fn().mockRejectedValue(new SaleTenderMismatchError()),
      recordDeviceEventSeq: jest.fn().mockResolvedValue("recorded"),
    };
    const c = new SalesController(svc as never, undefined as never);
    const err = await c
      .captureSale({ context: ctx, posDeviceId: DEVICE } as never, { deviceSeq: 12 } as never, res() as never)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect(svc.recordDeviceEventSeq).toHaveBeenCalledWith({ tenantId: TENANT, deviceId: DEVICE, deviceSeq: 12, kind: "sale" });
  });

  it("captureSale: a server error records nothing and is rethrown", async () => {
    const boom = new Error("boom");
    const svc = { captureSale: jest.fn().mockRejectedValue(boom), recordDeviceEventSeq: jest.fn() };
    const c = new SalesController(svc as never, undefined as never);
    await expect(
      c.captureSale({ context: ctx, posDeviceId: DEVICE } as never, { deviceSeq: 13 } as never, res() as never),
    ).rejects.toBe(boom);
    expect(svc.recordDeviceEventSeq).not.toHaveBeenCalled();
  });

  it("recordVoid and recordCashierVoid: the service never sees deviceSeq; the seq is recorded as a void", async () => {
    const svc = {
      recordVoid: jest.fn().mockResolvedValue({ projection: {}, created: true }),
      recordDeviceEventSeq: jest.fn().mockResolvedValue("recorded"),
    };
    const c = new SalesController(svc as never, undefined as never);
    const voidBody = { sourceSystem: "pos", externalId: "v-1", deviceSeq: 21 };
    await c.recordVoid({ context: ctx, posDeviceId: DEVICE } as never, SALE_REF, voidBody as never, res() as never);
    await c.recordCashierVoid(
      { context: ctx, posDeviceId: DEVICE } as never,
      SALE_REF,
      { ...voidBody, deviceSeq: 22, operatorUserId: USER } as never,
      res() as never,
    );
    for (const call of svc.recordVoid.mock.calls) {
      expect(call[0].body).not.toHaveProperty("deviceSeq");
      expect(call[0].body).not.toHaveProperty("operatorUserId");
      expect(call[0].posDeviceId).toBe(DEVICE);
    }
    expect(svc.recordDeviceEventSeq.mock.calls.map((c) => c[0])).toEqual([
      { tenantId: TENANT, deviceId: DEVICE, deviceSeq: 21, kind: "void" },
      { tenantId: TENANT, deviceId: DEVICE, deviceSeq: 22, kind: "void" },
    ]);
  });

  it("recordReturn: the service never sees deviceSeq; the seq is recorded as a return", async () => {
    process.env["POS_RETURNS_ENABLED"] = "true";
    try {
      const salesSvc = { recordDeviceEventSeq: jest.fn().mockResolvedValue("recorded") };
      const returnsSvc = { recordReturn: jest.fn().mockResolvedValue({ projection: {}, created: false }) };
      const c = new SalesController(salesSvc as never, returnsSvc as never);
      const r = res();
      await c.recordReturn(
        { context: ctx, posDeviceId: DEVICE } as never,
        SALE_REF,
        { sourceSystem: "pos", externalId: "r-1", lines: [], refundTenders: [], deviceSeq: 31 } as never,
        r as never,
      );
      expect(returnsSvc.recordReturn.mock.calls[0][0].body).not.toHaveProperty("deviceSeq");
      expect(r.setHeader).toHaveBeenCalledWith("Idempotent-Replayed", "true");
      expect(salesSvc.recordDeviceEventSeq).toHaveBeenCalledWith({ tenantId: TENANT, deviceId: DEVICE, deviceSeq: 31, kind: "return" });
    } finally {
      delete process.env["POS_RETURNS_ENABLED"];
    }
  });
});
