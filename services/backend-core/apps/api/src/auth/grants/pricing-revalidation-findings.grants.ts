/**
 * RTV-20 B5 (0201): async sale price revalidation inserts findings and Pricing
 * Health reads them. Append-only for every role (a trigger): no UPDATE, never
 * DELETE or TRUNCATE. The auth lookup role has BYPASSRLS, so any grant would
 * expose every tenant's sale evidence.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

export const GRANTS: GrantFragment = {
  deployScripts: ["pricing-revalidation-findings-domain-grants.sql"],
  domainRequired: [
    ["pricing_sale_line_findings", "SELECT"],
    ["pricing_sale_line_findings", "INSERT"],
  ],
  lookupForbidden: [["pricing_sale_line_findings", ALL_TABLE_PRIVILEGES]],
  lookupAllowed: [],
};
