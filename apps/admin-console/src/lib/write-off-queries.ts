/**
 * RTV-30 data layer: typed wrappers over the generated `apiClient` for the Backend-Core write-off
 * operations of `inventory/inventory.yaml` (RTV-28). Every shape is a projection of the generated
 * schema; there are no hand-written contract types. The four request writes carry an
 * `Idempotency-Key`; the limit PUT is a whole-value replace and carries none.
 */
import { apiClient } from "@/generated/client";
import type { InventorySchema } from "@/generated/schema";
import { settled } from "@/lib/settled";

type Schemas = InventorySchema.components["schemas"];

export type WriteOffLimitSetting = Schemas["WriteOffLimitSetting"];
export type WriteOffLimitValue = Schemas["WriteOffLimitValue"];
export type SetWriteOffLimitCommand = Schemas["SetWriteOffLimitCommand"];
export type WriteOffRequest = Schemas["WriteOffRequest"];
export type WriteOffRequestLine = Schemas["WriteOffRequestLine"];
export type WriteOffRequestList = Schemas["WriteOffRequestList"];
export type WriteOffRequestState = Schemas["WriteOffRequestState"];
export type WriteOffOverlap = Schemas["WriteOffOverlap"];
export type CreateWriteOffRequestCommand = Schemas["CreateWriteOffRequestCommand"];
export type CreateWriteOffRequestLine = Schemas["CreateWriteOffRequestLine"];
export type WriteOffBatch = Schemas["WriteOffBatch"];
export type WriteOffBatchList = Schemas["WriteOffBatchList"];

/** The list's filters: one state at a time; `canApprove` narrows the waiting ones. */
export interface WriteOffListQuery {
  state: WriteOffRequestState;
  canApprove?: boolean;
  storeId?: string;
  cursor?: string;
}

const LIMIT = "/api/inventory/v1/settings/write-off-limit" as const;
const LIST = "/api/inventory/v1/write-off-requests" as const;
const CREATE = "/api/inventory/v1/stores/{storeId}/write-off-requests" as const;
const ONE = "/api/inventory/v1/stores/{storeId}/write-off-requests/{requestId}" as const;
const BATCHES =
  "/api/inventory/v1/stores/{storeId}/products/{productId}/write-off-batches" as const;
const APPROVE = `${ONE}/approve` as const;
const REJECT = `${ONE}/reject` as const;
const CANCEL = `${ONE}/cancel` as const;

/** One waiting or decided request, by its store and id. */
export interface WriteOffRef {
  storeId: string;
  requestId: string;
}

/** GET .../settings/write-off-limit: the limit in effect (owner, tenant_admin, store_manager). */
export async function getWriteOffLimit(signal?: AbortSignal) {
  return settled(apiClient.GET(LIMIT, { signal }));
}

/** PUT .../settings/write-off-limit: the merchant's owner only. */
export async function setWriteOffLimit(command: SetWriteOffLimitCommand, signal?: AbortSignal) {
  return settled(apiClient.PUT(LIMIT, { body: command, signal }));
}

/** GET .../write-off-requests: a keyset page with the waiting numbers. */
export async function listWriteOffRequests(query: WriteOffListQuery) {
  return settled(apiClient.GET(LIST, { params: { query } }));
}

/** GET a page of the batches this store has a record of, for one product (RTV-71). */
export async function listWriteOffBatches(storeId: string, productId: string, cursor?: string) {
  const params = { path: { storeId, productId }, query: { cursor } };
  return settled(apiClient.GET(BATCHES, { params }));
}

/** GET one request with everything needed to decide it. */
export async function getWriteOffRequest({ storeId, requestId }: WriteOffRef) {
  return settled(apiClient.GET(ONE, { params: { path: { storeId, requestId } } }));
}

/** POST a new write-off: recorded at once, or waiting for approval. */
export async function createWriteOffRequest(
  storeId: string,
  body: CreateWriteOffRequestCommand,
  idempotencyKey: string,
  signal?: AbortSignal,
) {
  const params = { path: { storeId }, header: { "Idempotency-Key": idempotencyKey } };
  return settled(apiClient.POST(CREATE, { params, body, signal }));
}

function decisionParams(ref: WriteOffRef, idempotencyKey: string) {
  return {
    path: { storeId: ref.storeId, requestId: ref.requestId },
    header: { "Idempotency-Key": idempotencyKey },
  };
}

/** POST approve, naming the overlaps the approver ticked. */
export async function approveWriteOffRequest(
  ref: WriteOffRef,
  confirmedOverlapIds: string[],
  idempotencyKey: string,
  signal?: AbortSignal,
) {
  const params = decisionParams(ref, idempotencyKey);
  return settled(apiClient.POST(APPROVE, { params, body: { confirmedOverlapIds }, signal }));
}

/** POST reject, with a reason. */
export async function rejectWriteOffRequest(
  ref: WriteOffRef,
  reason: string,
  idempotencyKey: string,
  signal?: AbortSignal,
) {
  const params = decisionParams(ref, idempotencyKey);
  return settled(apiClient.POST(REJECT, { params, body: { reason }, signal }));
}

/** POST cancel (the recorder, or an owner or admin closing an expired one). */
export async function cancelWriteOffRequest(
  ref: WriteOffRef,
  reason: string | null,
  idempotencyKey: string,
  signal?: AbortSignal,
) {
  const params = decisionParams(ref, idempotencyKey);
  return settled(apiClient.POST(CANCEL, { params, body: { reason }, signal }));
}
