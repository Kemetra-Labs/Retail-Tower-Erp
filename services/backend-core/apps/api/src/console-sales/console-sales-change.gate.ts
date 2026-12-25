import { type CanActivate, Injectable, NotFoundException } from "@nestjs/common";

/**
 * RTV-145 deployment switch for `consoleGetSalesChange`: off unless the API runs with
 * `CONSOLE_SALES_CHANGE_ENABLED=true` (the owner switches it on; no shop has it by default).
 * Read per request (the `isPosReturnsEnabled` convention).
 */
export function isSalesChangeEnabled(): boolean {
  return (process.env["CONSOLE_SALES_CHANGE_ENABLED"] ?? "").trim() === "true";
}

/**
 * The switch as a guard, so that it answers before the query is validated: while it is off, every
 * request that passes the other guards is the same 404, whatever it asks.
 */
@Injectable()
export class SalesChangeSwitchGuard implements CanActivate {
  canActivate(): boolean {
    if (!isSalesChangeEnabled()) throw new NotFoundException({ code: "not_found", message: "Not Found" });
    return true;
  }
}
