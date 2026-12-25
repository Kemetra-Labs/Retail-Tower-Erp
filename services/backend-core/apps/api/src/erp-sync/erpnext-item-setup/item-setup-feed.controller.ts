/**
 * ItemSetupFeedController — RTV-147. Serves `erpnext-connector/item-setup-feed.yaml`:
 *   GET  /api/connector/v1/erpnext/item-setup-requests                      itemSetupPullRequests
 *   POST /api/connector/v1/erpnext/item-setup-requests/{requestRef}/report  itemSetupSubmitReport
 *
 * The machine connector bearer and the registration's environment, as on the supplier balance feed; the tenant comes
 * from the token only (§XII). The report's 4 MiB body limit is in `common/json-body-limits.ts`.
 */
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";

import { connectorTenantOf, recordedReport } from "../connector-feed";
import { Auditable } from "../../audit";
import { ConnectorAuthGuard, ConnectorEnvironmentGuard, type AuthedRequest } from "../../auth";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { Idempotent } from "../../idempotency";
import { ItemSetupReportSchema, type ItemSetupReport } from "./dto/item-setup-report.dto";
import {
  ItemSetupFeedService,
  ItemSetupNotFoundError,
  ItemSetupSettledError,
  ItemSetupValidationError,
  type ItemSetupRequestWire,
  type RecordedItemSetupReport,
} from "./item-setup-feed.service";

function httpError(err: unknown): unknown {
  if (err instanceof ItemSetupNotFoundError) {
    return new NotFoundException({ code: "not_found", message: "Item setup request not found." });
  }
  if (err instanceof ItemSetupSettledError) {
    return new ConflictException({ code: "request_already_settled", message: "This request already has a recorded report." });
  }
  if (err instanceof ItemSetupValidationError) {
    return new BadRequestException({ code: "validation_error", message: err.message });
  }
  return err;
}

@Controller("api/connector/v1/erpnext")
@UseGuards(ConnectorAuthGuard, ConnectorEnvironmentGuard)
export class ItemSetupFeedController {
  constructor(private readonly service: ItemSetupFeedService) {}

  /** Not audited: it runs about once a minute for every tenant and changes no business record. */
  @Get("item-setup-requests")
  async pullRequests(@Req() req: AuthedRequest): Promise<{ items: readonly ItemSetupRequestWire[] }> {
    return { items: await this.service.pull(connectorTenantOf(req)) };
  }

  @Post("item-setup-requests/:requestRef/report")
  @Idempotent("required")
  @Auditable("erpnext.item_setup.reported")
  @HttpCode(201)
  async submitReport(
    @Req() req: AuthedRequest,
    @Param("requestRef", new ParseUUIDPipe()) requestRef: string,
    @Body(new ZodValidationPipe(ItemSetupReportSchema)) body: ItemSetupReport,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RecordedItemSetupReport> {
    try {
      return recordedReport(res, await this.service.report(connectorTenantOf(req), requestRef.toLowerCase(), body));
    } catch (err) {
      throw httpError(err);
    }
  }
}
