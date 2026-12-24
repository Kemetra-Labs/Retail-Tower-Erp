/**
 * ErpnextSupplierBalanceController — RTV-42. Serves `erpnext-connector/supplier-balance-feed.yaml`:
 *   GET  /api/connector/v1/erpnext/supplier-balance-requests                      supplierBalancePullRequests
 *   POST /api/connector/v1/erpnext/supplier-balance-requests/{requestRef}/report  supplierBalanceSubmitReport
 *
 * The machine connector bearer and the registration's environment, as on the stock-import routes; the tenant comes from
 * the token only (§XII). The report's 8 MiB body limit, pre-authentication and 503 are in `common/json-body-limits.ts`.
 */
import { BadRequestException, ConflictException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";

import { Auditable } from "../../audit";
import { ConnectorAuthGuard, ConnectorEnvironmentGuard, type AuthedRequest } from "../../auth";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { Idempotent } from "../../idempotency";
import { SupplierBalanceReportSchema, type SupplierBalanceReport } from "./dto/supplier-balance.dto";
import {
  ErpnextSupplierBalanceService,
  SupplierBalanceNotFoundError,
  SupplierBalanceSettledError,
  SupplierBalanceValidationError,
  type RecordedSupplierBalanceReport,
  type SupplierBalanceRequestWire,
} from "./erpnext-supplier-balance.service";

function tenantOf(req: AuthedRequest): string {
  const principal = req.principal;
  if (principal?.kind !== "token" || principal.tenantId === null) throw new UnauthorizedException("Unauthorized");
  return principal.tenantId;
}

function httpError(err: unknown): unknown {
  if (err instanceof SupplierBalanceNotFoundError) {
    return new NotFoundException({ code: "not_found", message: "Supplier balance request not found." });
  }
  if (err instanceof SupplierBalanceSettledError) {
    return new ConflictException({ code: "request_already_settled", message: "This request already has a recorded report." });
  }
  if (err instanceof SupplierBalanceValidationError) {
    return new BadRequestException({ code: "validation_error", message: err.message });
  }
  return err;
}

@Controller("api/connector/v1/erpnext")
@UseGuards(ConnectorAuthGuard, ConnectorEnvironmentGuard)
export class ErpnextSupplierBalanceController {
  constructor(private readonly service: ErpnextSupplierBalanceService) {}

  /** Not audited: it runs about once a minute for every tenant and changes no business record. */
  @Get("supplier-balance-requests")
  async pullRequests(@Req() req: AuthedRequest): Promise<{ items: readonly SupplierBalanceRequestWire[] }> {
    return { items: await this.service.pull(tenantOf(req)) };
  }

  @Post("supplier-balance-requests/:requestRef/report")
  @Idempotent("required")
  @Auditable("erpnext.supplier_balance.reported")
  @HttpCode(201)
  async submitReport(
    @Req() req: AuthedRequest,
    @Param("requestRef", new ParseUUIDPipe()) requestRef: string,
    @Body(new ZodValidationPipe(SupplierBalanceReportSchema)) body: SupplierBalanceReport,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RecordedSupplierBalanceReport> {
    try {
      const result = await this.service.report(tenantOf(req), requestRef.toLowerCase(), body);
      if (result.replayed) {
        res.setHeader("Idempotent-Replayed", "true");
        res.status(200);
      }
      return result.view;
    } catch (err) {
      throw httpError(err);
    }
  }
}
