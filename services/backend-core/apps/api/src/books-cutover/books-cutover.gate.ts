/**
 * RT-1702: the deployment gate of `console-books-cutover.openapi.yaml` 1.1.0-draft. Owner decision of 2026-12-04 on
 * RT-1684 (comment 19798): the opening write family is for LAB AND SYNTHETIC TENANTS ONLY.
 *
 * | Variable                             | Meaning |
 * |--------------------------------------|---------|
 * | `RT_BOOKS_CUTOVER_ENABLED`           | `true` turns the surface on; anything else (or unset) leaves it off. |
 * | `RT_BOOKS_CUTOVER_TENANT_ALLOWLIST`  | Comma-separated ids of the lab and synthetic tenants that may use it. Unset or blank: none. |
 *
 * Fail closed: an entry that is not a UUID is ignored, never widened. Every operation is the non-disclosing 404 for a
 * tenant the gate does not admit, checked before the role, so a real merchant cannot even learn the surface exists.
 */
import { type CanActivate, type ExecutionContext, Injectable, NotFoundException } from "@nestjs/common";

import type { TenantContextRequest } from "../context";

const TENANT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const BOOKS_CUTOVER_NOT_FOUND = { code: "not_found", message: "Not Found" } as const;

/** The tenants the deployment admits, lower case; empty when the switch is off. */
export function admittedTenants(env: Readonly<Record<string, string | undefined>>): ReadonlySet<string> {
  if (env["RT_BOOKS_CUTOVER_ENABLED"] !== "true") return new Set();
  const entries = (env["RT_BOOKS_CUTOVER_TENANT_ALLOWLIST"] ?? "").split(",").map((e) => e.trim());
  return new Set(entries.filter((e) => TENANT_UUID.test(e)).map((e) => e.toLowerCase()));
}

@Injectable()
export class BooksCutoverGateGuard implements CanActivate {
  canActivate(execCtx: ExecutionContext): boolean {
    const tenantId = execCtx.switchToHttp().getRequest<TenantContextRequest>().context?.tenantId ?? null;
    // Read per request, so a deployment change needs no code path of its own (tests flip it the same way).
    if (tenantId !== null && admittedTenants(process.env).has(tenantId.toLowerCase())) return true;
    throw new NotFoundException(BOOKS_CUTOVER_NOT_FOUND);
  }
}
