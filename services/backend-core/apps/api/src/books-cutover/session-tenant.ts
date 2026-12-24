/** The tenant check every books cutover route shares (RT-1702, moved out of its controller by RTV-81). */
import { BadRequestException, NotFoundException, UnauthorizedException } from "@nestjs/common";

import type { TenantContextRequest } from "../context";
import { BOOKS_CUTOVER_NOT_FOUND } from "./books-cutover.gate";
import { PathIdSchema } from "./books-cutover.query";

/** The session tenant, when `{tenant_id}` names it; any other tenant is the 404 (a malformed id is a 400). */
export function sessionTenant(request: TenantContextRequest, tenantId: string): string {
  const sessionTenantId = request.context?.tenantId ?? null;
  if (sessionTenantId === null) throw new UnauthorizedException("Unauthorized");
  const named = PathIdSchema.safeParse(tenantId);
  if (!named.success) throw new BadRequestException({ code: "validation_error", message: "tenant_id must be a valid UUID." });
  if (named.data !== sessionTenantId.toLowerCase()) throw new NotFoundException(BOOKS_CUTOVER_NOT_FOUND);
  return sessionTenantId;
}
