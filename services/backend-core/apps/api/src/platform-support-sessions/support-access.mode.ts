/**
 * The support access switch (RTV-58): `SUPPORT_ACCESS_MODE`.
 *
 * | Value    | Meaning |
 * |----------|---------|
 * | `off`    | Default. Support staff are admitted exactly as before; nothing is counted. |
 * | `report` | The same admission; each admitted request is also counted by its class in `support-access.registry.ts` and, for `view` and `repair:*`, by whether a grant covers it. |
 *
 * Anything else is `off`, and boot logs a warning. `enforce` is not a supported
 * value.
 */
import { recordSupportAccessRequest } from "../observability/metrics/support-access.metrics";
import { supportAccessClass, type SupportAccessClass } from "./support-access.registry";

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

export type SupportGrantedAccess = "view" | "tills" | "sync" | "connection";
/** The grant a class needs; none for `platform`, and no grant covers `never`. */
const GRANTED: Readonly<Partial<Record<SupportAccessClass, SupportGrantedAccess>>> = {
  view: "view",
  "repair:tills": "tills",
  "repair:sync": "sync",
  "repair:connection": "connection",
};

/** Lookups running at once. The rest count as `unknown`, so reporting never takes the pool from requests. */
const MAX_LOOKUPS = 2;
let lookups = 0;

/**
 * Count an admitted staff request in `report` mode. Never throws and never
 * delays the request: for a `view` or `repair:*` route the grant is looked up on its own
 * connection, after admission; a failed or skipped lookup counts as `unknown`.
 */
export function reportSupportAccess(
  request: { readonly handler: () => string; readonly route: string },
  hasGrant: (access: SupportGrantedAccess) => Promise<boolean>,
): void {
  if (readSupportAccessMode().mode !== "report") return;
  try {
    const { route } = request;
    const accessClass = supportAccessClass(request.handler());
    const access = GRANTED[accessClass];
    if (access === undefined) {
      recordSupportAccessRequest({ class: accessClass, route, grant: "not_checked" });
      return;
    }
    if (lookups >= MAX_LOOKUPS) {
      recordSupportAccessRequest({ class: accessClass, route, grant: "unknown" });
      return;
    }
    const lookup = hasGrant(access);
    lookups += 1;
    void lookup
      .finally(() => {
        lookups -= 1;
      })
      .then(
        (held) => (held ? "held" : "none"),
        () => "unknown" as const,
      )
      .then((grant) => recordSupportAccessRequest({ class: accessClass, route, grant }))
      .catch(() => undefined);
  } catch {
    // A lost count is acceptable; a refused request is not.
  }
}
