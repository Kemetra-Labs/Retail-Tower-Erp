import { useId, type JSX, type ReactNode } from 'react';

import { formatHumanCount, formatHumanMoney } from '../../../ui/format/human-format';
import { NO_PRICE_LABEL } from '../../../scan/scan-messages';
import { DIAGNOSTICS_COPY } from './diagnostics-copy';
import {
  formatSyncTime,
  freshnessText,
  freshnessView,
  refreshMessage,
  type FreshnessView,
} from './diagnostics-model';
import type { ProductSnapshotDisplay } from '../../../../shared/catalogue/product-snapshot';
import type {
  CatalogueCountsResponse,
  CatalogueFreshnessResponse,
  CatalogueRefreshResponse,
} from '../../../../shared/bridge-api';
import type { PricingStatus } from '../../../../shared/catalogue/pricing-status';
import { ClockRepair } from '../../pricing/ClockRepair';
import {
  CLOCK_STATE_COPY,
  OFFLINE_MODE_COPY,
  PRICING_COPY,
  pricingNoticeText,
} from '../../pricing/pricing-copy';
import '../manager.css';

/**
 * RT-503 (VN-S10 S10-6) — the four read-only panels of the diagnostics page
 * (G-6 state 12). Presentation only: the screen owns every bridge call. No
 * token or secret is a prop here, so none can reach the DOM.
 */

function Panel(
  props: Readonly<{ heading: string; testId: string; children: ReactNode }>,
): JSX.Element {
  const headingId = useId();
  return (
    <section className="v5-manager-panel" aria-labelledby={headingId} data-testid={props.testId}>
      <div className="v5-manager-panel__head">
        <h2 id={headingId}>{props.heading}</h2>
      </div>
      <div className="v5-manager-panel__body">{props.children}</div>
    </section>
  );
}

/** A count with Western digits, isolated left-to-right. */
function Num({ children }: Readonly<{ children: ReactNode }>): JSX.Element {
  return <span className="v5-manager-num">{children}</span>;
}

/** Digits inside an Arabic sentence get the same isolated, monospaced treatment. */
function withNumbers(text: string): ReactNode[] {
  return text
    .split(/(\d[\d,]*)/)
    .map((part, i) => (/^\d/.test(part) ? <Num key={i}>{part}</Num> : part));
}

export interface DevicePanelProps {
  paired: {
    tenant_id: string;
    branch_id: string;
    terminal_id: string;
    terminal_label: string;
  } | null;
}

export function DevicePanel({ paired }: Readonly<DevicePanelProps>): JSX.Element {
  const copy = DIAGNOSTICS_COPY.device;
  return (
    <Panel heading={copy.heading} testId="diagnostics-pairing">
      {paired === null ? (
        <p>{copy.notPaired}</p>
      ) : (
        <dl className="v5-manager-facts">
          <dt>{copy.tenant}</dt>
          <dd className="v5-manager-id">{paired.tenant_id}</dd>
          <dt>{copy.branch}</dt>
          <dd className="v5-manager-id">{paired.branch_id}</dd>
          <dt>{copy.terminal}</dt>
          <dd className="v5-manager-id">{paired.terminal_id}</dd>
          <dt>{copy.label}</dt>
          <dd>
            <bdi className="v5-manager-ltr">{paired.terminal_label}</bdi>
          </dd>
        </dl>
      )}
    </Panel>
  );
}

function SyncState({ view }: Readonly<{ view: FreshnessView }>): JSX.Element {
  const text = freshnessText(view);
  const at = view.kind === 'synced' || view.kind === 'empty' ? view.at : null;
  return (
    <span data-testid="diagnostics-sync-state">
      {text}
      {text !== null && at !== null ? ' ' : null}
      {at !== null && <time dateTime={at}>{formatSyncTime(at)}</time>}
    </span>
  );
}

export interface SyncPanelProps {
  freshness: CatalogueFreshnessResponse | null;
  refreshKind: CatalogueRefreshResponse['kind'] | null;
  onRefresh: () => void;
}

export function SyncPanel(props: Readonly<SyncPanelProps>): JSX.Element {
  const copy = DIAGNOSTICS_COPY.sync;
  return (
    <Panel heading={copy.heading} testId="diagnostics-sync">
      <dl className="v5-manager-facts">
        <dt>{copy.lastUpdated}</dt>
        <dd>
          <SyncState view={freshnessView(props.freshness)} />
        </dd>
      </dl>
      <div>
        <button
          type="button"
          className="v5-manager-btn v5-btn"
          data-testid="diagnostics-refresh"
          onClick={props.onRefresh}
        >
          {copy.refresh}
        </button>
      </div>
      <output data-testid="diagnostics-refresh-status">
        {props.refreshKind === null ? '' : refreshMessage(props.refreshKind)}
      </output>
    </Panel>
  );
}

/** RTV-20 (spec 043 §7.3) — the price list the till holds. Shown only while prices come from one. */
export function PricingPanel({
  status,
}: Readonly<{ status: PricingStatus | null }>): JSX.Element | null {
  if (status === null) return null;
  const { applied, failure, last_check_at: at } = status;
  return (
    <Panel heading={PRICING_COPY.heading} testId="diagnostics-pricing">
      <dl className="v5-manager-facts">
        <dt>{PRICING_COPY.state}</dt>
        <dd>
          {status.notice === null ? PRICING_COPY.current : pricingNoticeText(status, status.notice)}
        </dd>
        <dt>{PRICING_COPY.lastCheck}</dt>
        <dd>
          {at === null ? (
            PRICING_COPY[status.checked ? 'unknown' : 'never']
          ) : (
            <time dateTime={at}>{formatSyncTime(at)}</time>
          )}
        </dd>
        <dt>{PRICING_COPY.applied}</dt>
        <dd>
          {applied === null ? (
            PRICING_COPY.none
          ) : (
            <Num>{`${String(applied.revision)} / ${String(applied.epoch)}`}</Num>
          )}
        </dd>
        <dt>{PRICING_COPY.mode}</dt>
        <dd>{OFFLINE_MODE_COPY[status.offline_mode]}</dd>
        <dt>{PRICING_COPY.clock}</dt>
        <dd>{CLOCK_STATE_COPY[status.clock_state]}</dd>
        {failure !== null && (
          <>
            <dt>{PRICING_COPY.failure}</dt>
            <dd>
              <bdi className="v5-manager-ltr">{`${String(failure.revision)} · ${failure.code}`}</bdi>
            </dd>
          </>
        )}
      </dl>
      <ClockRepair offered={status.clock_repairable} />
    </Panel>
  );
}

export function CountsPanel({
  counts,
}: Readonly<{ counts: CatalogueCountsResponse | null }>): JSX.Element {
  const copy = DIAGNOSTICS_COPY.counts;
  let body: JSX.Element;
  if (counts === null) {
    body = <p>{DIAGNOSTICS_COPY.loading}</p>;
  } else if (counts.kind === 'refused') {
    body = <p>{DIAGNOSTICS_COPY.unavailable}</p>;
  } else {
    body = (
      <dl className="v5-manager-facts">
        <dt>{copy.products}</dt>
        <dd className="v5-manager-num">{formatHumanCount(counts.products)}</dd>
        <dt>{copy.barcodes}</dt>
        <dd className="v5-manager-num">{formatHumanCount(counts.barcodes)}</dd>
      </dl>
    );
  }
  return (
    <Panel heading={copy.heading} testId="diagnostics-counts">
      {body}
    </Panel>
  );
}

export interface SearchPanelProps {
  query: string;
  onQueryChange: (query: string) => void;
  /** The Arabic result line, or null before a search was made. */
  message: string | null;
  /** RT-860: the matched products, in the order the bridge ranked them. Empty = no list. */
  items: readonly ProductSnapshotDisplay[];
  /** The bridge cut the list at its limit. */
  truncated: boolean;
}

/**
 * RT-860 (G6C addendum): one read-only row. Name, then pack and SKU, then the price. A
 * search row carries a SKU and never a barcode (OD-2 = A), so none is drawn.
 */
function MatchRow({ product }: Readonly<{ product: ProductSnapshotDisplay }>): JSX.Element {
  return (
    <li className="v5-diagnostics-hit">
      <div className="v5-diagnostics-hit__copy">
        <span className="v5-diagnostics-hit__name">{product.display_name_ar}</span>
        {(Boolean(product.unit_pack_label) || Boolean(product.sku)) && (
          <span className="v5-diagnostics-hit__meta">
            {Boolean(product.unit_pack_label) && <span>{product.unit_pack_label}</span>}
            {Boolean(product.sku) && (
              <bdi className="v5-diagnostics-hit__sku" dir="ltr">
                {product.sku}
              </bdi>
            )}
          </span>
        )}
      </div>
      <span
        className="v5-diagnostics-hit__price"
        dir={product.price_minor === null ? undefined : 'ltr'}
      >
        {product.price_minor === null ? NO_PRICE_LABEL : formatHumanMoney(product.price_minor)}
      </span>
    </li>
  );
}

export function SearchPanel(props: Readonly<SearchPanelProps>): JSX.Element {
  const inputId = useId();
  const copy = DIAGNOSTICS_COPY.search;
  return (
    <Panel heading={copy.heading} testId="diagnostics-search">
      <div className="v5-manager-field">
        <label htmlFor={inputId}>{copy.label}</label>
        <input
          id={inputId}
          className="v5-manager-input"
          type="search"
          autoComplete="off"
          value={props.query}
          onChange={(e) => {
            props.onQueryChange(e.target.value);
          }}
        />
      </div>
      <output data-testid="diagnostics-search-results">
        {props.message === null ? '' : withNumbers(props.message)}
      </output>
      {props.items.length > 0 && (
        // One tab stop so a keyboard can scroll the list; no row takes focus or acts.
        <ul className="v5-diagnostics-hits" tabIndex={0} aria-label={copy.listLabel}>
          {props.items.map((product) => (
            <MatchRow key={product.product_id} product={product} />
          ))}
        </ul>
      )}
      {props.truncated && props.items.length > 0 && (
        <p className="v5-manager-sub">{copy.truncated}</p>
      )}
    </Panel>
  );
}
