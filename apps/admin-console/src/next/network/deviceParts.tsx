import { DateTime, type MessageKey, useT } from "@/i18n";
import { isPastExpiry, lastSeenView, trustStateView } from "@/lib/deviceLogic";
import type { SaleQueueState } from "@/lib/saleQueueLogic";
import type { DeviceError } from "@/lib/useDevices";
import { useTodayCopy } from "../today/copy";
import { ReadError } from "../today/parts";
import { Pill } from "../ui";
import { LoadMoreButton } from "../workspace";

/**
 * RT-1794 (N2) the device presenters of the Stores & team workspace. The words are the classic
 * catalog's (`devices.*`); the rules are the classic ones, now in `src/lib`: nothing reads as
 * "healthy", an active credential is neutral (never the success colour), last seen without a record
 * is "not recorded", and an unknown source or state stays unknown (RT-287 D-Q6).
 */

/**
 * A time in the store's zone when it is known. Isolated but not forced LTR: the formatter writes
 * Arabic month names, which an LTR run would reorder (fresh-lens review of #1101).
 */
export function When({ value, zone }: Readonly<{ value: string; zone?: string }>) {
  return (
    <bdi>
      <DateTime value={value} timeZone={zone} />
    </bdi>
  );
}

export function DeviceLabel({ label }: Readonly<{ label: string | null }>) {
  const t = useT();
  return label ? (
    <bdi dir="auto">{label}</bdi>
  ) : (
    <span className="d-muted">{t("devices.list.unlabelled")}</span>
  );
}

/** Trust is the credential's state only: active is a quiet word, revoked is critical, retired muted. */
export function TrustPill({ trustState }: Readonly<{ trustState: string }>) {
  const t = useT();
  const view = trustStateView({ trustState });
  if (view.key === "devices.trust.unknown") return <Pill kind="unknown">{t(view.key)}</Pill>;
  if (view.tone === "danger") return <Pill kind="crit">{t(view.key)}</Pill>;
  return <span className={view.tone === "muted" ? "d-muted" : "d-net-quiet"}>{t(view.key)}</span>;
}

export function LastSeenText({
  lastSeenAt,
  lastSeenSource,
  zone,
}: Readonly<{ lastSeenAt: string | null; lastSeenSource: string | null; zone?: string }>) {
  const t = useT();
  const view = lastSeenView({ lastSeenAt, lastSeenSource });
  if (view.kind === "notRecorded") return <span className="d-muted">{t(view.key)}</span>;
  return (
    <span className="d-net-who">
      <When value={view.at} zone={zone} />
      {view.sourceKnown ? (
        <small className="d-muted">{t(view.sourceKey)}</small>
      ) : (
        <Pill kind="unknown">{t(view.sourceKey)}</Pill>
      )}
    </span>
  );
}

/** What needs attention, from recorded fields only (classic `Attention`): no invented threshold. */
export function AttentionFlags({
  device,
  now,
  stranded,
}: Readonly<{
  device: { custodyExceptionShiftId: string | null; trustState: string; expiresAt: string };
  now: number;
  stranded: boolean;
}>) {
  const t = useT();
  const flags: React.JSX.Element[] = [];
  if (device.custodyExceptionShiftId) {
    flags.push(
      <Pill key="custody" kind="crit">
        {t("devices.attention.custody")}
      </Pill>,
    );
  }
  if (stranded) {
    flags.push(
      <Pill key="stranded" kind="crit">
        {t("devices.attention.strandedSales")}
      </Pill>,
    );
  }
  if (device.trustState === "active" && isPastExpiry(device.expiresAt, now)) {
    flags.push(
      <Pill key="expiry" kind="warn">
        {t("devices.attention.pastExpiry")}
      </Pill>,
    );
  }
  if (flags.length === 0) return <span className="d-muted">{t("devices.list.noAttention")}</span>;
  return <span className="d-net-flags">{flags}</span>;
}

const QUEUE_KEYS: Record<Exclude<SaleQueueState["kind"], "counts">, MessageKey> = {
  loading: "devices.saleQueue.loading",
  unavailable: "devices.saleQueue.unavailable",
  unknown: "devices.saleQueue.unknown",
};

/** The till's unsent sales as of its last beat; Unknown is never 0 (RT-1312). */
export function SaleQueueText({ state, zone }: Readonly<{ state: SaleQueueState; zone?: string }>) {
  const t = useT();
  if (state.kind !== "counts") {
    const key = QUEUE_KEYS[state.kind];
    return state.kind === "unknown" ? (
      <Pill kind="unknown">{t(key)}</Pill>
    ) : (
      <span className="d-muted">{t(key)}</span>
    );
  }
  return (
    <span className="d-net-who">
      <span>{t("devices.saleQueue.pending", { count: state.pending })}</span>
      {state.deadLetter > 0 ? (
        <Pill kind="crit">{t("devices.saleQueue.deadLetter", { count: state.deadLetter })}</Pill>
      ) : null}
      {state.held > 0 ? (
        <Pill kind="crit">{t("devices.saleQueue.held", { count: state.held })}</Pill>
      ) : null}
      <small className="d-muted">
        {t.rich("devices.saleQueue.asOf", { time: <When value={state.heartbeatAt} zone={zone} /> })}
      </small>
    </span>
  );
}

/**
 * A device read that failed (classic `DeviceError`): a refusal is the uniform "not available"
 * (`notAvailable`, never "forbidden"), an ended session says so, anything else offers a retry with
 * the request id. A rejected filter (400) offers to clear the filters instead.
 */
export function DeviceReadFailure({
  error,
  notAvailable,
  hint,
  retry,
  clear,
}: Readonly<{
  error: DeviceError;
  notAvailable: MessageKey;
  hint?: MessageKey;
  retry: () => void;
  clear?: () => void;
}>) {
  const t = useT();
  const today = useTodayCopy();
  if (error.kind === "not-found") {
    return (
      <section className="d-panel d-net-line">
        <p>{t(notAvailable)}</p>
        {hint ? <p className="d-muted">{t(hint)}</p> : null}
      </section>
    );
  }
  if (error.kind === "session") {
    return (
      <section className="d-panel d-net-line" role="alert">
        <p>{t("devices.list.sessionExpired")}</p>
      </section>
    );
  }
  if (error.kind === "rejected" && clear) {
    return (
      <section className="d-panel d-net-line" role="alert">
        <p>{t("devices.list.filterRejected")}</p>
        <button type="button" className="d-btn d-btn--sm" onClick={clear}>
          {t("devices.list.clearFilters")}
        </button>
      </section>
    );
  }
  return (
    <section className="d-panel">
      <ReadError c={today} requestId={error.requestId} retry={retry} />
    </section>
  );
}

/** What a keyset list's foot needs: rows so far, a continuation error, and Load more. */
interface Paged {
  rows: readonly unknown[];
  inlineError?: DeviceError;
  retry: () => void;
  hasMore: boolean;
  isFetchingNextPage: boolean;
  loadMore: () => void;
}

/**
 * The foot of a keyset list: how many rows are loaded (never a total: none is served), a failed
 * continuation that keeps the rows with an inline retry, and Load more.
 */
export function PagedFoot({ list, loadedKey }: Readonly<{ list: Paged; loadedKey: MessageKey }>) {
  const t = useT();
  const today = useTodayCopy();
  return (
    <div className="d-net-foot">
      {list.inlineError ? (
        <ReadError c={today} requestId={list.inlineError.requestId} retry={list.retry} />
      ) : null}
      <span className="d-muted">{t(loadedKey, { count: list.rows.length })}</span>
      {list.hasMore ? (
        <LoadMoreButton
          busy={list.isFetchingNextPage}
          onLoad={list.loadMore}
          label={t("devices.list.loadMore")}
          busyLabel={t("common.loading")}
        />
      ) : null}
    </div>
  );
}
