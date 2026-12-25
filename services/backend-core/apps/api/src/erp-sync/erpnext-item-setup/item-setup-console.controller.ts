/**
 * RTV-147 — the routes of `console-item-setup.openapi.yaml` 1.0.0-draft, on the HUMAN `cookieAuth` session only:
 *
 *   GET  /api/v1/tenants/{tenant_id}/item-setup                                     consoleGetItemSetup
 *   PUT  /api/v1/tenants/{tenant_id}/item-setup/mode                                consoleSetItemSetupMode
 *   GET  /api/v1/tenants/{tenant_id}/item-setup/products                            consoleListItemSetupProducts
 *   POST /api/v1/tenants/{tenant_id}/item-setup/products/ask-again                  consoleAskItemSetupAgain
 *   PUT  /api/v1/tenants/{tenant_id}/item-setup/products/unit                       consoleChooseItemSetupUnit
 *   PUT  /api/v1/platform/tenants/{tenant_id}/item-setup/creation-approval          platformSetItemCreationApproval
 *
 * The tenant routes are the owner's and the tenant admin's; `{tenant_id}` must be the session's tenant. The settings are
 * the whole company's, so a write needs access to every store (`AllStoreAccessGuard`). The platform route is a platform
 * admin's only (403), for any tenant. The writes audit themselves in their own transaction.
 */
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import type { z } from "zod";

import { PlatformAdminGuard } from "../../audit";
import { Roles, RolesGuard, SessionOnlyAdminGuard, type AuthedRequest } from "../../auth";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ConsoleRateLimit } from "../../console-rate-limit";
import { AllStoreAccessGuard, TenantContextGuard, type TenantContextRequest } from "../../context";
import {
  ApprovalSchema,
  AskAgainSchema,
  ChooseUnitSchema,
  ListQuerySchema,
  PathIdSchema,
  SetModeSchema,
  type ListQuery,
} from "./dto/item-setup-console.dto";
import {
  InvalidItemSetupCursorError,
  ItemSetupCheckFirstError,
  ItemSetupConsoleService,
  ItemSetupUnknownError,
  type Actor,
  type CreationApprovalBody,
  type ItemSetupBody,
  type ItemSetupProductBody,
} from "./item-setup-console.service";

const NOT_FOUND = { code: "not_found", message: "Not Found" } as const;

function pathTenant(tenantId: string): string {
  const named = PathIdSchema.safeParse(tenantId);
  if (!named.success) throw new BadRequestException({ code: "validation_error", message: "tenant_id must be a valid UUID." });
  return named.data;
}

/** The session's tenant, when `{tenant_id}` names it; any other tenant is the 404. */
function sessionTenant(request: TenantContextRequest, tenantId: string): string {
  const own = request.context?.tenantId?.toLowerCase();
  if (own === undefined) throw new UnauthorizedException("Unauthorized");
  if (pathTenant(tenantId) !== own) throw new NotFoundException(NOT_FOUND);
  return own;
}

function actorOf(request: TenantContextRequest, tenantId: string): Actor {
  const id = sessionTenant(request, tenantId);
  const actorUserId = request.context?.userId ?? null;
  if (actorUserId === null) throw new UnauthorizedException("Unauthorized");
  return { tenantId: id, actorUserId, requestId: request.requestId ?? null };
}

/** Throws the contract's refusal for what the service refused; anything else goes on (500). */
function refuse(err: unknown): never {
  if (err instanceof InvalidItemSetupCursorError) {
    throw new BadRequestException({ code: "validation_error", message: "cursor is not valid." });
  }
  if (err instanceof ItemSetupUnknownError) throw new NotFoundException(NOT_FOUND);
  if (err instanceof ItemSetupCheckFirstError) {
    throw new ConflictException({ code: "check_first", message: "Item setup must be checking, with an answer from ERPNext, before creation is approved." });
  }
  throw err;
}

@Controller("api/v1/tenants/:tenant_id/item-setup")
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard, RolesGuard)
@Roles("owner", "tenant_admin")
export class ItemSetupConsoleController {
  constructor(private readonly service: ItemSetupConsoleService) {}

  @Get()
  @ConsoleRateLimit("expensiveRead")
  @Header("Cache-Control", "no-store")
  read(@Req() request: TenantContextRequest, @Param("tenant_id") tenantId: string): Promise<ItemSetupBody> {
    return this.service.read(sessionTenant(request, tenantId));
  }

  @Put("mode")
  @UseGuards(AllStoreAccessGuard)
  @Header("Cache-Control", "no-store")
  setMode(
    @Req() request: TenantContextRequest,
    @Param("tenant_id") tenantId: string,
    @Body(new ZodValidationPipe(SetModeSchema)) body: z.infer<typeof SetModeSchema>,
  ): Promise<ItemSetupBody> {
    return this.service.setMode(actorOf(request, tenantId), body.mode);
  }

  @Get("products")
  @ConsoleRateLimit("expensiveRead")
  @Header("Cache-Control", "no-store")
  list(
    @Req() request: TenantContextRequest,
    @Param("tenant_id") tenantId: string,
    @Query(new ZodValidationPipe(ListQuerySchema)) query: ListQuery,
  ): Promise<{ items: ItemSetupProductBody[]; nextCursor: string | null }> {
    const id = sessionTenant(request, tenantId);
    return this.service.list(id, query).catch(refuse);
  }

  @Post("products/ask-again")
  @UseGuards(AllStoreAccessGuard)
  @HttpCode(204)
  askAgain(
    @Req() request: TenantContextRequest,
    @Param("tenant_id") tenantId: string,
    @Body(new ZodValidationPipe(AskAgainSchema)) body: z.infer<typeof AskAgainSchema>,
  ): Promise<void> {
    const actor = actorOf(request, tenantId);
    return this.service.askAgain(actor, body.productIds).catch(refuse);
  }

  @Put("products/unit")
  @UseGuards(AllStoreAccessGuard)
  @HttpCode(204)
  chooseUnit(
    @Req() request: TenantContextRequest,
    @Param("tenant_id") tenantId: string,
    @Body(new ZodValidationPipe(ChooseUnitSchema)) body: z.infer<typeof ChooseUnitSchema>,
  ): Promise<void> {
    const actor = actorOf(request, tenantId);
    return this.service.chooseUnit(actor, body.productIds, body.unit).catch(refuse);
  }
}

@Controller("api/v1/platform/tenants/:tenant_id/item-setup")
@UseGuards(SessionOnlyAdminGuard, PlatformAdminGuard)
export class ItemSetupPlatformController {
  constructor(private readonly service: ItemSetupConsoleService) {}

  @Put("creation-approval")
  @ConsoleRateLimit("onboarding")
  @Header("Cache-Control", "no-store")
  setCreationApproval(
    @Req() request: AuthedRequest,
    @Param("tenant_id") tenantId: string,
    @Body(new ZodValidationPipe(ApprovalSchema)) body: z.infer<typeof ApprovalSchema>,
  ): Promise<CreationApprovalBody> {
    const principal = request.principal;
    if (principal?.kind !== "session") throw new UnauthorizedException("Unauthorized");
    const actor = { tenantId: pathTenant(tenantId), actorUserId: principal.userId, requestId: request.requestId ?? null };
    return this.service.approveCreation(actor, body.approved).catch(refuse);
  }
}
