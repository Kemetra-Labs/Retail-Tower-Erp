/**
 * RT-1695 — `PosOperatorAuthGuard` publishes the re-verified terminal as `request.posDeviceId` (as
 * `PosOperatorEnvelopeSaleGuard` does), so the lost-demand capture records the terminal from the principal, never from
 * the body. A refusal publishes nothing.
 */
import { UnauthorizedException, type ExecutionContext } from "@nestjs/common";

import { AuthGuard } from "../../src/auth/auth.guard";
import type { AuthTokenRepository } from "../../src/auth/auth-token.repository";
import type { OperatorReverifier } from "../../src/auth/operator-context-resolver";
import { PosOperatorAuthGuard } from "../../src/auth/pos-operator-auth.guard";
import type { SessionRepository } from "../../src/auth/session.repository";

const TOKEN_PRINCIPAL = {
  kind: "token",
  tokenId: "tok-1",
  tenantId: "tenant-1",
  userId: "op-1",
  storeId: "store-1",
  scope: "pos_operator",
};

function harness(verdict: "ok" | "refused", deviceId: string | null = "device-1") {
  const reverifier = {
    recoverDeviceId: jest.fn().mockResolvedValue(deviceId),
    reverify: jest.fn().mockResolvedValue({ kind: verdict }),
  } as unknown as OperatorReverifier;
  const guard = new PosOperatorAuthGuard({} as SessionRepository, {} as AuthTokenRepository, reverifier);
  const request: Record<string, unknown> = {};
  jest.spyOn(AuthGuard.prototype, "canActivate").mockImplementation(async () => {
    request["principal"] = TOKEN_PRINCIPAL;
    return true;
  });
  const ctx = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
  return { guard, request, ctx };
}

describe("PosOperatorAuthGuard publishes the verified terminal (RT-1695)", () => {
  it("sets request.posDeviceId to the device the token is bound to", async () => {
    const { guard, request, ctx } = harness("ok");
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(request["posDeviceId"]).toBe("device-1");
  });

  it("publishes nothing when the live re-verification refuses", async () => {
    const { guard, request, ctx } = harness("refused");
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(request["posDeviceId"]).toBeUndefined();
  });

  it("publishes nothing when no device is bound to the token", async () => {
    const { guard, request, ctx } = harness("ok", null);
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(request["posDeviceId"]).toBeUndefined();
  });
});
