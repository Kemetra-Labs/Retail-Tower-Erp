/**
 * TenantVatSettingController — RT-1694 slice 2: `tenant-vat-setting.openapi.yaml` 1.0.0-draft on the HUMAN
 * `cookieAuth` session (`SessionOnlyAdminGuard`). `{tenant_id}` must be the session's own tenant (any other is the
 * 404); the owner and the tenant admin read, only the owner (or a session platform admin) publishes
 * (`VatSettingOwnerGuard`). The publish is `@Idempotent("required")` and writes its own
 * `tenant_vat_setting.changed` audit row in the service transaction; the reads are `@Auditable`.
 */
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";

import { annotateAudit, Auditable } from "../audit";
import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../auth";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { TenantContextGuard, type TenantContextRequest } from "../context";
import { Idempotent } from "../idempotency";
import { VAT_NOT_FOUND, VatSettingOwnerGuard } from "./vat-setting-owner.guard";
import { InvalidVatCursorError } from "./vat-setting.projections";
import {
  PAGE_SIZE_DEFAULT,
  PathIdSchema,
  PublishVatSettingSchema,
  RevisionListQuerySchema,
  type PublishVatSettingBody,
  type RevisionListQuery,
} from "./vat-setting.query";
import {
  TenantVatSettingService,
  VatSettingRefusedError,
  type RevisionPageBody,
  type TenantVatSettingBody,
} from "./vat-setting.service";

const SETTING = "api/v1/tenants/:tenant_id/vat-setting";

const REFUSAL_MESSAGES: Readonly<Record<VatSettingRefusedError["code"], string>> = {
  vat_setting_changed_concurrently: "The VAT setting changed since it was read. Reload and retry.",
  vat_setting_unchanged: "The VAT setting already has this value.",
  vat_products_without_category: "Some products a branch sells have no VAT category that can be posted. Choose one for each first.",
};

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class TenantVatSettingController {
  constructor(private readonly service: TenantVatSettingService) {}

  @Get(SETTING)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Auditable("tenant_vat_setting.read")
  read(@Req() request: TenantContextRequest, @Param("tenant_id") tenantId: string): Promise<TenantVatSettingBody> {
    const id = sessionTenant(request, tenantId);
    annotateAudit(request, { tenant_id: id });
    return this.service.read(id);
  }

  @Get(`${SETTING}/revisions`)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Auditable("tenant_vat_setting.revisions_listed")
  revisions(
    @Req() request: TenantContextRequest,
    @Param("tenant_id") tenantId: string,
    @Query(new ZodValidationPipe(RevisionListQuerySchema)) query: RevisionListQuery,
  ): Promise<RevisionPageBody> {
    const id = sessionTenant(request, tenantId);
    annotateAudit(request, { tenant_id: id });
    return mapErrors(() =>
      this.service.revisions({ tenantId: id, cursor: query.cursor ?? null, limit: query.page_size ?? PAGE_SIZE_DEFAULT }),
    );
  }

  @Post(`${SETTING}/revisions`)
  @HttpCode(201)
  @UseGuards(RolesGuard, VatSettingOwnerGuard)
  @Roles("owner", "tenant_admin")
  @Idempotent("required")
  publish(
    @Req() request: TenantContextRequest,
    @Param("tenant_id") tenantId: string,
    @Body(new ZodValidationPipe(PublishVatSettingSchema)) body: PublishVatSettingBody,
  ): Promise<TenantVatSettingBody> {
    const id = sessionTenant(request, tenantId);
    const actorUserId = request.context?.userId ?? null;
    if (actorUserId === null) throw new UnauthorizedException("Unauthorized");
    return mapErrors(() =>
      this.service.publish({
        tenantId: id,
        actorUserId,
        requestId: request.requestId ?? null,
        expectedRevisionId: body.expectedRevisionId,
        vatRegistered: body.vatRegistered,
        reason: body.reason,
      }),
    );
  }
}

const INVALID_TENANT_ID = { code: "validation_error", message: "tenant_id must be a valid UUID." } as const;

/** The session tenant, when `{tenant_id}` names it; any other tenant is the 404 (a malformed id is a 400). */
function sessionTenant(request: TenantContextRequest, tenantId: string): string {
  const sessionTenantId = request.context?.tenantId ?? null;
  if (sessionTenantId === null) throw new UnauthorizedException("Unauthorized");
  const named = PathIdSchema.safeParse(tenantId);
  if (!named.success) throw new BadRequestException(INVALID_TENANT_ID);
  if (named.data === sessionTenantId.toLowerCase()) return sessionTenantId;
  throw new NotFoundException(VAT_NOT_FOUND);
}

/** Maps the service's refusals to the contract's 4xx; anything else propagates (500). */
async function mapErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof InvalidVatCursorError) {
      throw new BadRequestException({ code: "validation_error", message: "cursor is not valid." });
    }
    if (err instanceof VatSettingRefusedError) {
      throw new HttpException({ code: err.code, message: REFUSAL_MESSAGES[err.code] }, err.status);
    }
    throw err;
  }
}
