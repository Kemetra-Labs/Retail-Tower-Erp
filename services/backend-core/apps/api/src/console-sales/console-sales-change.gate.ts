/**
 * RTV-145 deployment switch for `consoleGetSalesChange`: off unless the API runs with
 * `CONSOLE_SALES_CHANGE_ENABLED=true` (the owner switches it on; no shop has it by default).
 * Read per request (the `isPosReturnsEnabled` convention).
 */
export function isSalesChangeEnabled(): boolean {
  return (process.env["CONSOLE_SALES_CHANGE_ENABLED"] ?? "").trim() === "true";
}
