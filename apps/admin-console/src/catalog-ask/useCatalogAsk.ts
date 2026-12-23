/**
 * RTV-56 hook: one submit of the catalog Ask panel. Every submit and retry is a new request with a
 * fresh `Idempotency-Key` (it is also the Gateway's quota reservation key). A request that threw
 * before any status is a plain `error`. Nothing here logs the request or the answer.
 */
import { useTenantBound } from "@/components/ai-answer/useTenantBound";
import {
  type ManagerCatalogExplainRequest,
  consoleExplainCatalogQuality,
} from "@/lib/ai-manager-catalog-queries";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import { useMutation } from "@tanstack/react-query";
import { type CatalogOutcome, classifyCatalog } from "./catalogAskLogic";

export type CatalogAskState =
  | { status: "idle" | "loading" }
  | { status: "done"; outcome: CatalogOutcome };

const explain = (sent: ManagerCatalogExplainRequest): Promise<CatalogOutcome> =>
  consoleExplainCatalogQuality(sent, newIdempotencyKey()).then(classifyCatalog, () => ({
    kind: "error" as const,
  }));

export function useCatalogAsk(): {
  state: CatalogAskState;
  ask: (request: ManagerCatalogExplainRequest) => void;
} {
  const bound = useTenantBound();
  const { isPending, data, mutate } = useMutation({
    mutationFn: (sent: ManagerCatalogExplainRequest) =>
      bound<CatalogOutcome>(() => explain(sent), { kind: "error" }),
  });
  const state: CatalogAskState = isPending
    ? { status: "loading" }
    : data
      ? { status: "done", outcome: data }
      : { status: "idle" };
  return { state, ask: mutate };
}
