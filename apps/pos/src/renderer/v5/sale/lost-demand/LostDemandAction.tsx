import { useEffect, useId, useRef, useState, type JSX, type KeyboardEvent } from 'react';

import type { ProductSnapshotDisplay } from '../../../../shared/catalogue/product-snapshot';
import { checkDescription } from '../../../../shared/lost-demand/pii-screen';
import {
  LOST_DEMAND_QUANTITY_MAX,
  LOST_DEMAND_QUANTITY_MIN,
  LOST_DEMAND_REASONS,
  type LostDemandBridgeAPI,
  type LostDemandReason,
  type LostDemandRecordRequest,
  type LostDemandRecordResponse,
} from '../../../../shared/lost-demand/types';
import { focusScanOwner } from '../../../scan/scan-anchor';
import { useAvailabilityStore } from '../../../stores/availability-store';
import type { CatalogueSearchState } from '../../../stores/catalogueSearchStore';
import {
  barcodeOptionLabel,
  DESCRIPTION_REFUSAL,
  LOST_DEMAND_COPY as COPY,
  REASON_LABEL,
} from './lost-demand-copy';
import { useLostDemandScanStore } from './lost-demand-store';
import './lost-demand.css';

/** The most out-of-stock search results offered as subjects (the panel stays compact). */
const MAX_PRODUCT_CHOICES = 3;
/** How long «تم التسجيل» stays on the status line. */
const RECORDED_TOAST_MS = 4_000;

type Choice =
  | { readonly key: string; readonly kind: 'barcode'; readonly barcode: string }
  | { readonly key: string; readonly kind: 'product'; readonly product: ProductSnapshotDisplay }
  | { readonly key: 'text'; readonly kind: 'text' };

interface Props {
  /** The catalogue search on screen: its out-of-stock results are offered as subjects. */
  readonly searchState: CatalogueSearchState;
  /** Tests; production reads `window.api.lostDemand`. */
  readonly bridge?: LostDemandBridgeAPI | null;
}

function windowBridge(): LostDemandBridgeAPI | null {
  const api = (window as unknown as { api?: { lostDemand?: LostDemandBridgeAPI } }).api;
  return api?.lostDemand ?? null;
}

/** The subjects on offer when the panel opens: the unknown scan, the out-of-stock results, then text. */
function choicesOf(
  barcode: string | null,
  state: CatalogueSearchState,
  availability: Readonly<Record<string, string>>,
): Choice[] {
  const choices: Choice[] = [];
  if (barcode !== null) choices.push({ key: `barcode:${barcode}`, kind: 'barcode', barcode });
  if (state.kind === 'results') {
    for (const product of state.items) {
      if (availability[product.product_id] !== 'out') continue;
      choices.push({ key: `product:${product.product_id}`, kind: 'product', product });
      if (choices.length >= MAX_PRODUCT_CHOICES + (barcode === null ? 0 : 1)) break;
    }
  }
  choices.push({ key: 'text', kind: 'text' });
  return choices;
}

/** A typed search that found nothing pre-fills the description, unless it is only digits (a code). */
function prefillOf(state: CatalogueSearchState): string {
  if (state.kind !== 'not_found') return '';
  const query = state.query.trim();
  return /^[0-9\s]*$/u.test(query) ? '' : query;
}

function defaultReason(choice: Choice | undefined): LostDemandReason {
  return choice?.kind === 'product' ? 'out_of_stock' : 'not_carried';
}

type Built =
  | { readonly ok: true; readonly request: LostDemandRecordRequest }
  | { readonly ok: false; readonly message: string };

function buildRequest(
  choice: Choice | undefined,
  description: string,
  reason: LostDemandReason,
  quantity: number,
): Built {
  if (choice === undefined) return { ok: false, message: COPY.noSubject };
  if (choice.kind === 'barcode') {
    return {
      ok: true,
      request: { item_kind: 'barcode', barcode: choice.barcode, reason, quantity },
    };
  }
  if (choice.kind === 'product') {
    return {
      ok: true,
      request: { item_kind: 'product', product_id: choice.product.product_id, reason, quantity },
    };
  }
  const verdict = checkDescription(description);
  if (!verdict.ok) return { ok: false, message: DESCRIPTION_REFUSAL[verdict.rule] };
  return { ok: true, request: { item_kind: 'text', description: verdict.value, reason, quantity } };
}

function refusalMessage(answer: LostDemandRecordResponse | null): string | null {
  if (answer?.kind === 'recorded') return null;
  if (answer?.kind === 'refused' && answer.reason === 'pii_suspected') return COPY.piiRefused;
  if (answer?.kind === 'refused' && answer.reason === 'too_short')
    return DESCRIPTION_REFUSAL.too_short;
  return COPY.failed;
}

/**
 * RT-1836 — «طلبه عميل ولم يتوفر»: one quiet button on the Sale command bar that opens a compact inline panel
 * (never a dialog, never over the cart or a tender) to record that a customer asked for an item the store
 * could not sell. The record is queued in main at once (offline included) and sent later; the cart, the
 * scan lane and the sale are never touched, and nothing here can block or delay a sale. Keyboard: Tab
 * reaches every control, Enter records, Esc closes and hands focus back to the scan owner.
 */
export function LostDemandAction({ searchState, bridge }: Readonly<Props>): JSX.Element | null {
  const api = bridge === undefined ? windowBridge() : bridge;
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState(0);
  useEffect(() => {
    if (toast === 0) return;
    const timer = setTimeout(() => {
      setToast(0);
    }, RECORDED_TOAST_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [toast]);
  if (api === null) return null;

  function close(): void {
    setOpen(false);
    focusScanOwner();
  }

  return (
    <>
      <button
        type="button"
        className="v5-btn v5-btn--quiet v5-lost-demand-toggle"
        aria-expanded={open}
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
      >
        {COPY.action}
      </button>
      <output className="v5-lost-demand-toast" aria-live="polite">
        {toast !== 0 ? COPY.recorded : ''}
      </output>
      {open && (
        <LostDemandPanel
          api={api}
          searchState={searchState}
          onCancel={close}
          onRecorded={() => {
            setToast((n) => n + 1);
            close();
          }}
        />
      )}
    </>
  );
}

function LostDemandPanel(
  props: Readonly<{
    api: LostDemandBridgeAPI;
    searchState: CatalogueSearchState;
    onCancel: () => void;
    onRecorded: () => void;
  }>,
): JSX.Element {
  const ids = useId();
  // The subjects are fixed when the panel opens: a later search does not move the cashier's choice.
  const [choices] = useState(() =>
    choicesOf(
      useLostDemandScanStore.getState().lastUnknownBarcode,
      props.searchState,
      useAvailabilityStore.getState().states,
    ),
  );
  const [choiceKey, setChoiceKey] = useState(choices[0]?.key ?? 'text');
  const choice = choices.find((c) => c.key === choiceKey);
  const [reason, setReason] = useState<LostDemandReason>(defaultReason(choices[0]));
  const [quantity, setQuantity] = useState(LOST_DEMAND_QUANTITY_MIN);
  const [description, setDescription] = useState(() => prefillOf(props.searchState));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const firstRef = useRef<HTMLInputElement>(null);
  // A submission that completes after this panel was dismissed must not close a replacement panel.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    firstRef.current?.focus();
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function pick(next: Choice): void {
    setChoiceKey(next.key);
    setReason(defaultReason(next));
    setError(null);
  }

  async function submit(): Promise<void> {
    if (busy) return;
    const built = buildRequest(choice, description, reason, quantity);
    if (!built.ok) {
      setError(built.message);
      return;
    }
    setBusy(true);
    const answer = await props.api.record(built.request).catch(() => null);
    const recorded = refusalMessage(answer) === null;
    // Clear the remembered scan only when it is still the one recorded; a newer unknown scan stays offered.
    if (recorded && built.request.item_kind === 'barcode') {
      const scans = useLostDemandScanStore.getState();
      if (scans.lastUnknownBarcode === built.request.barcode) scans.clear();
    }
    if (!mountedRef.current) return;
    setBusy(false);
    const message = refusalMessage(answer);
    if (message !== null) {
      setError(message);
      return;
    }
    props.onRecorded();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      props.onCancel();
    } else if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      void submit();
    }
  }

  const headingId = `${ids}-heading`;
  const hintId = `${ids}-hint`;
  const errorId = `${ids}-error`;
  return (
    <section className="v5-lost-demand-panel" aria-labelledby={headingId} onKeyDown={handleKeyDown}>
      <h3 id={headingId} className="v5-lost-demand-heading">
        {COPY.heading}
      </h3>
      <fieldset className="v5-lost-demand-group">
        <legend>{COPY.subjectLegend}</legend>
        {choices.map((c, index) => (
          <label key={c.key} className="v5-lost-demand-option">
            <input
              ref={index === 0 ? firstRef : undefined}
              type="radio"
              name={`${ids}-subject`}
              checked={c.key === choiceKey}
              onChange={() => {
                pick(c);
              }}
            />
            <ChoiceLabel choice={c} />
          </label>
        ))}
        {choice?.kind === 'text' && (
          <div className="v5-lost-demand-field">
            <label htmlFor={`${ids}-description`}>{COPY.descriptionLabel}</label>
            <input
              id={`${ids}-description`}
              type="text"
              data-scan-target="note"
              autoComplete="off"
              maxLength={240}
              value={description}
              aria-describedby={error === null ? hintId : `${hintId} ${errorId}`}
              aria-invalid={error !== null}
              onChange={(event) => {
                setDescription(event.target.value);
                setError(null);
              }}
            />
            <p id={hintId} className="v5-lost-demand-hint">
              {COPY.descriptionHint}
            </p>
          </div>
        )}
      </fieldset>
      <fieldset className="v5-lost-demand-group v5-lost-demand-group--inline">
        <legend>{COPY.reasonLegend}</legend>
        {LOST_DEMAND_REASONS.map((value) => (
          <label key={value} className="v5-lost-demand-option">
            <input
              type="radio"
              name={`${ids}-reason`}
              checked={reason === value}
              onChange={() => {
                setReason(value);
              }}
            />
            {REASON_LABEL[value]}
          </label>
        ))}
      </fieldset>
      <RequestedQuantity value={quantity} onChange={setQuantity} />
      {error !== null && (
        <p id={errorId} className="v5-lost-demand-error" role="alert">
          {error}
        </p>
      )}
      <div className="v5-lost-demand-actions">
        <button type="button" className="v5-btn" disabled={busy} onClick={() => void submit()}>
          {busy ? COPY.recording : COPY.record}
        </button>
        <button type="button" className="v5-btn v5-btn--quiet" onClick={props.onCancel}>
          {COPY.cancel}
        </button>
      </div>
    </section>
  );
}

function ChoiceLabel({ choice }: Readonly<{ choice: Choice }>): JSX.Element {
  if (choice.kind === 'barcode') return <span>{barcodeOptionLabel(choice.barcode)}</span>;
  if (choice.kind === 'product')
    return (
      <span>
        {choice.product.display_name_ar}
        <span className="v5-lost-demand-muted">{COPY.productUnavailable}</span>
      </span>
    );
  return <span>{COPY.textOption}</span>;
}

function RequestedQuantity(
  props: Readonly<{ value: number; onChange: (value: number) => void }>,
): JSX.Element {
  const id = useId();
  return (
    <div className="v5-lost-demand-quantity" role="group" aria-labelledby={id}>
      <span id={id}>{COPY.quantityLabel}</span>
      <button
        type="button"
        className="v5-btn"
        aria-label={COPY.decrease}
        disabled={props.value <= LOST_DEMAND_QUANTITY_MIN}
        onClick={() => {
          props.onChange(Math.max(LOST_DEMAND_QUANTITY_MIN, props.value - 1));
        }}
      >
        −
      </button>
      <output className="v5-lost-demand-quantity-value" dir="ltr" aria-live="polite">
        {props.value}
      </output>
      <button
        type="button"
        className="v5-btn"
        aria-label={COPY.increase}
        disabled={props.value >= LOST_DEMAND_QUANTITY_MAX}
        onClick={() => {
          props.onChange(Math.min(LOST_DEMAND_QUANTITY_MAX, props.value + 1));
        }}
      >
        +
      </button>
    </div>
  );
}
