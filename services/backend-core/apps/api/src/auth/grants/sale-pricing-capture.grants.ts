/**
 * RTV-20 B5 (0197): sale capture inserts what a till recorded about how it priced
 * a sale, and price revalidation reads it. Append-only for every role (a
 * trigger): no UPDATE, never DELETE or TRUNCATE. The auth lookup role has
 * BYPASSRLS, so any grant would expose every tenant's sale facts.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

export const GRANTS: GrantFragment = {
  deployScripts: ["sale-pricing-capture-domain-grants.sql"],
  domainRequired: [
    ["sale_line_pricing_capture", "SELECT"],
    ["sale_line_pricing_capture", "INSERT"],
    ["sale_pricing_context", "SELECT"],
    ["sale_pricing_context", "INSERT"],
  ],
  lookupForbidden: [
    ["sale_line_pricing_capture", ALL_TABLE_PRIVILEGES],
    ["sale_pricing_context", ALL_TABLE_PRIVILEGES],
  ],
  lookupAllowed: [],
};
