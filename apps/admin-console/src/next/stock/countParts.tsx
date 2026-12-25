import { useOverviewSession } from "@/attention/useOverviewPanels";
import { type MessageKey, useT } from "@/i18n";
import type { CountSessionsReadinessBoundary } from "@/lib/count-session-queries";
import { RefusedSalesHint } from "@/stock-core/RefusedSalesHint";
import { TimezoneHint, ZonePair } from "@/stock-core/TimezoneHint";
import {
  type CountOutcome,
  boundaryKey,
  countStateKey,
  deviceReasonKey,
  warehouseReasonKey,
} from "@/stock-core/countLogic";
import type { InventoryError, PagedState } from "@/stock-core/inventoryRead";
import { Ic } from "../icons";
import { Mono } from "../panel/Mono";
import { shortRef } from "../today/format";
import { Pill, type PillKind } from "../ui";
import type { StockCopy } from "./copy";
import { LoadMore, Loading } from "./parts";

/**
 * RT-1753 (W1) the small parts the VNext count pages share. Every refusal, state and error reads
 * from the classic catalog by its machine code (`counts.*`), never the server's words, so both
 * consoles say the same thing. Machine data is LTR-isolated.
 */

// RT-1784: Mono moved to next/panel; re-exported here so every Stock import keeps working.
export { Mono };

const STATE_PILLS: Readonly<Record<string, PillKind>> = {
  open: "info",
  cut_taken: "info",
  submitted: "warn",
  approved: "info",
  posting: "info",
  confirmed: "ok",
  closed: "ok",
  needs_attention: "crit",
  cancelled: "unknown",
};

export function StatePill({ state }: Readonly<{ state: string }>): React.JSX.Element {
  const t = useT();
  return <Pill kind={STATE_PILLS[state] ?? "unknown"}>{t(countStateKey(state))}</Pill>;
}

/** A name a lookup resolved (a product, a person), else a short id as machine data. */
export function NameOrRef({
  id,
  name,
}: Readonly<{ id: string; name: string | undefined }>): React.JSX.Element {
  if (name === undefined) return <Mono value={shortRef(id)} />;
  return <bdi dir="auto">{name}</bdi>;
}

const PLAIN_READ_KEYS: Partial<Record<InventoryError["kind"], MessageKey>> = {
  session: "inventory.error.session",
  forbidden: "inventory.error.forbidden",
  rejected: "inventory.error.rejected",
};

function readMessage(t: ReturnType<typeof useT>, error: InventoryError, keys: ReadKeys): string {
  if (error.kind === "not-found") return t(keys.notFound);
  if (error.kind === "rate-limited") {
    return error.retryAfter
      ? t("inventory.error.rateLimitedFor", { count: error.retryAfter })
      : t("inventory.error.rateLimited");
  }
  return t(PLAIN_READ_KEYS[error.kind] ?? keys.failed);
}

interface ReadKeys {
  failed: MessageKey;
  notFound: MessageKey;
}

/** A count read that failed: the classic words, the request id, and a retry where one can help. */
export function CountReadError({
  error,
  keys,
  retry,
  retryLabel,
}: Readonly<{
  error: InventoryError;
  keys: ReadKeys;
  retry: () => void;
  retryLabel: string;
}>): React.JSX.Element {
  const t = useT();
  const canRetry = error.kind === "generic" || error.kind === "rate-limited";
  return (
    <div className="d-today-readerr" role="alert">
      <Ic name="alert" size="sm" />
      <span>
        {readMessage(t, error, keys)}
        {error.requestId ? (
          <>
            {" "}
            <Mono value={error.requestId} />
          </>
        ) : null}
      </span>
      {canRetry ? (
        <button type="button" className="d-btn d-btn--sm" onClick={retry}>
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}

/** What blocks the submit (RTV-37), as the server named it: one line per device or mapped warehouse. */
function Blockers({
  details,
}: Readonly<{
  details: NonNullable<Extract<CountOutcome, { kind: "rejected" }>["blockers"]>;
}>): React.JSX.Element {
  const t = useT();
  const { role } = useOverviewSession();
  // [key, shown, reason]: the key is the full id (short labels of two ids can collide).
  type Line = readonly [string, string, MessageKey];
  const groups: ReadonlyArray<{ title: MessageKey; lines: readonly Line[] }> = [
    {
      title: "counts.cut.devices",
      lines: details.devices.map(
        (d): Line => [d.deviceId, shortRef(d.deviceId), deviceReasonKey(d.reason)],
      ),
    },
    {
      title: "counts.cut.warehouses",
      lines: details.warehouses.map(
        (w): Line => [w.warehouseRef, w.warehouseRef, warehouseReasonKey(w.reason)],
      ),
    },
  ];
  return (
    <div className="d-count-blockers" data-testid="count-blockers">
      {groups
        .filter((g) => g.lines.length > 0)
        .map((g) => (
          <section key={g.title} aria-label={t(g.title)}>
            <h3>{t(g.title)}</h3>
            <ul>
              {g.lines.map(([key, ref, reason]) => (
                <li key={key}>
                  <Mono value={ref} /> · {t(reason)}
                </li>
              ))}
            </ul>
          </section>
        ))}
      <RefusedSalesHint devices={details.devices} role={role} />
    </div>
  );
}

function Unmet({
  unmet,
}: Readonly<{ unmet: readonly CountSessionsReadinessBoundary[] }>): React.JSX.Element {
  const t = useT();
  return (
    <ul className="d-count-blockers" data-testid="count-unmet">
      {unmet.map((u, i) => (
        <li key={`${u.code}|${u.storeId ?? ""}|${i}`}>
          {t(boundaryKey(u.code))}
          {u.timezones ? (
            <>
              {" "}
              <ZonePair store={u.timezones.store} site={u.timezones.erpnextSite} />
            </>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * A write that was refused or got no answer, in place: what happened (the classic message), the
 * machine code and request id, and what blocks it when the server named it. Nothing for `ok`.
 */
export function CountOutcomeLine(
  props: Readonly<{ outcome: CountOutcome | null; title: string }>,
): React.JSX.Element | null {
  const t = useT();
  const { outcome, title } = props;
  if (outcome?.kind !== "failed" && outcome?.kind !== "rejected") return null;
  if (outcome.kind === "failed") {
    return (
      <div className="d-linebanner d-count-crit" role="alert" data-testid="count-outcome">
        <Ic name="alert" size="sm" />
        <span className="sp">
          <strong>{title}.</strong> {t("counts.error.noAnswer")}
        </span>
      </div>
    );
  }
  const wait = outcome.status === 429 ? outcome.retryAfter : undefined;
  const message = wait ? t("counts.error.rateLimitedFor", { count: wait }) : t(outcome.messageKey);
  const tone = outcome.status === 409 ? "d-linebanner--warn" : "d-count-crit";
  return (
    <div
      className={`d-linebanner ${tone} d-count-outcome`}
      role="alert"
      data-testid="count-outcome"
    >
      <Ic name="alert" size="sm" />
      <div className="sp">
        <p>
          <strong>{title}.</strong> {message}
        </p>
        {outcome.code ? (
          <p className="d-muted">
            {t.rich("counts.error.code", { code: <Mono value={outcome.code} /> })}
          </p>
        ) : null}
        {outcome.requestId ? (
          <p className="d-muted">
            <Mono value={outcome.requestId} />
          </p>
        ) : null}
        {outcome.blockers ? <Blockers details={outcome.blockers} /> : null}
        {outcome.zones ? <TimezoneHint zones={outcome.zones} /> : null}
        {outcome.unmet && outcome.unmet.length > 0 ? <Unmet unmet={outcome.unmet} /> : null}
      </div>
    </div>
  );
}

/** A panel read that failed, in the panel's inset. */
export function PanelReadError({
  c,
  error,
  keys,
  retry,
}: Readonly<{
  c: StockCopy;
  error: InventoryError;
  keys: ReadKeys;
  retry: () => void;
}>): React.JSX.Element {
  return (
    <div className="d-stock-pad">
      <CountReadError error={error} keys={keys} retry={retry} retryLabel={c.retry} />
    </div>
  );
}

/** What a keyset-paged list shows instead of rows: its first read running or failed, else null. */
export function pagedFirstRead(
  c: StockCopy,
  list: PagedState<unknown>,
  keys: ReadKeys,
): React.JSX.Element | null {
  if (list.isLoading) return <Loading c={c} height={260} />;
  if (!list.error) return null;
  return <PanelReadError c={c} error={list.error} keys={keys} retry={list.retry} />;
}

/** Under a keyset-paged list: a failed later read (the loaded rows stay), then Load more. */
export function PagedFoot({
  c,
  list,
  keys,
  label,
}: Readonly<{
  c: StockCopy;
  list: PagedState<unknown>;
  keys: ReadKeys;
  label: string;
}>): React.JSX.Element {
  return (
    <>
      {list.inlineError ? (
        <PanelReadError c={c} error={list.inlineError} keys={keys} retry={list.retry} />
      ) : null}
      <LoadMore c={c} list={list} label={label} />
    </>
  );
}
