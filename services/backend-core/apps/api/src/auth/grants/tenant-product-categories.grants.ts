/**
 * RTV-165: the Console creates, renames and retires categories, so the domain
 * role holds SELECT + INSERT and a column-level UPDATE on `name` and
 * `retired_at` only (which also lets a product write share-lock the row). It can
 * never move a category to another tenant or rewrite `created_by`. No DELETE
 * policy; never DELETE or TRUNCATE. The auth lookup role has BYPASSRLS, so any
 * grant would expose every tenant's categories.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

export const GRANTS: GrantFragment = {
  deployScripts: ["tenant-product-categories-domain-grants.sql"],
  domainRequired: [
    ["tenant_product_categories", "SELECT"],
    ["tenant_product_categories", "INSERT"],
  ],
  domainRequiredColumns: [
    ["tenant_product_categories", "name", "UPDATE"],
    ["tenant_product_categories", "retired_at", "UPDATE"],
  ],
  lookupForbidden: [["tenant_product_categories", ALL_TABLE_PRIVILEGES]],
  lookupAllowed: [],
};
