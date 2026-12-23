/**
 * `X-Pos-Pricing-Capable: 1` (RTV-20, spec 044 §7.3): how a till declares that it implements the
 * pricing stream, the staged authority switch and price-less catalogue rows. The pricing stream
 * always requires it; the catalogue read-down requires it for a tenant on `pricing`.
 */
import { ConflictException } from "@nestjs/common";
import type { IncomingHttpHeaders } from "node:http";

export function isPosPricingCapable(headers: IncomingHttpHeaders): boolean {
  return headers["x-pos-pricing-capable"] === "1";
}

/** 409 `pos_upgrade_required`: the build did not declare the capability. */
export class PosUpgradeRequiredException extends ConflictException {
  constructor() {
    super({
      code: "pos_upgrade_required",
      message: "This POS version cannot use the pricing stream. Update the POS.",
    });
  }
}
