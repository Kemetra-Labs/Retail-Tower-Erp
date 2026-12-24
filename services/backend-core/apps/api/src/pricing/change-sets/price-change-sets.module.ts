/**
 * PriceChangeSetsModule — RT-1484 (RT-282 PR-09b): the authoring runtime of
 * `pricing/price-change-sets.yaml` (list, create, get, update, cancel; validate and preview,
 * PR-4b). See `price-change-sets.controller.ts`.
 *
 * Imports:
 *   - `AuthModule`        — `PG_POOL` (the service and the authoring guard's authority read) and
 *                           the human `SessionOnlyAdminGuard`.
 *   - `ContextModule`     — `TenantContextGuard` and the `MembershipRepository` the store access check uses.
 *   - `IdempotencyModule` — the interceptor `@Idempotent("required")` engages on every write.
 *
 * The authoring gate is the tenant's `tenant_pricing_authority` row (spec 044 §6.1, pricing
 * bundle B): `PricingAuthoringGuard` admits a write only when `authority = 'pricing'`.
 */
import { Module } from "@nestjs/common";

import { AuthModule } from "../../auth/auth.module";
import { ContextModule } from "../../context/context.module";
import { IdempotencyModule } from "../../idempotency/idempotency.module";
import { PricingAuthoringGuard } from "./price-authoring.guard";
import { PriceChangeSetsController } from "./price-change-sets.controller";
import { PriceChangeSetsService } from "./price-change-sets.service";

@Module({
  imports: [AuthModule, ContextModule, IdempotencyModule],
  controllers: [PriceChangeSetsController],
  providers: [PriceChangeSetsService, PricingAuthoringGuard],
})
export class PriceChangeSetsModule {}
