/**
 * RTV-20 B5 — PR-12 sale price revalidation classifier (spec 043 §9.3, §12.1).
 *
 * Pure and deterministic: no I/O, no clock, no floating-point money math.
 * Uses the single shared Pricing resolver (`./resolve`, `./timeline`).
 */
import type { PricingSaleFindingKind } from "../../schema/pricing/sale-revalidation-findings";
import { eventInterval, resolvePrice } from "./resolve";
import { priceBoundaries, resolveTimeline } from "./timeline";
import type { PriceResolution, ResolutionData, ResolutionStore } from "./types";

/** Spec 043 §9.3: `pricedAt` later than receive time + 120 s raises `device_clock_ahead`. */
export const DEVICE_CLOCK_AHEAD_TOLERANCE_MS = 120_000;

export type ClockState = "anchored" | "unverified" | "suspect";

export interface RevalidationLineInput {
  readonly saleLineId: string;
  readonly saleId: string;
  readonly productId: string;
  readonly sellUnit: string;
  readonly unitPrice: string;
  readonly currencyCode: string;
}

export interface RevalidationProvenanceInput {
  readonly sourceScope: string;
  readonly priceEventId: string;
  readonly priceKind: string;
  readonly pricingRevision: number;
}

export interface RevalidationCaptureInput {
  readonly pricedAt: Date;
  readonly pricedAtUpper: Date;
  readonly timeBasisEpoch: number;
  readonly stale: boolean;
  readonly clockState: ClockState;
  readonly untrustedEpisode: number | null;
}

export interface CriticalKeyChange {
  readonly revisionNo: number;
  readonly activationMs: number;
}

export interface EpisodeIncidents {
  /** Matching `ran_ahead` incident for the line's `untrustedEpisode`, if reported. */
  readonly ranAhead: { readonly trustedFloor: Date; readonly anchoredAt: Date } | null;
  /** Earliest server `anchoredAt` across any reported incident for the line's `untrustedEpisode`. */
  readonly anyAnchoredAt: Date | null;
}

export interface EvaluateSaleLineInput {
  readonly line: RevalidationLineInput;
  readonly provenance: RevalidationProvenanceInput;
  readonly capture: RevalidationCaptureInput;
  readonly saleReceivedAt: Date;
  readonly store: ResolutionStore;
  readonly resolutionData: ResolutionData;
  /** Critical revisions newer than `provenance.pricingRevision` that touched this key in this Store. */
  readonly criticalChanges: ReadonlyArray<CriticalKeyChange>;
  readonly episodeIncidents: EpisodeIncidents;
}

export interface RevalidationFindingDraft {
  readonly kind: PricingSaleFindingKind;
  readonly criticalRevision: number | null;
  readonly incidentUntrustedEpisode: number | null;
  readonly soldUnitPrice: string;
  readonly expectedUnitPrice: string | null;
  readonly expectedStatus: string | null;
}

const NUMERIC_SCALE_4 = /^(\d+)(?:\.(\d{1,4}))?$/;

/** Normalize a non-negative `numeric(19,4)` decimal string to exact 4 fractional digits without floats. */
export function normalizePriceScale4(value: string): string | null {
  const match = NUMERIC_SCALE_4.exec(value.trim());
  if (match === null) return null;
  return `${match[1]}.${(match[2] ?? "").padEnd(4, "0")}`;
}

function resolveSegmentAt(
  input: EvaluateSaleLineInput,
  pricedAtMs: number,
): { readonly result: PriceResolution; readonly fromMs: number | null } {
  const { line, provenance, store, resolutionData } = input;
  const points = priceBoundaries(line.productId, line.sellUnit, store, provenance.pricingRevision, resolutionData);
  if (points.length === 0) {
    return {
      result: resolvePrice(line.productId, line.sellUnit, store, new Date(pricedAtMs), provenance.pricingRevision, resolutionData),
      fromMs: null,
    };
  }
  const fromWindow = Math.min(points[0]!, pricedAtMs) - 1;
  const toWindow = Math.max(points[points.length - 1]!, pricedAtMs) + 1;
  const segments = resolveTimeline(
    line.productId,
    line.sellUnit,
    store,
    fromWindow,
    toWindow,
    provenance.pricingRevision,
    resolutionData,
  );
  const seg = segments.find((s) => s.fromMs <= pricedAtMs && pricedAtMs < s.toMs);
  if (seg === undefined) {
    return {
      result: resolvePrice(line.productId, line.sellUnit, store, new Date(pricedAtMs), provenance.pricingRevision, resolutionData),
      fromMs: null,
    };
  }
  return { result: seg.result, fromMs: seg.fromMs };
}

function matchesSoldLine(
  resolved: PriceResolution,
  line: RevalidationLineInput,
  provenance: RevalidationProvenanceInput,
): boolean {
  if (resolved.status !== "priced") return false;
  const soldPrice = normalizePriceScale4(line.unitPrice);
  if (soldPrice === null) return false;
  return (
    resolved.price === soldPrice &&
    resolved.currencyCode === line.currencyCode &&
    resolved.provenance.sourceScope === provenance.sourceScope &&
    resolved.provenance.priceEventId === provenance.priceEventId &&
    resolved.provenance.priceKind === provenance.priceKind
  );
}

function segmentStartMs(
  resolved: PriceResolution,
  segFromMs: number | null,
  input: EvaluateSaleLineInput,
): number | null {
  if (resolved.status === "priced" && resolved.provenance.priceEventId === input.provenance.priceEventId && segFromMs !== null) {
    return segFromMs;
  }
  const ev = input.resolutionData.events.find((e) => e.id === input.provenance.priceEventId);
  if (ev === undefined) return null;
  return eventInterval(ev, input.store.timezone)?.from ?? null;
}

function expectedOf(resolved: PriceResolution): { readonly expectedUnitPrice: string | null; readonly expectedStatus: string } {
  return resolved.status === "priced"
    ? { expectedUnitPrice: resolved.price, expectedStatus: "priced" }
    : { expectedUnitPrice: null, expectedStatus: resolved.reason };
}

function pushCriticalFindings(
  findings: RevalidationFindingDraft[],
  input: EvaluateSaleLineInput,
  base: Pick<RevalidationFindingDraft, "soldUnitPrice" | "expectedUnitPrice" | "expectedStatus">,
  isUntrusted: boolean,
): void {
  const { capture, saleReceivedAt, criticalChanges, episodeIncidents } = input;
  const pricedAtMs = capture.pricedAt.getTime();
  const lineTimeMs = isUntrusted ? Math.max(pricedAtMs, capture.pricedAtUpper.getTime()) : pricedAtMs;
  const serverBoundMs =
    episodeIncidents.anyAnchoredAt !== null
      ? Math.min(episodeIncidents.anyAnchoredAt.getTime(), saleReceivedAt.getTime())
      : saleReceivedAt.getTime();

  for (const change of criticalChanges) {
    if (change.revisionNo <= input.provenance.pricingRevision) continue;
    if (lineTimeMs >= change.activationMs) {
      findings.push({
        kind: "sold_before_correction",
        criticalRevision: change.revisionNo,
        incidentUntrustedEpisode: null,
        ...base,
      });
    } else if (isUntrusted && change.activationMs <= serverBoundMs) {
      findings.push({
        kind: "possible_sold_before_correction",
        criticalRevision: change.revisionNo,
        incidentUntrustedEpisode: episodeIncidents.anyAnchoredAt !== null ? capture.untrustedEpisode : null,
        ...base,
      });
    }
  }
}

function pushEarlyActivationFindings(
  findings: RevalidationFindingDraft[],
  input: EvaluateSaleLineInput,
  base: Pick<RevalidationFindingDraft, "soldUnitPrice" | "expectedUnitPrice" | "expectedStatus">,
  segFromMs: number | null,
  isUntrusted: boolean,
): void {
  if (segFromMs === null) return;
  const { capture, saleReceivedAt, episodeIncidents } = input;
  let directEarly = segFromMs > saleReceivedAt.getTime();
  let incidentEarlyEpisode: number | null = null;
  let possibleEarlyEpisode: number | null = null;

  if (isUntrusted && capture.untrustedEpisode !== null && episodeIncidents.ranAhead !== null) {
    const floorMs = episodeIncidents.ranAhead.trustedFloor.getTime();
    const anchoredMs = episodeIncidents.ranAhead.anchoredAt.getTime();
    if (segFromMs > anchoredMs) incidentEarlyEpisode = capture.untrustedEpisode;
    else if (segFromMs > floorMs && segFromMs <= anchoredMs) possibleEarlyEpisode = capture.untrustedEpisode;
  }

  if (incidentEarlyEpisode !== null) {
    findings.push({
      kind: "early_activation",
      criticalRevision: null,
      incidentUntrustedEpisode: incidentEarlyEpisode,
      ...base,
    });
    directEarly = false;
  }
  if (directEarly) {
    findings.push({
      kind: "early_activation",
      criticalRevision: null,
      incidentUntrustedEpisode: null,
      ...base,
    });
  }
  if (possibleEarlyEpisode !== null && incidentEarlyEpisode === null && !directEarly) {
    findings.push({
      kind: "possible_early_activation",
      criticalRevision: null,
      incidentUntrustedEpisode: possibleEarlyEpisode,
      ...base,
    });
  }
}

/**
 * Evaluate one pricing-captured sale line under spec 043 §9.3 and return all findings.
 * An empty array means no discrepancy was detected.
 */
export function evaluateSaleLinePricing(input: EvaluateSaleLineInput): RevalidationFindingDraft[] {
  const { line, provenance, capture, saleReceivedAt } = input;
  const pricedAtMs = capture.pricedAt.getTime();
  const soldUnitPrice = normalizePriceScale4(line.unitPrice) ?? line.unitPrice;
  const { result: resolved, fromMs: resolvedFromMs } = resolveSegmentAt(input, pricedAtMs);
  const { expectedUnitPrice, expectedStatus } = expectedOf(resolved);
  const base = { soldUnitPrice, expectedUnitPrice, expectedStatus };
  const isUntrusted = capture.clockState === "unverified" || capture.clockState === "suspect";

  const findings: RevalidationFindingDraft[] = [];

  if (!matchesSoldLine(resolved, line, provenance)) {
    findings.push({ kind: "price_mismatch", criticalRevision: null, incidentUntrustedEpisode: null, ...base });
  }

  pushCriticalFindings(findings, input, base, isUntrusted);

  const segFromMs = segmentStartMs(resolved, resolvedFromMs, input);
  pushEarlyActivationFindings(findings, input, base, segFromMs, isUntrusted);

  if (pricedAtMs > saleReceivedAt.getTime() + DEVICE_CLOCK_AHEAD_TOLERANCE_MS) {
    findings.push({ kind: "device_clock_ahead", criticalRevision: null, incidentUntrustedEpisode: null, ...base });
  }

  return findings;
}
