/**
 * LostDemandCaptureAuthGuard — `posCaptureLostDemand`'s credential gate (RT-1843 slice RT-1844,
 * `catalog/lost-demand.yaml` 1.1.0-draft).
 *
 * A cashier who signed in with a PIN holds no `pos_operator` envelope (their authority is the live
 * cashier admission), so before this gate their lost-demand events waited on the till until a manager
 * signed in. The route now accepts the two ALTERNATIVE credentials of captureSale (RT-224 Option B),
 * with the shared flow of `CompositePosAuthGuard` (RT-1229):
 *
 *   1. Envelope path: the body carries no `operator_user_id`. The request goes to `PosOperatorAuthGuard`
 *      and to nothing else, exactly as before (bearer auth plus the live operator re-check; the operator
 *      is the actor).
 *   2. Device path: the body carries `operator_user_id` (its PRESENCE selects this path, so an envelope
 *      that carries it is the generic 401, and a device token without it is read as an envelope and
 *      fails the same way).
 *        a. `PosDeviceAuthGuard` resolves the bearer to an active device of an active tenant; tenant,
 *           store and terminal come from that row only.
 *        b. The strict capture body (a malformed body from an authenticated device is the usual 400; the
 *           handler's pipe runs the same schema again).
 *        c. `PgOperatorAttributionVerifier` (reused, not copied) with `captured_at` as the instant: a
 *           cashier admission of this device and store for the claimed user whose window covers it
 *           (120 s skew on both edges, no future dating, the 7-day back-dating cap), plus the live
 *           cashier eligibility rules. An ended or expired admission still covers events recorded inside
 *           its window, because the till drains after sign-out.
 *           The RT-1619 exception for sales (an admission ended by `authorization_revoked` still attributes
 *           without the live recheck, plus a `late_sale_verified` audit row) does NOT apply: a lost-demand event
 *           is not a sale, so the live eligibility rules always run and a revoked cashier is refused.
 *        d. Only then is the VERIFIED cashier published as the operator.
 *
 * Residual risk (as on captureSale and the cashier void): the till itself creates its cashier admissions after
 * the local PIN check, so a holder of a valid device token who also obtained an eligible cashier's admission can
 * attribute events to that cashier. The claim only binds the event to an admission the server recorded for this
 * device; it is not a second factor. A lost-demand event moves no stock or money.
 *
 * Refusals: a bad, revoked or missing credential on either path is the generic 401; a refused claim from
 * an AUTHENTICATED device is the generic 403 `refused`, one body for every cause (to the POS a device 401
 * means "device revoked"), logged once with allowlisted fields and a fixed event name; never the claimed
 * user, the token, the body or the instant.
 *
 * The route carries `@DeviceBearer()` so the global FailClosedAuthGuard defers here;
 * route-auth-markers.enforcement.spec.ts lists this guard as a reviewed composite that runs
 * PosDeviceAuthGuard.
 */
import { type ExecutionContext, Inject, Injectable, Optional } from "@nestjs/common";
import type { Logger } from "@data-pulse-2/shared";

import { CompositePosAuthGuard, type CompositeGate, PosDeviceAuthGuard, PosOperatorAuthGuard } from "../../auth";
import { ROOT_LOGGER } from "../../common/logging.interceptor";
import type { TenantContextRequest } from "../../context";
import {
  OPERATOR_ATTRIBUTION_VERIFIER,
  type AttributionRefusal,
  type DeviceScope,
  type OperatorAttributionVerifier,
} from "../../pos-cashier-admissions";
import { CaptureLostDemandSchema } from "./lost-demand.dto";

/** The body field whose presence selects the device path. */
const LOST_DEMAND_OPERATOR_FIELD = "operator_user_id";

/** The refusal log's fixed `event` per cause (redaction matrix §3.4 `event`). */
export const LOST_DEMAND_REFUSAL_EVENTS: Readonly<Record<AttributionRefusal, string>> = {
  future_dated: "lost_demand.capture.operator_refused.future_dated",
  no_covering_admission: "lost_demand.capture.operator_refused.no_covering_admission",
  admission_too_old: "lost_demand.capture.operator_refused.admission_too_old",
  membership_inactive: "lost_demand.capture.operator_refused.membership_inactive",
  user_deleted: "lost_demand.capture.operator_refused.user_deleted",
  role_ineligible: "lost_demand.capture.operator_refused.role_ineligible",
  store_inactive: "lost_demand.capture.operator_refused.store_inactive",
  store_not_accessible: "lost_demand.capture.operator_refused.store_not_accessible",
  profile_incomplete: "lost_demand.capture.operator_refused.profile_incomplete",
};

/** True when the body names a cashier (any value), as `operatorUserId` does on captureSale. */
export function selectsLostDemandDevicePath(body: unknown): boolean {
  return typeof body === "object" && body !== null && Object.hasOwn(body, LOST_DEMAND_OPERATOR_FIELD);
}

@Injectable()
export class LostDemandCaptureAuthGuard extends CompositePosAuthGuard {
  /**
   * Class-referenced on the route, so reflection-instantiated: every dependency is an explicit,
   * module-resolvable token (LostDemandModule). The device gate comes first, as it runs first on its path.
   */
  constructor(
    @Inject(PosDeviceAuthGuard) deviceGate: CompositeGate,
    @Inject(PosOperatorAuthGuard) envelopeGate: CompositeGate,
    @Inject(OPERATOR_ATTRIBUTION_VERIFIER) private readonly attribution: OperatorAttributionVerifier,
    @Optional() @Inject(ROOT_LOGGER) logger?: Pick<Logger, "warn">,
  ) {
    super(envelopeGate, deviceGate, logger);
  }

  /** The device path is selected by `operator_user_id` in the body (any value). */
  protected carriesCashierSelector(request: TenantContextRequest): boolean {
    return selectsLostDemandDevicePath(request.body);
  }

  /** No per-route policy on the lost-demand capture. */
  protected routeOf(_context: ExecutionContext): undefined {
    return undefined;
  }

  /** Steps b and c: the strict body (400), then the claim at `captured_at` (generic 403 `refused`). */
  protected async verifiedCashier(request: TenantContextRequest, scope: DeviceScope): Promise<string> {
    const body = CaptureLostDemandSchema.parse(request.body);
    const userId = body.operator_user_id;
    if (userId === undefined) throw this.refused();
    const verdict = await this.attribution.verify({
      tenantId: scope.tenantId,
      storeId: scope.storeId,
      deviceId: scope.deviceId,
      userId,
      occurredAt: body.captured_at,
      // Not a sale: no RT-1619 exception and no `late_sale_verified` row; a revoked cashier is refused.
      revokedBoundaryException: false,
    });
    if (!verdict.ok) {
      this.logRefusal(
        request,
        scope,
        LOST_DEMAND_REFUSAL_EVENTS[verdict.cause],
        "posCaptureLostDemand: operator claim refused",
      );
      throw this.refused();
    }
    return userId;
  }
}
