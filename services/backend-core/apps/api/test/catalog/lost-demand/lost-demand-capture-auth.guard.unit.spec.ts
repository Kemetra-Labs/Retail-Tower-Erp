/**
 * RT-1844 (RT-1843) — unit cases for `LostDemandCaptureAuthGuard` (no database): the path selection, the
 * device-first order, the strict body, the claim at `captured_at`, and the generic 403 `refused`.
 */
import "reflect-metadata";

import { type CanActivate, type ExecutionContext, ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { ZodError } from "zod";

import {
  LOST_DEMAND_REFUSAL_EVENTS,
  LostDemandCaptureAuthGuard,
  selectsLostDemandDevicePath,
} from "../../../src/catalog/lost-demand/lost-demand-capture-auth.guard";
import type { DeviceScope } from "../../../src/pos-cashier-admissions";
import type {
  AttributionVerdict,
  OperatorAttributionInput,
  OperatorAttributionVerifier,
} from "../../../src/pos-cashier-admissions/operator-attribution";

const USER = "0a184400-0000-4000-8000-0000000000c1";
const SCOPE: DeviceScope = {
  deviceId: "0a184400-0000-4000-8000-00000000e001",
  tenantId: "0a184400-0000-4000-8000-000000000001",
  storeId: "0a184400-0000-4000-8000-0000000000a1",
};
const VALID = {
  client_event_id: "0193f5a0-0000-7000-8000-000000000001",
  reason: "out_of_stock",
  item_kind: "barcode",
  barcode: "6221234567890",
  business_day: "2026-12-16",
  captured_at: "2026-12-16T09:30:00.000+02:00",
};

function gate(outcome: "allow" | Error, onAllow?: (req: Record<string, unknown>) => void) {
  const g = {
    calls: 0,
    async canActivate(ctx: ExecutionContext): Promise<boolean> {
      g.calls += 1;
      if (outcome instanceof Error) throw outcome;
      onAllow?.(ctx.switchToHttp().getRequest());
      return true;
    },
  };
  return g as CanActivate & { calls: number };
}

const publishDevice = (req: Record<string, unknown>): void => {
  req["posDeviceId"] = SCOPE.deviceId;
  req["context"] = { tenantId: SCOPE.tenantId, storeId: SCOPE.storeId, userId: null, isPlatformAdmin: false, source: "token" };
};

function context(body: unknown): { ctx: ExecutionContext; req: Record<string, unknown> } {
  const req: Record<string, unknown> = { body, requestId: "r1" };
  return { ctx: { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext, req };
}

function verifier(verdict: AttributionVerdict) {
  const v = {
    calls: [] as OperatorAttributionInput[],
    async verify(input: OperatorAttributionInput): Promise<AttributionVerdict> {
      v.calls.push(input);
      return verdict;
    },
  };
  return v as OperatorAttributionVerifier & typeof v;
}

describe("selectsLostDemandDevicePath", () => {
  it.each([
    [{ operator_user_id: USER }, true],
    [{ operator_user_id: null }, true],
    [{ operatorUserId: USER }, false],
    [{}, false],
    [null, false],
    ["operator_user_id", false],
  ])("%j → %s", (body, expected) => {
    expect(selectsLostDemandDevicePath(body)).toBe(expected);
  });
});

describe("LostDemandCaptureAuthGuard (the captureSale model, the claim at captured_at)", () => {
  it("without the claim: the envelope alone, never the device or the verifier", async () => {
    const envelope = gate("allow");
    const device = gate("allow");
    const attribution = verifier({ ok: true });
    const { ctx } = context(VALID);
    await expect(new LostDemandCaptureAuthGuard(device, envelope, attribution).canActivate(ctx)).resolves.toBe(true);
    expect([envelope.calls, device.calls, attribution.calls.length]).toEqual([1, 0, 0]);
  });

  it("an envelope refusal is rethrown as it is", async () => {
    const refusal = new UnauthorizedException("Unauthorized");
    const { ctx } = context(VALID);
    const guard = new LostDemandCaptureAuthGuard(gate("allow"), gate(refusal), verifier({ ok: true }));
    await expect(guard.canActivate(ctx)).rejects.toBe(refusal);
  });

  it("with the claim: the device first, then the verifier at captured_at; the cashier is published with the device's scope", async () => {
    const attribution = verifier({ ok: true });
    const envelope = gate("allow");
    const { ctx, req } = context({ ...VALID, operator_user_id: USER.toUpperCase() });
    const guard = new LostDemandCaptureAuthGuard(gate("allow", publishDevice), envelope, attribution);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(envelope.calls).toBe(0);
    expect(attribution.calls).toEqual([
      {
        tenantId: SCOPE.tenantId,
        storeId: SCOPE.storeId,
        deviceId: SCOPE.deviceId,
        userId: USER,
        occurredAt: VALID.captured_at,
        revokedBoundaryException: false,
      },
    ]);
    expect(req["context"]).toMatchObject({ userId: USER, tenantId: SCOPE.tenantId, storeId: SCOPE.storeId });
    expect(req["principal"]).toMatchObject({ kind: "token", scope: "pos", tokenId: SCOPE.deviceId, userId: USER });
  });

  it("a bad device credential is its 401, before the body or the claim is read", async () => {
    const attribution = verifier({ ok: true });
    const refusal = new UnauthorizedException("Unauthorized");
    const { ctx } = context({ operator_user_id: USER, junk: true });
    const guard = new LostDemandCaptureAuthGuard(gate(refusal), gate("allow"), attribution);
    await expect(guard.canActivate(ctx)).rejects.toBe(refusal);
    expect(attribution.calls).toEqual([]);
  });

  it.each([
    ["a malformed claim", { ...VALID, operator_user_id: "not-a-uuid" }],
    ["a null claim", { ...VALID, operator_user_id: null }],
    ["a smuggled store", { ...VALID, operator_user_id: USER, store_id: SCOPE.storeId }],
  ])("%s from an authenticated device is the 400 (ZodError), before the claim", async (_label, body) => {
    const attribution = verifier({ ok: true });
    const { ctx } = context(body);
    const guard = new LostDemandCaptureAuthGuard(gate("allow", publishDevice), gate("allow"), attribution);
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ZodError);
    expect(attribution.calls).toEqual([]);
  });

  it("a device that did not publish a full scope fails closed (401)", async () => {
    const { ctx } = context({ ...VALID, operator_user_id: USER });
    const guard = new LostDemandCaptureAuthGuard(gate("allow"), gate("allow"), verifier({ ok: true }));
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each(Object.keys(LOST_DEMAND_REFUSAL_EVENTS))(
    "a refused claim (%s) is the generic 403 `refused`, logged once with its fixed event and no user",
    async (cause) => {
      const warn = jest.fn();
      const { ctx, req } = context({ ...VALID, operator_user_id: USER });
      const guard = new LostDemandCaptureAuthGuard(
        gate("allow", publishDevice),
        gate("allow"),
        verifier({ ok: false, cause } as AttributionVerdict),
        { warn },
      );
      const err = await guard.canActivate(ctx).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as ForbiddenException).getResponse()).toEqual({ code: "refused", message: "Forbidden" });
      expect(warn).toHaveBeenCalledTimes(1);
      const [fields] = warn.mock.calls[0]!;
      expect(fields).toMatchObject({
        event: LOST_DEMAND_REFUSAL_EVENTS[cause as keyof typeof LOST_DEMAND_REFUSAL_EVENTS],
        status: 403,
        tenant_id: SCOPE.tenantId,
      });
      expect(JSON.stringify(fields)).not.toContain(USER);
      expect(JSON.stringify(fields)).not.toContain(VALID.captured_at);
      expect((req["context"] as { userId: unknown }).userId).toBeNull();
    },
  );
});
