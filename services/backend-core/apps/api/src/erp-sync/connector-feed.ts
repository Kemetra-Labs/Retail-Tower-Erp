/**
 * What the ERP feeds share that the Connector pulls and reports on (RTV-42, RTV-147): the tenant of its token, the
 * replayed answer of a report that was already recorded, and the instant it observed something.
 */
import { UnauthorizedException } from "@nestjs/common";
import type { Response } from "express";
import { z } from "zod";

import type { AuthedRequest } from "../auth";

/** The tenant comes from the connector's token only (§XII). */
export function connectorTenantOf(req: AuthedRequest): string {
  const principal = req.principal;
  if (principal?.kind !== "token" || principal.tenantId === null) throw new UnauthorizedException("Unauthorized");
  return principal.tenantId;
}

/** The body of a recorded report: 201 the first time, 200 with `Idempotent-Replayed` for the same report again. */
export function recordedReport<T>(res: Response, result: { readonly replayed: boolean; readonly view: T }): T {
  if (result.replayed) {
    res.setHeader("Idempotent-Replayed", "true");
    res.status(200);
  }
  return result.view;
}

const END_OF_TIME = Date.UTC(10_000, 0, 1);
/** An instant in UTC, so the database can hold it whatever offset it came with; year 0, past year 9999 and impossible offsets are refused. */
export const ObservedInstant = z
  .string()
  .max(64)
  .datetime({ offset: true })
  .refine((v) => Date.parse(v) > 0 && Date.parse(v) < END_OF_TIME, "not a valid instant")
  .transform((v) => new Date(v).toISOString());
