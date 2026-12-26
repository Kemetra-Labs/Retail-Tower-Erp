import type { MessageKey } from "@/i18n";
import type { CatalogBrand } from "@/lib/brand-queries";
import type { WrapperResult } from "@/lib/write-outcome";
/**
 * RT-1338 brands (RT-1334 contract): pure rules of the brand list and editor. No React, no fetch.
 *
 * - Read: the roles that read the catalog (owner, tenant_admin, store_manager). Write (create,
 *   rename): owner and tenant_admin, as the contract says. The nav and the controls mirror the
 *   roles; Backend-Core is the authority and answers a non-disclosing 404 otherwise.
 * - A brand name is trimmed at its ends (the catalog's D5) and is 1 to 200 characters.
 * - There is no retire or delete in the contract: a brand can be created and renamed only.
 *
 * Helpers return message keys, never copy (RT-399).
 */
import { canReadCatalog } from "./catalogLogic";
import { type NameRefusal, classifyNameRefusal, validateName } from "./nameWrite";
import { canWriteCatalog } from "./productFormLogic";

export const canReadBrands = canReadCatalog;
export const canManageBrands = canWriteCatalog;

export const validateBrandName = (raw: string): MessageKey | undefined =>
  validateName(raw, "brands");

export type BrandWriteOutcome = { kind: "ok"; brand: CatalogBrand } | NameRefusal;

export function classifyBrandWrite(
  result: WrapperResult & { data?: CatalogBrand },
  op: "create" | "rename",
): BrandWriteOutcome {
  if (result.status < 300 && result.data) return { kind: "ok", brand: result.data };
  return classifyNameRefusal(result, op, "brands");
}
