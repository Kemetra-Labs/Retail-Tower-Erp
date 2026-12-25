/**
 * RT-1072 (RT-977 §5, §7) — the sale detail's posting repair: the shared `repairPosting` write
 * (`@/lib/usePostingSend`), then the sale detail is read again.
 */
import { type PostingSendState, usePostingSend } from "@/lib/usePostingSend";
import { type SaleScope, saleQueryKeys } from "@/sales-core/useSales";
import { useQueryClient } from "@tanstack/react-query";
import type { PostingSide } from "./postingFailureLogic";

export { postingRepairTiming } from "@/lib/usePostingSend";

export interface PostingRepairTarget {
  scope: SaleScope;
  saleRef: string;
}

export type PostingRepairState = PostingSendState<PostingSide>;

export function usePostingRepair(target: PostingRepairTarget): PostingRepairState {
  const queryClient = useQueryClient();
  return usePostingSend<PostingSide>(() => {
    void queryClient.invalidateQueries({
      queryKey: saleQueryKeys.detail(target.scope, target.saleRef),
      exact: true,
    });
  });
}
