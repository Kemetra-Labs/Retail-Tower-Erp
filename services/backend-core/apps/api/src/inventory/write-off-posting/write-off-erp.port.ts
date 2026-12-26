/**
 * RTV-32: what posting a hand write-off needs from the ERP sync side, declared by Inventory (an inverted port, like
 * `shipment-transfers/transfer-erp.port.ts`, and provided by the same `@Global()` module). Every method runs on the
 * caller's client, in its transaction and RLS context.
 */
import type { PoolClient } from 'pg';

export const WRITE_OFF_ERP_PORT = 'WRITE_OFF_ERP_PORT';

interface WriteOffErpRefs {
  readonly itemRef: string;
  readonly warehouseRef: string;
}

export interface WriteOffErpPort {
  /** The books start date while the tenant sends write-offs to ERPNext, else null. */
  postsFrom(client: PoolClient, tenantId: string): Promise<string | null>;
  /** Null without a confirmed Item mapping of the product or a stock Warehouse mapping of the store. */
  refs(client: PoolClient, storeId: string, productId: string): Promise<WriteOffErpRefs | null>;
  /** The `pending` posting row of one movement; returns its id. */
  insertIntent(
    client: PoolClient,
    input: {
      readonly tenantId: string;
      readonly storeId: string;
      readonly movementId: string;
      readonly externalId: string;
      readonly payloadHash: string;
    },
  ): Promise<string>;
}
