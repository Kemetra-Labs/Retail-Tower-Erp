/** A fake Backend-Core pricing stream (`pricing/pos-pricing.yaml`) behind a `fetch`, for the till's tests. */
import { ProjectionCheck, type PricingSegment } from '../wire.js';

export const PRODUCT_A = '0192f000-0000-7000-8000-00000000000a';
export const PRODUCT_B = '0192f000-0000-7000-8000-00000000000b';

export interface WireEntry {
  productId: string;
  sellUnit: string;
  segments: Record<string, unknown>[];
}

export function wireSegment(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    from: '2026-12-01T00:00:00.000Z',
    to: null,
    amount: '12.5000',
    currencyCode: 'EGP',
    taxPriceBasis: 'inclusive',
    provenance: {
      origin: 'pricing',
      sourceScope: 'book',
      priceEventId: '0192f000-0000-7000-8000-000000000101',
      priceKind: 'regular',
      pricingRevision: 1,
    },
    ...over,
  };
}

/** One open price for each product, resolved at `revision`. */
export function priceList(revision: number, prices: Record<string, string>): WireEntry[] {
  return Object.entries(prices).map(([productId, amount]) => ({
    productId,
    sellUnit: 'each',
    segments: [
      wireSegment({
        amount,
        provenance: { ...(wireSegment()['provenance'] as object), pricingRevision: revision },
      }),
    ],
  }));
}

/** The totals of a well-formed list, whatever the list breaks otherwise. */
export function totalsOf(entries: readonly WireEntry[]): {
  contentHash: string;
  entryCount: number;
} {
  const check = new ProjectionCheck(0);
  const flat = entries.flatMap((e) =>
    e.segments.map((s) => ({
      ...s,
      ...(s['provenance'] as object),
      productId: e.productId,
      sellUnit: e.sellUnit,
    })),
  ) as unknown as PricingSegment[];
  const key = (s: PricingSegment): string => `${s.productId} ${s.from}`;
  for (const s of flat.sort((a, b) => (key(a) < key(b) ? -1 : 1))) check.add(s);
  return check.total();
}

interface PricingRequest {
  readonly path: string;
  readonly query: URLSearchParams;
  readonly headers: Headers;
}

export class FakePricingServer {
  authority = 'pricing';
  revision: number | null = 1;
  epoch = 0;
  entries: WireEntry[] = priceList(1, { [PRODUCT_A]: '12.5000', [PRODUCT_B]: '7.0000' });
  freshness: Record<string, unknown> | undefined = undefined;
  settings = 'v1';
  pageSize = 1;
  readonly requests: PricingRequest[] = [];
  /** Change an answer: return a `Response`, or the changed body. */
  tamper: (
    path: 'manifest' | 'snapshot',
    body: Record<string, unknown>,
    request: PricingRequest,
  ) => unknown = (_path, body) => body;

  constructor(private readonly nowMs: () => number) {}

  publish(revision: number, prices: Record<string, string>): void {
    this.revision = revision;
    this.entries = priceList(revision, prices);
  }

  count(path: 'manifest' | 'snapshot'): number {
    return this.requests.filter((r) => r.path.endsWith(path)).length;
  }

  readonly fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input as string);
    const request = {
      path: url.pathname,
      query: url.searchParams,
      headers: new Headers(init?.headers),
    };
    this.requests.push(request);
    return Promise.resolve(
      url.pathname.endsWith('/manifest') ? this.manifest(request) : this.snapshot(request),
    );
  };

  private answer(
    path: 'manifest' | 'snapshot',
    body: Record<string, unknown>,
    request: PricingRequest,
    headers = {},
  ): Response {
    const changed = this.tamper(path, body, request);
    return changed instanceof Response ? changed : Response.json(changed, { headers });
  }

  private manifest(request: PricingRequest): Response {
    const serverTime = new Date(this.nowMs()).toISOString();
    const etag = `"${String(this.revision)}.${String(this.epoch)}.${this.authority}.${this.settings}"`;
    const headers = { ETag: etag, 'X-Server-Time': serverTime };
    if (request.headers.get('if-none-match') === etag) {
      const same = this.tamper('manifest', { notModified: true }, request);
      return same instanceof Response ? same : new Response(null, { status: 304, headers });
    }
    const totals =
      this.revision === null ? { contentHash: null, entryCount: 0 } : totalsOf(this.entries);
    const body = {
      authority: this.authority,
      storeRevision: this.revision,
      timeBasisEpoch: this.epoch,
      serverTime,
      ...totals,
      urgent: false,
      ...(this.freshness === undefined ? {} : { freshness: this.freshness }),
    };
    return this.answer('manifest', body, request, headers);
  }

  private snapshot(request: PricingRequest): Response {
    const start = Number(request.query.get('page_token') ?? '0');
    const end = start + this.pageSize;
    const last = end >= this.entries.length;
    const body = {
      storeRevision: Number(request.query.get('revision')),
      timeBasisEpoch: Number(request.query.get('epoch')),
      serverTime: new Date(this.nowMs()).toISOString(),
      entries: this.entries.slice(start, end),
      nextPageToken: last ? null : String(end),
      ...(last ? totalsOf(this.entries) : {}),
    };
    if (body.storeRevision !== this.revision) {
      return Response.json(
        { error: { code: 'pricing_revision_superseded', message: 'x' } },
        { status: 409 },
      );
    }
    return this.answer('snapshot', body, request);
  }
}
