/**
 * RT-1484 (RT-282 PR-10a, PR-4b) — the Pricing authoring gate as a guard (RT-1484 comment 17881,
 * follow-up 5: the gate is structural). It runs on every route of `PriceChangeSetsController`,
 * after `SessionOnlyAdminGuard`, `TenantContextGuard` and `RolesGuard`, so the session tenant is
 * known and a role outside `owner` / `tenant_admin` has already had its non-disclosing 404.
 *
 * A safe method (GET, HEAD) passes: reads stay open. Any other method reads the tenant's
 * `tenant_pricing_authority` row (spec 044 §6.1, pricing bundle B): authoring is allowed only
 * when Pricing is the tenant's price authority (`authority = 'pricing'`). `legacy`,
 * `cutover_in_progress`, a missing row and any unknown value are the same `409
 * pricing_authority_legacy` (the spec 044 §6.1 code), before the idempotency interceptor claims
 * its key, so nothing is written and nothing is held. The row is read inside the tenant's
 * transaction (`runWithTenantContext`): the table is FORCE RLS, so a bare pool query without the
 * tenant GUC would see no row and refuse every tenant. A database failure fails closed as 503,
 * never as the 409 (the tenant may be on `pricing`) and never as an allow. A new write route is
 * gated without a per-route decorator; the unit spec walks the controller's routes and asserts
 * each non-GET one is refused.
 */
import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool } from "pg";

import type { TenantContextRequest } from "../../context";
import { PG_POOL } from "../../database";
import { isAuthoringAllowed, tenantAuthority } from "../pricing-authority";

const SAFE_METHODS = new Set(["GET", "HEAD"]);

const AUTHORING_REFUSAL = {
  code: "pricing_authority_legacy",
  message: "Price authoring is not enabled for this tenant.",
} as const;

const AUTHORITY_UNAVAILABLE = {
  code: "service_unavailable",
  message: "Price authoring is temporarily unavailable.",
} as const;

@Injectable()
export class PricingAuthoringGuard implements CanActivate {
  private readonly logger = new Logger(PricingAuthoringGuard.name);

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<TenantContextRequest & { method?: string }>();
    if (SAFE_METHODS.has((request.method ?? "").toUpperCase())) return true;
    const tenantId = request.context?.tenantId ?? null;
    if (tenantId === null) throw new UnauthorizedException("Unauthorized");
    let authority: string | null;
    try {
      authority = await runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, (client) =>
        tenantAuthority(client, tenantId),
      );
    } catch (err) {
      this.logger.error(`pricing authority read failed for tenant ${tenantId}: ${err instanceof Error ? err.message : String(err)}`);
      throw new ServiceUnavailableException(AUTHORITY_UNAVAILABLE);
    }
    if (!isAuthoringAllowed(authority)) throw new HttpException(AUTHORING_REFUSAL, 409);
    return true;
  }
}
