/**
 * The support access switch (RTV-58): `SUPPORT_ACCESS_MODE`.
 *
 * | Value    | Meaning |
 * |----------|---------|
 * | `off`    | Default. Support staff are admitted exactly as before; nothing is counted. |
 * | `report` | The same admission; each admitted request is also counted by its class in `support-access.registry.ts`. |
 *
 * Anything else is `off`, and boot logs a warning. `enforce` is not a supported
 * value.
 */
import { recordSupportAccessRequest } from "../observability/metrics/support-access.metrics";
import { supportAccessClass } from "./support-access.registry";

const SUPPORT_ACCESS_MODES = ["off", "report"] as const;
type SupportAccessMode = (typeof SUPPORT_ACCESS_MODES)[number];

interface SupportAccessModeReading {
  readonly mode: SupportAccessMode;
  /** False when a value is set that is not a supported mode. */
  readonly recognised: boolean;
}

type Env = Readonly<Record<string, string | undefined>>;

export function readSupportAccessMode(env: Env = process.env): SupportAccessModeReading {
  const value = (env["SUPPORT_ACCESS_MODE"] ?? "").trim().toLowerCase();
  if (value === "") return { mode: "off", recognised: true };
  const mode = SUPPORT_ACCESS_MODES.find((known) => known === value);
  return mode === undefined ? { mode: "off", recognised: false } : { mode, recognised: true };
}

/**
 * Count an admitted staff request in `report` mode. Never touches the database
 * and never throws: reporting must not change what staff can do.
 */
export function reportSupportAccess(request: { readonly handler: () => string; readonly route: string }): void {
  if (readSupportAccessMode().mode !== "report") return;
  try {
    recordSupportAccessRequest({ class: supportAccessClass(request.handler()), route: request.route });
  } catch {
    // A lost count is acceptable; a refused request is not.
  }
}
