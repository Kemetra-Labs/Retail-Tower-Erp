/**
 * RT-1742: the picker hook and logic live in `catalog-core` (shared with VNext). The classic
 * unknown-items link screen keeps importing the picker's cache keys from here, so `unknown-items`
 * needs no new import-boundary edge.
 */
export { pickerQueryKeys } from "@/catalog-core/useProductPicker";
