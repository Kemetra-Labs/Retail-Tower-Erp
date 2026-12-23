/**
 * RTV-20 B3 — the POS pricing stream over HTTP against real Postgres (Testcontainers, every
 * migration, the NOBYPASSRLS `app_test` pool holding only the production grants of the pricing,
 * authority and stream fragments) behind the real `PosDeviceAuthGuard`.
 *
 * Published pricing is seeded by the superuser with triggers off. Tenant A: Stores CAIRO
 * (Africa/Cairo) and NY (America/New_York); tenant B has its own Store and pricing.
 *
 *   rev 1  both Stores  book P1 100 from 2026-01-01 store_local (open), book P2 20 [2026-01-01Z, 2026-02-01Z)
 *   rev 2  both Stores  book P3 30 from 2027-06-01 store_local (future only); published 2026-06-01Z
 *   rev 3  NY only      store NY P1 90 from 2026-03-08T02:30 store_local (a DST gap)
 *
 * What this proves (spec 043 §12.1 rows Contract, Projection, Auth / isolation, Acks / state and
 * Publish lock, minus the RT-279 cases): see each test's name. Every 2xx body validates against
 * `pricing/pos-pricing.yaml` (AJV), and the hash is recomputed from the served pages by an
 * independent implementation of the contract's rule.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { createHash } from "node:crypto";

import { hashToken } from "@data-pulse-2/auth";
import { Logger, type INestApplication } from "@nestjs/common";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { Pool, type PoolClient } from "pg";
import request from "supertest";

import type { GrantFragment } from "../../src/auth/grant-fragment";
import { GRANTS as STREAM_GRANTS } from "../../src/auth/grants/pos-pricing-stream.grants";
import { GRANTS as AUTHORITY_GRANTS } from "../../src/auth/grants/pricing-authority.grants";
import { GRANTS as PRICING_GRANTS } from "../../src/auth/grants/pricing.grants";
import { PosPricingModule } from "../../src/pricing/pos-stream/pos-pricing.module";
import * as metrics from "../../src/pricing/pos-stream/pos-pricing.metrics";
import { ProjectionSummaries } from "../../src/pricing/pos-stream/projection-summaries";
import { bootDeviceModuleApp, startPgEnvOrSkip } from "../_helpers/device-module-app";
import { allContracts, contractDocument } from "../_helpers/openapi-contract";
import { APP_ROLE_NAME, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const a = (tag: string): string => `0a200000-0000-7000-8000-${tag.padStart(12, "0")}`;
const b = (tag: string): string => `0b200000-0000-7000-8000-${tag.padStart(12, "0")}`;
const TENANT_A = a("1");
const TENANT_B = b("1");
const CAIRO = a("51");
const NY = a("52");
const SUSPENDED = a("53");
const DELETED = a("54");
const NO_PRICES = a("55");
const STORE_B = b("51");
const ACTOR = a("e1");
const BOOK = a("b1");
const BOOK_B = b("b1");
const ZONE = a("d1");
const NORTH = a("d2");
const ELSEWHERE = a("d3");
const [P1, P2, P3] = [a("f1"), a("f2"), a("f3")] as const;

const device = (id: string) => ({ id, token: ["rtv20", "device", id].join("-") });
const D = {
  cairo: device(a("a1")), cairo2: device(a("a2")), ny: device(a("a3")), suspended: device(a("a4")), deleted: device(a("a5")),
  noPrices: device(a("a6")), revoked: device(a("a7")), b: device(b("a1")),
};
type Device = (typeof D)["cairo"];

const BASE = "/api/pos/v1/pricing";
const UNKNOWN = { code: "not_found" };

let env: PgTestEnv | null = null;
let admin: Pool;
let app: INestApplication;

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
function expectShape(name: string, body: unknown): void {
  const validate = ajv.getSchema(`pos-pricing#/components/schemas/${name}`)!;
  validate(body);
  expect([name, validate.errors ?? null]).toEqual([name, null]);
}

/** Production grants only: the fragments' table privileges and UPDATE columns, nothing else. */
async function restrictGrants(): Promise<void> {
  const statements: string[] = [];
  for (const fragment of [PRICING_GRANTS, AUTHORITY_GRANTS, STREAM_GRANTS] as readonly GrantFragment[]) {
    const tables = new Map<string, string[]>();
    for (const [table, privilege] of fragment.domainRequired) tables.set(table, [...(tables.get(table) ?? []), privilege]);
    for (const [table, privileges] of tables) {
      statements.push(`REVOKE ALL ON ${table} FROM ${APP_ROLE_NAME}`, `GRANT ${privileges.join(", ")} ON ${table} TO ${APP_ROLE_NAME}`);
    }
    for (const [table, column, privilege] of fragment.domainRequiredColumns ?? []) {
      statements.push(`GRANT ${privilege} (${column}) ON ${table} TO ${APP_ROLE_NAME}`);
    }
  }
  await admin.query(statements.join(";\n"));
}

/** Runs `fn` as the superuser in one transaction with triggers off (seeding published history). */
async function seed(fn: (c: PoolClient) => Promise<void>): Promise<void> {
  const c = await admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await fn(c);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

interface EventSeed {
  readonly product: string;
  readonly price: string;
  readonly from: string;
  readonly to?: string;
  readonly store?: string;
  readonly zone?: string;
  readonly local?: boolean;
}
interface RevisionSeed {
  readonly no: number;
  readonly stores: readonly string[];
  readonly at: string;
  readonly earliest?: string;
  readonly critical?: boolean;
  readonly events?: readonly EventSeed[];
  readonly tenant?: string;
}

/** Publishes one revision; `ends` names products whose current Book events it ends. */
async function publish(r: RevisionSeed, ends: readonly string[] = []): Promise<void> {
  const tenant = r.tenant ?? TENANT_A;
  const book = tenant === TENANT_A ? BOOK : BOOK_B;
  await seed(async (c) => {
    const kind = r.critical === true ? "emergency" : "publish";
    await c.query(
      `WITH cs AS (
         INSERT INTO change_sets (id, tenant_id, domain, kind, title, reason, state, revision_no, critical, created_by_user_id, correlation_id,
                                  published_by_user_id, published_at, validated_at_revision, preview_hash, target_store_set_hash, sensitive,
                                  approved_by_user_id, approved_at)
         VALUES (gen_random_uuid(), $1, 'pricing', $2, 'seed', 'seed', 'published', $3::bigint, $4, $5, $5, $5, $6, $3::bigint - 1, $7, $7, false, $5, $6)
         RETURNING id)
       INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_at, earliest_effective_at, critical,
                                      published_by_user_id, correlation_id)
       SELECT gen_random_uuid(), $1, $3::bigint, cs.id, $8, $6, $9, $4, $5, $5 FROM cs`,
      [tenant, r.critical === true ? "emergency" : "standard", r.no, r.critical ?? false, ACTOR, r.at, `sha256:${"a".repeat(64)}`, kind, r.earliest ?? null],
    );
    await c.query(
      `UPDATE price_events SET state = 'superseded', ended_in_revision = $3
        WHERE tenant_id = $1 AND product_id = ANY($2::uuid[]) AND state = 'active' AND scope = 'book'`,
      [tenant, ends, r.no],
    );
    for (const e of r.events ?? []) {
      const [from, to] = [e.from, e.to ?? null];
      await c.query(
        `INSERT INTO price_events (id, tenant_id, price_book_id, scope, store_id, product_id, price, currency_code, time_basis, effective_from,
                                   effective_to, effective_from_local, effective_to_local, state, published_in_revision, change_set_id, source,
                                   created_by_user_id, correlation_id, price_zone_id)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, 'EGP', $7, $8, $9, $10, $11, 'active', $12,
                 (SELECT change_set_id FROM pricing_revisions WHERE tenant_id = $1 AND revision_no = $12), 'change_set', $13, $13, $14)`,
        [tenant, book, e.zone !== undefined ? "zone" : e.store === undefined ? "book" : "store", e.store ?? null, e.product, e.price, e.local ? "store_local" : "absolute",
          e.local ? null : from, e.local ? null : to, e.local ? from : null, e.local ? to : null, r.no, ACTOR, e.zone ?? null],
      );
    }
    for (const store of r.stores) {
      await c.query(
        `INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id) VALUES ($1, $2, $3, $4, $4)`,
        [tenant, store, r.no, ACTOR],
      );
    }
  });
}

/** The three revisions in the header, as if just published. Clears whatever a test left. */
async function resetPricing(): Promise<void> {
  await seed(async (c) => {
    for (const table of [
      "pricing_device_revision_state", "pricing_device_clock_incidents", "pricing_offline_policy_revisions", "price_events",
      "price_zone_memberships", "pricing_revision_stores", "pricing_revisions", "change_sets",
    ]) await c.query(`DELETE FROM ${table}`);
    await c.query(`UPDATE stores SET timezone = 'Africa/Cairo' WHERE id = $1`, [CAIRO]);
  });
  await publish({
    no: 1, stores: [CAIRO, NY, SUSPENDED, DELETED], at: "2026-01-15T00:00:00Z",
    events: [
      { product: P1, price: "100", from: "2026-01-01T00:00:00", local: true },
      { product: P2, price: "20", from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z" },
    ],
  });
  await publish({
    no: 2, stores: [CAIRO, NY], at: "2026-06-01T00:00:00.123456Z", earliest: "2027-05-31T10:00:00Z",
    events: [{ product: P3, price: "30", from: "2027-06-01T00:00:00", local: true }],
  });
  await publish({
    no: 3, stores: [NY], at: "2026-06-02T00:00:00Z", earliest: "2026-03-08T07:30:00Z",
    events: [{ product: P1, price: "90", store: NY, from: "2026-03-08T02:30:00", local: true }],
  });
  await publish({ tenant: TENANT_B, no: 1, stores: [STORE_B], at: "2026-06-01T00:00:00Z", events: [{ product: b("f1"), price: "5", from: "2026-01-01T00:00:00Z" }] });
}

beforeAll(async () => {
  ajv.addSchema(contractDocument(allContracts(), "pos-pricing") as object, "pos-pricing");
  env = await startPgEnvOrSkip("RTV-20 B3 pricing stream");
  if (env === null) return;
  admin = new Pool({ connectionString: env.adminUri });
  await admin.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'rtv20-a', 'A'), ($2, 'rtv20-b', 'B')`, [TENANT_A, TENANT_B]);
  await admin.query(`INSERT INTO users (id, email) VALUES ($1, 'rtv20-actor@example.test')`, [ACTOR]);
  for (const [store, tenant, code, zone] of [
    [CAIRO, TENANT_A, "CAI", "Africa/Cairo"], [NY, TENANT_A, "NYC", "America/New_York"], [SUSPENDED, TENANT_A, "SUS", "UTC"],
    [DELETED, TENANT_A, "DEL", "UTC"], [NO_PRICES, TENANT_A, "NOP", "UTC"], [STORE_B, TENANT_B, "B", "UTC"],
  ] as const) await admin.query(`INSERT INTO stores (id, tenant_id, code, name, timezone) VALUES ($1, $2, $3, $3, $4)`, [store, tenant, code, zone]);
  for (const [d, tenant, store] of [
    [D.cairo, TENANT_A, CAIRO], [D.cairo2, TENANT_A, CAIRO], [D.ny, TENANT_A, NY], [D.suspended, TENANT_A, SUSPENDED],
    [D.deleted, TENANT_A, DELETED], [D.noPrices, TENANT_A, NO_PRICES], [D.revoked, TENANT_A, CAIRO], [D.b, TENANT_B, STORE_B],
  ] as const) await admin.query(`INSERT INTO devices (id, tenant_id, store_id, token_hash) VALUES ($1, $2, $3, $4)`, [d.id, tenant, store, hashToken(d.token)]);
  await admin.query(`UPDATE devices SET revoked_at = now() WHERE id = $1`, [D.revoked.id]);
  await seed(async (c) => {
    await c.query(`UPDATE stores SET is_active = false WHERE id = $1`, [SUSPENDED]);
    await c.query(`UPDATE stores SET deleted_at = now() WHERE id = $1`, [DELETED]);
    for (const [book, tenant, zone] of [[BOOK, TENANT_A, ZONE], [BOOK_B, TENANT_B, b("d1")]] as const) {
      await c.query(
        `INSERT INTO price_books (id, tenant_id, code, name, currency_code, tax_price_basis, created_by_user_id, correlation_id)
         VALUES ($1, $2, 'RETAIL', 'Retail', 'EGP', 'inclusive', $3, $1)`,
        [book, tenant, ACTOR],
      );
      await c.query(
        `INSERT INTO price_zones (id, tenant_id, price_book_id, code, name, is_default, created_by_user_id, correlation_id)
         VALUES ($1, $2, $3, 'DEFAULT', 'Default', true, $4, $1)`,
        [zone, tenant, book, ACTOR],
      );
    }
    for (const [zone, code] of [[NORTH, "NORTH"], [ELSEWHERE, "ELSEWHERE"]] as const) {
      await c.query(
        `INSERT INTO price_zones (id, tenant_id, price_book_id, code, name, is_default, created_by_user_id, correlation_id)
         VALUES ($1, $2, $3, $4, $4, false, $5, $1)`,
        [zone, TENANT_A, BOOK, code, ACTOR],
      );
    }
  });
  await restrictGrants();
  app = await bootDeviceModuleApp(PosPricingModule, { domain: env.app, lookup: admin });
  // One listening server: supertest otherwise opens and closes one per request, which resets concurrent ones.
  await app.listen(0, "127.0.0.1");
}, 240_000);

afterAll(async () => {
  if (app) await app.close();
  if (admin) await admin.end();
  if (env) await stopPgEnv(env);
}, 60_000);

const when = (name: string, fn: () => Promise<void>, timeout?: number): void => {
  it(name, async () => {
    if (env === null) return;
    // The summaries of an earlier test describe other data under the same pair, which production never has.
    (app.get(ProjectionSummaries) as unknown as { kept: Map<string, unknown> }).kept.clear();
    await admin.query(`UPDATE tenant_pricing_authority SET authority = 'legacy'`);
    await resetPricing();
    await fn();
  }, timeout);
};

const headers = (d: Device, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${d.token}`, "x-pos-pricing-capable": "1", ...extra });
const get = (path: string, d: Device, extra: Record<string, string> = {}) => request(app.getHttpServer()).get(`${BASE}${path}`).set(headers(d, extra));
const post = (path: string, d: Device, body: object, extra: Record<string, string> = {}) =>
  request(app.getHttpServer()).post(`${BASE}${path}`).set(headers(d, extra)).send(body);

interface Segment {
  from: string; to: string | null; amount: string; currencyCode: string; taxPriceBasis: string;
  provenance: { origin: string; sourceScope: string; priceEventId: string; priceKind: string; pricingRevision: number };
}
interface Entry { productId: string; sellUnit: string; segments: Segment[] }
interface Manifest {
  authority: string; storeRevision: number | null; timeBasisEpoch: number; serverTime: string; contentHash: string | null; entryCount: number;
  urgent: boolean; freshness: Record<string, unknown>;
}

function refused(res: request.Response, status: number, code: string): void {
  expect([res.status, (res.body as { error?: { code?: string } }).error?.code]).toEqual([status, code]);
  expectShape("Error", res.body);
  expect(res.headers["x-server-time"]).toBeUndefined();
}

async function manifest(d: Device, tag?: string): Promise<{ body: Manifest; etag: string }> {
  const res = await get("/manifest", d, tag === undefined ? {} : { "if-none-match": tag });
  expect([res.status, res.body]).toEqual([200, expect.anything()]);
  expectShape("PricingManifest", res.body);
  const body = res.body as Manifest;
  expect(res.headers["x-server-time"]).toBe(body.serverTime);
  expect(res.headers["cache-control"]).toBe("no-cache, private");
  expect(res.headers["etag"]).toMatch(/^"[\x21\x23-\x7E]{1,128}"$/);
  return { body, etag: res.headers["etag"] as string };
}

/** The contract's rule, written from its text and independent of the runtime's hasher. */
function hashOf(entries: readonly Entry[]): string {
  const lines = entries.flatMap((e) =>
    e.segments.map((s) => ({
      sort: [e.productId, e.sellUnit, s.from],
      text: `${JSON.stringify([
        e.productId, e.sellUnit, s.from, s.to, s.amount, s.currencyCode, s.taxPriceBasis, s.provenance.origin, s.provenance.sourceScope,
        s.provenance.priceEventId, s.provenance.priceKind, s.provenance.pricingRevision,
      ])}\n`,
    })),
  );
  lines.sort((x, y) => (x.sort.join("|") < y.sort.join("|") ? -1 : 1));
  return `sha256:${createHash("sha256").update(lines.map((l) => l.text).join(""), "utf8").digest("hex")}`;
}

/** Walks the snapshot as a till does, and checks the last page's hash and count against the rows it was given. */
async function walk(d: Device, revision: number, limit = 1000): Promise<{ entries: Entry[]; pages: number[]; contentHash: string; entryCount: number }> {
  const entries: Entry[] = [];
  const pages: number[] = [];
  let token: string | null = null;
  for (;;) {
    const query = `/snapshot?revision=${revision}&epoch=0&limit=${limit}${token === null ? "" : `&page_token=${encodeURIComponent(token)}`}`;
    const res = await get(query, d);
    expect([res.status, res.body]).toEqual([200, expect.anything()]);
    expectShape("PricingSnapshotPage", res.body);
    const page = res.body as { storeRevision: number; serverTime: string; entries: Entry[]; nextPageToken: string | null; contentHash: string; entryCount: number };
    expect([page.storeRevision, res.headers["x-server-time"], res.headers["cache-control"]]).toEqual([revision, page.serverTime, "no-cache, private"]);
    entries.push(...page.entries);
    pages.push(page.entries.length);
    token = page.nextPageToken;
    if (token === null) {
      expect(hashOf(entries)).toBe(page.contentHash);
      expect(page.entryCount).toBe(entries.length);
      return { entries, pages, contentHash: page.contentHash, entryCount: page.entryCount };
    }
  }
}
const spans = (entries: readonly Entry[]) =>
  entries.map((e) => [e.productId, ...e.segments.map((s) => [s.from, s.to, s.amount, s.provenance.sourceScope])]);

const state = async (d: Device): Promise<Record<string, unknown> | undefined> =>
  (await admin.query<Record<string, unknown>>(`SELECT * FROM pricing_device_revision_state WHERE device_id = $1`, [d.id])).rows[0];
const count = async (table: string): Promise<number> =>
  Number((await admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]!.n);

const ACK = { status: "received", storeRevision: 2, timeBasisEpoch: 0, clockState: "anchored" };
const APPLIED = { ...ACK, status: "applied", deviceAppliedAt: "2026-12-20T10:00:00.000Z" };
const FAILED = { ...ACK, status: "failed", failureCode: "storage" };
const INCIDENT = {
  kind: "ran_ahead", untrustedEpisode: 5, byMs: 86_400_000, trustedFloor: "2026-12-01T00:00:00.000Z", from: "2026-12-02T00:00:00.000Z",
  anchoredAt: "2026-12-01T01:00:00.000Z",
};

describe("projection", () => {
  when("a Book event starts at a different instant in each Store, a future-only product appears, a price past the floor does not", async () => {
    const cairo = await walk(D.cairo, 2);
    expect(spans(cairo.entries)).toEqual([
      [P1, ["2025-12-31T22:00:00.000Z", null, "100.0000", "book"]],
      [P3, ["2027-05-31T21:00:00.000Z", null, "30.0000", "book"]],
    ]);
    // The NY override starts inside the DST gap: 02:30 does not exist on 2026-03-08.
    const ny = await walk(D.ny, 3);
    expect(ny.entries[0]!.segments.map((s) => [s.amount, s.provenance.sourceScope])).toEqual([["90.0000", "store"]]);
    expect(ny.entries[0]!.segments[0]!.from).toMatch(/^2026-03-08T0[67]:/);
    expect(spans(ny.entries)[1]).toEqual([P3, ["2027-06-01T04:00:00.000Z", null, "30.0000", "book"]]);
    for (const [d, w] of [[D.cairo, cairo], [D.ny, ny]] as const) {
      const { body } = await manifest(d);
      expect([body.contentHash, body.entryCount]).toEqual([w.contentHash, w.entryCount]);
    }
  });

  when("a pair's rows and hash never change: not with page size, a rebuild, or a later revision for another Store", async () => {
    const before = await walk(D.cairo, 2);
    expect((await walk(D.cairo, 2, 1)).entries).toEqual(before.entries);
    // Ends P1's Book price for everyone in a revision that reaches NY only.
    await publish({ no: 4, stores: [NY], at: "2026-07-01T00:00:00Z", events: [{ product: P1, price: "1", from: "2026-07-01T00:00:00Z" }] }, [P1]);
    (app.get(ProjectionSummaries) as unknown as { kept: Map<string, unknown> }).kept.clear();
    const { body } = await manifest(D.cairo);
    expect([body.storeRevision, body.contentHash]).toEqual([2, before.contentHash]);
    expect((await walk(D.cairo, 2)).entries).toEqual(before.entries);
  });

  when("a page whose keys all dropped out is empty, and the walk still ends with the right hash", async () => {
    const { pages, entries } = await walk(D.cairo, 2, 1);
    expect(pages).toEqual([1, 0, 1]);
    expect(entries.map((e) => e.productId)).toEqual([P1, P3]);
  });

  when("a publish in the middle of a walk is 409 on the next page, and the new pair can be read", async () => {
    const first = await get("/snapshot?revision=2&epoch=0&limit=1", D.cairo);
    await publish({ no: 4, stores: [CAIRO], at: "2026-07-01T00:00:00Z", events: [{ product: P2, price: "7", from: "2026-07-01T00:00:00Z" }] });
    refused(await get(`/snapshot?revision=2&epoch=0&limit=1&page_token=${first.body.nextPageToken}`, D.cairo), 409, "pricing_revision_superseded");
    // The pair is checked before the token.
    refused(await get("/snapshot?revision=2&epoch=0&page_token=junk", D.cairo), 409, "pricing_revision_superseded");
    expect((await walk(D.cairo, 4)).entries.map((e) => e.productId)).toEqual([P1, P2, P3]);
  });

  when("an overlap the database cannot see is a gap for that product only", async () => {
    await publish({
      no: 4, stores: [CAIRO], at: "2026-07-01T00:00:00Z",
      events: [
        { product: P2, price: "7", store: CAIRO, from: "2027-01-01T00:00:00Z", to: "2027-03-01T00:00:00Z" },
        { product: P2, price: "8", store: CAIRO, from: "2027-02-01T00:00:00", to: "2027-04-01T00:00:00", local: true },
      ],
    });
    const logged = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const counted = jest.spyOn(metrics, "recordProjectionErrors");
    const { entries } = await walk(D.cairo, 4);
    // Someone must see it: one counted stretch and one line naming the product.
    expect(counted.mock.calls).toEqual([[expect.any(String), 1]]);
    expect(logged.mock.calls).toEqual([[expect.objectContaining({ tenant_id: TENANT_A, store_id: CAIRO, revision: 4, product_ids: [P2] })]]);
    logged.mockRestore();
    counted.mockRestore();
    expect(spans(entries.filter((e) => e.productId === P2))).toEqual([
      [P2, ["2027-01-01T00:00:00.000Z", "2027-01-31T22:00:00.000Z", "7.0000", "store"], ["2027-03-01T00:00:00.000Z", "2027-03-31T22:00:00.000Z", "8.0000", "store"]],
    ]);
  });

  when("Zone prices: the default Zone's until the Store joins another, then that one's; a Zone it is never in is not served", async () => {
    const [Z1, Z2, Z3] = [a("f4"), a("f5"), a("f6")];
    await publish({
      no: 4, stores: [CAIRO, NY], at: "2026-07-01T00:00:00Z",
      events: [
        { product: Z1, price: "11", zone: ZONE, from: "2026-01-01T00:00:00Z" },
        { product: Z2, price: "12", zone: NORTH, from: "2026-01-01T00:00:00Z" },
        { product: Z3, price: "13", zone: ELSEWHERE, from: "2026-01-01T00:00:00Z" },
        { product: P1, price: "95", zone: ELSEWHERE, from: "2026-01-01T00:00:00Z" },
      ],
    });
    await seed(async (c) => {
      await c.query(
        `INSERT INTO price_zone_memberships (id, tenant_id, price_book_id, price_zone_id, store_id, effective_from, published_in_revision, created_by_user_id, correlation_id)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, '2027-01-01T00:00:00Z', 4, $5, $5)`,
        [TENANT_A, BOOK, NORTH, CAIRO, ACTOR],
      );
    });
    const zoned = (entries: readonly Entry[]) => spans(entries.filter((e) => [P1, Z1, Z2, Z3].includes(e.productId)));
    expect(zoned((await walk(D.cairo, 4)).entries)).toEqual([
      [P1, ["2025-12-31T22:00:00.000Z", null, "100.0000", "book"]],
      [Z1, ["2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z", "11.0000", "zone"]],
      [Z2, ["2027-01-01T00:00:00.000Z", null, "12.0000", "zone"]],
    ]);
    // New York never joins a Zone: the default one holds for good.
    expect(zoned((await walk(D.ny, 4)).entries).slice(1)).toEqual([[Z1, ["2026-01-01T00:00:00.000Z", null, "11.0000", "zone"]]]);
  });

  when("zone change and publish in both orders, and together: the manifest and the snapshot describe the same projection", async () => {
    const zone = (name: string) => admin.query(`UPDATE stores SET timezone = $2 WHERE id = $1`, [CAIRO, name]);
    const revision = (no: number) => publish({ no, stores: [CAIRO], at: "2026-07-01T00:00:00Z" });
    const settled = async (no: number, from: string): Promise<void> => {
      const { body } = await manifest(D.cairo);
      const read = await walk(D.cairo, no);
      expect(body).toMatchObject({ storeRevision: no, timeBasisEpoch: 0, contentHash: read.contentHash });
      expect(read.entries[0]!.segments[0]!.from).toBe(from);
    };
    await zone("Asia/Dubai");
    await revision(4);
    await settled(4, "2025-12-31T20:00:00.000Z");
    await revision(5);
    await zone("America/New_York");
    await settled(5, "2026-01-01T05:00:00.000Z");
    // Together: each till in flight gets a complete answer for the pair it names.
    const [, , ...inFlight] = await Promise.all([zone("Africa/Cairo"), revision(6), manifest(D.cairo), manifest(D.cairo2)]);
    for (const { body } of inFlight) expect([5, 6]).toContain(body.storeRevision);
    await settled(6, "2025-12-31T22:00:00.000Z");
  });

  when("more cold tills than connections, and a publish during the build: every till gets a true answer", async () => {
    const asks = Array.from({ length: 40 }, (_, i) => manifest(i % 2 === 0 ? D.cairo : D.ny));
    await publish({ no: 4, stores: [CAIRO, NY], at: "2026-07-01T00:00:00Z", events: [{ product: P2, price: "7", from: "2026-07-01T00:00:00Z" }] });
    const answers = await Promise.all(asks);
    const byPair = new Map<string, Set<string | null>>();
    for (const [i, { body }] of answers.entries()) {
      const pair = `${i % 2}|${body.storeRevision}`;
      byPair.set(pair, (byPair.get(pair) ?? new Set()).add(body.contentHash));
    }
    for (const hashes of byPair.values()) expect(hashes.size).toBe(1);
    expect((await manifest(D.cairo)).body.storeRevision).toBe(4);
  });
});

describe("manifest", () => {
  when("a Store with no revision has nothing to fetch, and its tag revalidates", async () => {
    const { body, etag } = await manifest(D.noPrices);
    expect(body).toMatchObject({ authority: "legacy", storeRevision: null, timeBasisEpoch: 0, contentHash: null, entryCount: 0, urgent: false });
    expect((await get("/manifest", D.noPrices, { "if-none-match": etag })).status).toBe(304);
    await publish({ no: 4, stores: [NO_PRICES], at: "2026-07-01T00:00:00Z", earliest: "2026-07-01T00:00:00Z" });
    expect((await manifest(D.noPrices, etag)).body).toMatchObject({ storeRevision: 4, urgent: true });
  });

  when("304 for the applied pair, strong or weak, has no body, re-anchors the clock and still records the check", async () => {
    const { etag } = await manifest(D.cairo);
    for (const tag of [etag, `W/${etag}`]) {
      await admin.query(`UPDATE pricing_device_revision_state SET last_check_at = '2026-01-01T00:00:00Z' WHERE device_id = $1`, [D.cairo.id]);
      const res = await get("/manifest", D.cairo, { "if-none-match": tag });
      expect([res.status, res.text, res.headers["etag"], res.headers["cache-control"]]).toEqual([304, "", etag, "no-cache, private"]);
      const recorded = (await state(D.cairo))!["last_check_at"] as Date;
      expect(recorded.toISOString()).toBe(res.headers["x-server-time"]);
      expect(Math.abs(recorded.getTime() - Date.now())).toBeLessThan(60_000);
    }
  });

  when("a last check never moves back, and many reads at once all succeed", async () => {
    await manifest(D.cairo);
    await admin.query(`UPDATE pricing_device_revision_state SET last_check_at = '2099-01-01T00:00:00Z' WHERE device_id = $1`, [D.cairo.id]);
    await Promise.all(Array.from({ length: 25 }, () => manifest(D.cairo)));
    expect((await state(D.cairo))!["last_check_at"]).toEqual(new Date("2099-01-01T00:00:00Z"));
  });

  when("every tenant is served `legacy` until a cutover, one in progress included; an authority nobody knows is a 500", async () => {
    const set = (authority: string) => admin.query(`UPDATE tenant_pricing_authority SET authority = $2 WHERE tenant_id = $1`, [TENANT_A, authority]);
    const legacy = await manifest(D.cairo);
    expect(legacy.body.authority).toBe("legacy");
    await set("cutover_in_progress");
    expect(await manifest(D.cairo)).toMatchObject({ body: { authority: "legacy" }, etag: legacy.etag });
    await set("pricing");
    const flipped = await manifest(D.cairo, legacy.etag);
    expect(flipped.body).toMatchObject({ authority: "pricing", urgent: false, contentHash: legacy.body.contentHash });
    expect(flipped.etag).not.toBe(legacy.etag);
    await seed(async (c) => { await c.query(`DELETE FROM tenant_pricing_authority WHERE tenant_id = $1`, [TENANT_A]); });
    try {
      refused(await get("/manifest", D.cairo), 500, "internal_error");
    } finally {
      await admin.query(`INSERT INTO tenant_pricing_authority (tenant_id, authority) VALUES ($1, 'legacy')`, [TENANT_A]);
    }
  });

  when("a cutover committing while a manifest is read never pairs `pricing` with a revision from before it", async () => {
    const cutover = await admin.connect();
    try {
      await cutover.query("BEGIN");
      await cutover.query("LOCK TABLE tenant_pricing_authority IN ACCESS EXCLUSIVE MODE");
      const reading = manifest(D.cairo);
      for (let blocked = 0; blocked === 0; ) {
        const r = await admin.query(`SELECT 1 FROM pg_locks WHERE NOT granted AND relation = 'tenant_pricing_authority'::regclass`);
        blocked = r.rows.length;
      }
      await publish({ no: 4, stores: [CAIRO], at: "2026-07-01T00:00:00Z" });
      await cutover.query(`UPDATE tenant_pricing_authority SET authority = 'pricing' WHERE tenant_id = $1`, [TENANT_A]);
      await cutover.query("COMMIT");
      expect((await reading).body).toMatchObject({ authority: "pricing", storeRevision: 4 });
    } finally {
      await cutover.query("ROLLBACK");
      cutover.release();
    }
  });

  when("urgent: a critical or imminent revision after the applied one, a skipped one included; never for the applied pair", async () => {
    const far = "2027-12-01T00:00:00Z";
    const { etag: at2 } = await manifest(D.cairo);
    const next = async (r: Omit<RevisionSeed, "stores">): Promise<string> => {
      await publish({ stores: [CAIRO], ...r });
      return (await manifest(D.cairo)).etag;
    };
    const urgent = async (tag: string): Promise<boolean> => (await manifest(D.cairo, tag)).body.urgent;

    const at4 = await next({ no: 4, at: "2026-07-01T00:00:00Z", earliest: far });
    expect(await urgent(at2)).toBe(false);
    await next({ no: 5, at: "2026-07-02T00:00:00Z" }); // changes no price: no earliest instant
    expect(await urgent(at4)).toBe(false);
    const at6 = await next({ no: 6, at: "2026-07-03T00:00:00Z", earliest: far, critical: true });
    expect(await urgent(at4)).toBe(true);
    const at7 = await next({ no: 7, at: "2026-07-04T00:00:00Z", earliest: far });
    expect([await urgent(at4), await urgent(at6)]).toEqual([true, false]);
    // The default poll is 300 s: at the limit it is imminent, one second later it is not.
    const at8 = await next({ no: 8, at: "2026-07-05T00:00:00Z", earliest: "2026-07-05T00:05:00Z" });
    expect(await urgent(at7)).toBe(true);
    await next({ no: 9, at: "2026-07-06T00:00:00Z", earliest: "2026-07-06T00:05:01Z" });
    expect(await urgent(at8)).toBe(false);
    // Nothing known to be applied: no tag, one never issued, another Store's, or a revision this Store never had.
    const foreign = (await manifest(D.ny)).etag;
    const neverHad = at8.replace('"8.', '"3.');
    for (const tag of [undefined, '"unknown"', foreign, neverHad]) expect((await manifest(D.cairo, tag)).body.urgent).toBe(true);
  });

  when("another Store's tag for the same revision is not a 304", async () => {
    const cairo = await manifest(D.cairo);
    await publish({ no: 4, stores: [CAIRO, NY], at: "2026-07-01T00:00:00Z" });
    const ny = await manifest(D.ny);
    expect((await manifest(D.cairo, ny.etag)).body.storeRevision).toBe(4);
    expect(cairo.etag).not.toBe(ny.etag);
  });

  when("settings: the Store's, else the tenant's, else the defaults; a change alone is a 200 that is not urgent", async () => {
    const policy = (id: string, scope: string, store: string | null, kind: string, poll: number | null, supersedes: string | null) =>
      admin.query(
        `INSERT INTO pricing_offline_policy_revisions (id, tenant_id, scope, store_id, kind, offline_mode, max_staleness_seconds, warn_after_seconds,
           online_window_seconds, poll_interval_seconds, reason, supersedes_revision_id, created_by_user_id, correlation_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'test', $11, $12, $12)`,
        [id, TENANT_A, scope, store, kind, poll && "deny_if_stale", poll && 3600, poll && 1800, poll && poll + 60, poll, supersedes, ACTOR],
      );
    const defaults = await manifest(D.cairo);
    expect(defaults.body.freshness).toEqual({
      offlineMode: "allow_cached", maxStalenessSeconds: 86400, warnAfterSeconds: 43200, onlineWindowSeconds: 360, pollIntervalSeconds: 300,
      policySource: "system", policyRevisionId: null,
    });
    await policy(a("c1"), "tenant", null, "set", 600, null);
    const tenant = await manifest(D.cairo, defaults.etag);
    expect(tenant.body).toMatchObject({ urgent: false, freshness: { offlineMode: "deny_if_stale", pollIntervalSeconds: 600, policySource: "tenant", policyRevisionId: a("c1") } });
    await policy(a("c2"), "store", CAIRO, "set", 120, null);
    const own = await manifest(D.cairo, tenant.etag);
    expect(own.body.freshness).toMatchObject({ pollIntervalSeconds: 120, onlineWindowSeconds: 180, policySource: "store", policyRevisionId: a("c2") });
    expect((await manifest(D.ny)).body.freshness).toMatchObject({ policySource: "tenant" });
    await policy(a("c3"), "store", CAIRO, "clear", null, a("c2"));
    expect((await manifest(D.cairo)).body.freshness).toMatchObject({ policySource: "tenant", policyRevisionId: a("c1") });
  });

  when("400: a wildcard, a list, a malformed tag or a query parameter; nothing is recorded", async () => {
    for (const tag of ["*", '"a", "b"', "a", `"${"a".repeat(129)}"`]) refused(await get("/manifest", D.cairo, { "if-none-match": tag }), 400, "validation_error");
    refused(await get("/manifest?store=1", D.cairo), 400, "validation_error");
    expect(await state(D.cairo)).toBeUndefined();
  });
});

describe("auth, capability and isolation", () => {
  const calls = (revision = 2) =>
    [
      ["manifest", (d: Device, h?: Record<string, string>) => get("/manifest", d, h)],
      ["snapshot", (d: Device, h?: Record<string, string>) => get(`/snapshot?revision=${revision}&epoch=0`, d, h)],
      ["acks", (d: Device, h?: Record<string, string>) => post("/acks", d, { ...ACK, storeRevision: revision }, h)],
      ["clock-incidents", (d: Device, h?: Record<string, string>) => post("/clock-incidents", d, { incidents: [INCIDENT] }, h)],
    ] as const;

  when("a revoked or unknown token is 401 before the capability check, on every operation", async () => {
    for (const [, call] of calls()) {
      expect((await call(D.revoked, { "x-pos-pricing-capable": "0" })).status).toBe(401);
      expect((await call(device(a("ff")))).status).toBe(401);
    }
  });

  when("without `X-Pos-Pricing-Capable: 1` every operation is 409, before any validation, and nothing is recorded", async () => {
    for (const value of ["", "0", "true", "1, 1"]) {
      for (const [, call] of calls()) refused(await call(D.cairo, { "x-pos-pricing-capable": value }), 409, "pos_upgrade_required");
      refused(await get("/snapshot?revision=x", D.cairo, { "x-pos-pricing-capable": value }), 409, "pos_upgrade_required");
      refused(await post("/acks", D.cairo, { nonsense: 1 }, { "x-pos-pricing-capable": value }), 409, "pos_upgrade_required");
      refused(await get("/manifest", D.cairo, { "x-pos-pricing-capable": value, "if-none-match": "*" }), 409, "pos_upgrade_required");
    }
    expect([await count("pricing_device_revision_state"), await count("pricing_device_clock_incidents")]).toEqual([0, 0]);
  });

  when("a deleted Store is 404 on every operation; a suspended one is still served", async () => {
    for (const [, call] of calls(1)) {
      const gone = await call(D.deleted);
      refused(gone, 404, "not_found");
      expect((await call(D.suspended)).status).toBeLessThan(300);
    }
    expect(await state(D.deleted)).toBeUndefined();
  });

  when("another Store's pair, another tenant's and one nobody had are the same 404, for the snapshot and an ack", async () => {
    // 3 reached NY only; 1 and 2 are Cairo's; tenant B has only 1.
    for (const [d, revision, epoch] of [[D.cairo, 3, 0], [D.b, 2, 0], [D.cairo, 99, 0], [D.cairo, 2, 1], [D.cairo, 2, 2 ** 40]] as const) {
      const read = await get(`/snapshot?revision=${revision}&epoch=${epoch}`, d);
      const ack = await post("/acks", d, { ...ACK, storeRevision: revision, timeBasisEpoch: epoch });
      for (const res of [read, ack]) {
        refused(res, 404, "not_found");
        expect((res.body as { error: object }).error).toMatchObject({ ...UNKNOWN, message: "Not Found" });
      }
    }
    expect(await count("pricing_device_revision_state")).toBe(0);
    expect((await walk(D.b, 1)).entries.map((e) => e.productId)).toEqual([b("f1")]);
  });

  when("a page token of another pair or Store, or one never issued, is 400; so is a malformed query", async () => {
    await publish({ no: 4, stores: [CAIRO, NY], at: "2026-07-01T00:00:00Z" });
    const token = async (d: Device, revision: number) => (await get(`/snapshot?revision=${revision}&epoch=0&limit=1`, d)).body.nextPageToken as string;
    const mine = await token(D.cairo, 4);
    const foreign = await token(D.ny, 4);
    await publish({ no: 5, stores: [CAIRO], at: "2026-07-02T00:00:00Z" });
    for (const bad of [mine, foreign, "junk", Buffer.from("null").toString("base64url")]) {
      refused(await get(`/snapshot?revision=5&epoch=0&page_token=${bad}`, D.cairo), 400, "validation_error");
    }
    for (const query of ["", "?revision=5", "?revision=5&epoch=0&limit=1001", "?revision=5&epoch=0&store=x", "?revision=0&epoch=0"]) {
      refused(await get(`/snapshot${query}`, D.cairo), 400, "validation_error");
    }
  });

  when("no operation writes an audit row", async () => {
    const before = await count("audit_events");
    for (const [, call] of calls()) expect((await call(D.cairo)).status).toBeLessThan(300);
    expect(await count("audit_events")).toBe(before);
  });
});

describe("acks", () => {
  const recorded = async () => {
    const s = (await state(D.cairo))!;
    return [s["last_received_revision"], s["last_applied_revision"], s["last_failed_revision"], s["last_failure_code"], s["last_clock_state"]];
  };
  const send = async (body: object): Promise<void> => {
    const res = await post("/acks", D.cairo, body);
    expect([res.status, res.text]).toEqual([202, ""]);
    expect(res.headers["x-server-time"]).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
  };

  when("a replay changes nothing, a repeated `failed` records its latest code, and `failed` keeps `applied`", async () => {
    await send(ACK);
    await send(APPLIED);
    const first = await state(D.cairo);
    await send(ACK);
    await send({ ...APPLIED, deviceAppliedAt: "2026-12-21T10:00:00.000Z" });
    expect(await state(D.cairo)).toEqual(first);
    await send(FAILED);
    await send({ ...FAILED, failureCode: "hash_mismatch" });
    expect(await recorded()).toEqual(["2", "2", "2", "hash_mismatch", "anchored"]);
  });

  when("out-of-order acks, sent together, keep the highest pair; a late one is still 202", async () => {
    await publish({ no: 4, stores: [CAIRO], at: "2026-07-01T00:00:00Z" });
    const sent = [1, 4, 2].flatMap((storeRevision) => [ACK, APPLIED, FAILED].map((body) => send({ ...body, storeRevision })));
    await Promise.all([...sent, manifest(D.cairo), manifest(D.cairo)]);
    await send({ ...APPLIED, storeRevision: 1, clockState: "suspect" });
    expect(await recorded()).toEqual(["4", "4", "4", "storage", "anchored"]);
    expect((await state(D.cairo))!["last_check_at"]).not.toBeNull();
  });

  when("a value the database cannot hold is a final 400, never a 500 the till would resend; an odd offset is accepted", async () => {
    for (const bad of [
      { ...APPLIED, deviceAppliedAt: "0000-01-01T00:00:00Z" }, { ...ACK, storeRevision: 2 ** 53 }, { ...ACK, timeBasisEpoch: -1 },
      { ...ACK, failureCode: "storage" }, { ...ACK, tenantId: TENANT_B }, {},
    ]) refused(await post("/acks", D.cairo, bad), 400, "validation_error");
    expect(await state(D.cairo)).toBeUndefined();
    await send({ ...APPLIED, deviceAppliedAt: "2026-12-20T10:00:00+23:59" });
    await send({ ...APPLIED, storeRevision: 2, deviceAppliedAt: "0001-01-01T00:00:00+14:00" });
  });
});

describe("clock incidents", () => {
  const stored = async () =>
    (await admin.query(`SELECT device_id, store_id, kind, untrusted_episode, by_ms, from_at FROM pricing_device_clock_incidents ORDER BY kind, untrusted_episode`)).rows;

  when("the first report wins, a resend is 202 and adds only what is new, and one episode can raise both kinds", async () => {
    const res = await post("/clock-incidents", D.cairo, { incidents: [INCIDENT] });
    expect([res.status, res.text, typeof res.headers["x-server-time"]]).toEqual([202, "", "string"]);
    const again = { incidents: [{ ...INCIDENT, byMs: 1 }, { ...INCIDENT, kind: "rolled_back", from: "0001-01-01T00:00:00+14:00" }] };
    for (const r of await Promise.all([again, again, again].map((body) => post("/clock-incidents", D.cairo, body)))) expect(r.status).toBe(202);
    expect(await stored()).toMatchObject([
      { device_id: D.cairo.id, store_id: CAIRO, kind: "ran_ahead", untrusted_episode: "5", by_ms: "86400000", from_at: new Date(INCIDENT.from) },
      { kind: "rolled_back", untrusted_episode: "5" },
    ]);
    // The same episode number on another till is its own incident.
    expect((await post("/clock-incidents", D.cairo2, { incidents: [INCIDENT] })).status).toBe(202);
    expect(await stored()).toHaveLength(3);
  });

  when("one bad incident refuses the whole report", async () => {
    for (const bad of [INCIDENT, { ...INCIDENT, untrustedEpisode: 6, byMs: -1 }, { ...INCIDENT, untrustedEpisode: 6, anchoredAt: "yesterday" }]) {
      refused(await post("/clock-incidents", D.cairo, { incidents: [INCIDENT, bad] }), 400, "validation_error");
    }
    expect(await stored()).toEqual([]);
  });
});
