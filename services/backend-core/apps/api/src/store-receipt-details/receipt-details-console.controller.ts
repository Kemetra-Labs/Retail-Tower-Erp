/**
 * StoreReceiptDetailsConsoleController — RTV-166: the Console operations of `store-receipt-details.openapi.yaml`.
 *
 *   GET  /api/v1/stores/{store_id}/receipt-details   consoleGetStoreReceiptDetails
 *   POST /api/v1/stores/{store_id}/receipt-details   consoleSetStoreReceiptDetails
 *
 * Auth: the human `cookieAuth` session only (`SessionOnlyAdminGuard` → `TenantContextGuard` → `RolesGuard`,
 * default deny → 404). Saving is `owner` / `tenant_admin`; reading is also open to `store_manager`. The service
 * bounds both by the caller's store scope. The save writes its own audit row, so it carries no `@Auditable`.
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
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";

import { annotateAudit, Auditable } from "../audit";
import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../auth";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { consoleSession, TenantContextGuard, type TenantContextRequest } from "../context";
import { Idempotent } from "../idempotency";
import { SetReceiptDetailsSchema, StoreIdSchema, type SetReceiptDetailsBody } from "./receipt-details.query";
import {
  ConcurrentReceiptDetailsChangeError,
  ReceiptStoreNotFoundError,
  StoreReceiptDetailsService,
  type StoreReceiptDetailsBody,
} from "./receipt-details.service";

/** The one 404 body of this surface, equal to the `RolesGuard` refusal (FR-ISO-4). */
const NOT_FOUND = { code: "not_found", message: "Not Found" } as const;

const PATH = "api/v1/stores/:store_id/receipt-details";

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class StoreReceiptDetailsConsoleController {
  constructor(private readonly service: StoreReceiptDetailsService) {}

  @Get(PATH)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin", "store_manager")
  @Auditable("store_receipt_details.store_read")
  read(@Req() request: TenantContextRequest, @Param("store_id") storeId: string): Promise<StoreReceiptDetailsBody> {
    const input = consoleSession(request);
    const id = parseStoreId(storeId);
    annotateAudit(request, { store_id: id });
    return mapErrors(() => this.service.storeRead(input, id));
  }

  @Post(PATH)
  @HttpCode(200)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Idempotent("required")
  save(
    @Req() request: TenantContextRequest,
    @Param("store_id") storeId: string,
    @Body(new ZodValidationPipe(SetReceiptDetailsSchema)) body: SetReceiptDetailsBody,
  ): Promise<StoreReceiptDetailsBody> {
    const input = consoleSession(request);
    const userId = input.context.userId;
    if (userId === null || userId === undefined) throw new UnauthorizedException("Unauthorized");
    const id = parseStoreId(storeId);
    return mapErrors(() =>
      this.service.save({ ...input, actorUserId: userId, requestId: request.requestId ?? null }, id, body),
    );
  }
}

/** A request-shape error, checked before any read: it discloses nothing. */
function parseStoreId(value: string): string {
  const parsed = StoreIdSchema.safeParse(value);
  if (!parsed.success) {
    throw new BadRequestException({ code: "validation_error", message: "store_id must be a valid UUID." });
  }
  return parsed.data;
}

async function mapErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ReceiptStoreNotFoundError) throw new NotFoundException(NOT_FOUND);
    if (error instanceof ConcurrentReceiptDetailsChangeError) {
      throw new HttpException(
        { code: error.message, message: "The details changed since they were read. Reload and retry." },
        409,
      );
    }
    throw error;
  }
}
