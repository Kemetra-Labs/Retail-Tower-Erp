/**
 * ConnectorRenewalController — RTV-119. Serves `erpnext-connector/credential-renewal.yaml`:
 *   POST /api/connector/v1/erpnext/credential/renew   connectorRenewCredential
 *
 * The machine connector bearer and the registration's environment, as on the feeds. The Connector can only renew the
 * credential it presents; nothing in the body names one. The 201 carries a secret: it is never cached, never stored for
 * replay (no `@Idempotent`; a repeat inside the hour is 409) and not `@Auditable` (the service writes its own row).
 */
import { Body, ConflictException, Controller, Header, HttpCode, HttpStatus, Post, Req, UnauthorizedException, UseGuards } from "@nestjs/common";
import { z } from "zod";

import { ConnectorAuthGuard, ConnectorEnvironmentGuard, type AuthedRequest } from "../auth";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ConnectorRenewalService } from "./connector-renewal.service";

const EmptyBodySchema = z.object({}).strict().optional();

interface RenewedCredentialBody {
  readonly credentialId: string;
  readonly registrationId: string;
  readonly secret: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

const REFUSALS = {
  not_due: { code: "renewal_not_due", message: "This credential is not due for renewal." },
  recently_issued: { code: "renewal_recently_issued", message: "A replacement was issued less than an hour ago." },
} as const;

@Controller("api/connector/v1/erpnext/credential")
@UseGuards(ConnectorAuthGuard, ConnectorEnvironmentGuard)
export class ConnectorRenewalController {
  constructor(private readonly renewals: ConnectorRenewalService) {}

  @Post("renew")
  @HttpCode(HttpStatus.CREATED)
  @Header("Cache-Control", "no-store")
  @Header("Pragma", "no-cache")
  async renew(
    @Req() request: AuthedRequest,
    @Body(new ZodValidationPipe(EmptyBodySchema)) _body: unknown,
  ): Promise<RenewedCredentialBody> {
    const { connector, principal } = request;
    if (!connector || principal?.kind !== "token") throw new UnauthorizedException("Unauthorized");
    const { tenantId, registrationId } = connector;
    const result = await this.renewals.renew({ tenantId, registrationId, tokenId: principal.tokenId });
    if (result.kind !== "issued") throw new ConflictException(REFUSALS[result.kind]);
    const { credentialId, secret, issuedAt, expiresAt } = result.credential;
    return { credentialId, registrationId, secret, issuedAt: issuedAt.toISOString(), expiresAt: expiresAt.toISOString() };
  }
}
