/**
 * RTV-20 B3 — `X-Pos-Pricing-Capable: 1`, or `409 pos_upgrade_required` (spec 044 §7.3).
 *
 * A guard, listed after `PosDeviceAuthGuard`: guards run before pipes, so the answer comes after the
 * `401` and before any `400`, and nothing is recorded about a build that cannot use the stream.
 */
import { type CanActivate, ConflictException, type ExecutionContext, Injectable } from "@nestjs/common";
import type { Request } from "express";

@Injectable()
export class PosPricingCapableGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (context.switchToHttp().getRequest<Request>().headers["x-pos-pricing-capable"] === "1") return true;
    throw new ConflictException({
      code: "pos_upgrade_required",
      message: "This POS version cannot use the pricing stream. Update the POS.",
    });
  }
}
