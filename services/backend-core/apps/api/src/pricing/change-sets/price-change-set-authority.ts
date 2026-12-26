/**
 * RTV-21: the route guard reads the authority before the write's transaction. A rollback (R1) holds the
 * publish lock while it sets `legacy`, so a publish that waited for it must read the row again.
 */
import type { PoolClient } from "pg";

import { isAuthoringAllowed, tenantAuthority } from "../pricing-authority";
import { lockPricingPublish } from "../pricing-publish-lock";
import { PriceChangeSetConflictError } from "./price-change-sets.projections";

export async function lockPublishForAuthoring(client: Pick<PoolClient, "query">, tenantId: string): Promise<void> {
  await lockPricingPublish(client, tenantId);
  if (!isAuthoringAllowed(await tenantAuthority(client, tenantId))) throw new PriceChangeSetConflictError("pricing_authority_legacy");
}
