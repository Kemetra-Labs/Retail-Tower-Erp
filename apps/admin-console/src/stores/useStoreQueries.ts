/**
 * The store reads and writes the classic store screens use. RT-1779 (N1) moved the list and detail
 * reads, and RT-1796 (N3) the writes, to `@/lib`; this path keeps serving them.
 */
export { useStoreList } from "@/lib/useStoreList";
export { useStoreDetail } from "@/lib/useStoreDetail";
export * from "@/lib/useStoreWrites";
