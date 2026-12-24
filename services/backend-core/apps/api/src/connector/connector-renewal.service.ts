/**
 * ConnectorRenewalService — RTV-119. Issues the replacement of the credential a Connector is using, for that Connector.
 * The registration row is locked first, so renewals of one registration run one at a time and a disabled one gets none.
 * A suspended or deleted tenant gets none either, so its access still ends with the credential.
 * The audit row commits with the credential and names ids only, never the secret.
 */
import { Inject, Injectable } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import { ERP_SYSTEM_ACTOR_USER_ID } from "@data-pulse-2/db/schema";
import type { Pool } from "pg";

import { insertAuditRowInTransaction } from "../audit";
import { issueConnectorRenewal, type ConnectorCredentialRef, type ConnectorRenewalResult } from "../auth";
import { PG_POOL } from "../database";
import { recordConnectorLifecycle } from "../observability/metrics/api.metrics";
import { tenantNameAndStatus } from "../tenants";
import { connectorRenewalEnabled, connectorRenewalLeadDays } from "./connector-renewal.config";
import { DEFAULT_CREDENTIAL_EXPIRY_DAYS } from "./dto/register-connector.dto";

@Injectable()
export class ConnectorRenewalService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async renew(ref: ConnectorCredentialRef): Promise<ConnectorRenewalResult> {
    if (!connectorRenewalEnabled()) return { kind: "not_due" };
    const terms = { leadDays: connectorRenewalLeadDays(), lifetimeDays: DEFAULT_CREDENTIAL_EXPIRY_DAYS };
    return await runWithTenantContext(this.pool, { tenantId: ref.tenantId, isPlatformAdmin: false }, async (client) => {
      const registration = await client.query(
        `SELECT 1 FROM connector_registration WHERE id = $1 AND disabled_at IS NULL FOR NO KEY UPDATE`,
        [ref.registrationId],
      );
      if (registration.rowCount === 0) return { kind: "not_due" };
      if ((await tenantNameAndStatus(client, ref.tenantId))?.status !== "active") return { kind: "not_due" };
      const result = await issueConnectorRenewal(client, ref, terms);
      if (result.kind === "issued") {
        await insertAuditRowInTransaction(client, {
          tenantId: ref.tenantId,
          actorUserId: ERP_SYSTEM_ACTOR_USER_ID,
          storeId: null,
          action: "connector.credential.renewal_issued",
          targetType: "connector_registration",
          targetId: ref.registrationId,
          requestId: null,
          metadata: { credential_id: result.credential.credentialId, replaces_credential_id: ref.tokenId },
        });
        recordConnectorLifecycle();
      }
      return result;
    });
  }
}
