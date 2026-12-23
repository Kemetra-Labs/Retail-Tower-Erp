/**
 * RTV-20 B3 — `entryCount` and `contentHash` of each projection, built once and kept.
 *
 * A build reads the Store's whole projection, so it never runs on a request's connection: many
 * tills asking for a new revision at once would otherwise each hold one while they wait and empty
 * the pool. Callers wait with no connection; one build per projection runs on its own connection,
 * at most `MAX_BUILDS` at a time, and does not depend on the request that started it.
 *
 * The key holds the Store's time zone as well as the pair: under `legacy` authority a zone change
 * moves local bounds inside a pair. Nothing else can change the value (0121: published rows are
 * only ever ended by a later revision; a Book's currency, tax basis and default Zone never change).
 */
import { setImmediate as nextTurn } from "node:timers/promises";

import { runWithTenantContext } from "@data-pulse-2/db";
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import { PG_POOL } from "../../database";
import { recordProjectionErrors } from "./pos-pricing.metrics";
import { keyProjector, ProjectionHasher, TIME_BASIS_EPOCH, type ProjectionSummary } from "./projection";
import { loadProjectionContext, readSlice, type PriceKey, type ProjectionKey } from "./projection.repository";

const MAX_BUILDS = 2;
/** Each value is about 300 bytes: enough for every Store of a large deployment. */
const MAX_KEPT = 10_000;
const BATCH_KEYS = 5_000;
/** The longest a build holds the event loop before other requests get a turn. */
const MAX_TURN_MS = 20;
/** Ids named in the log line of a projection with resolver errors. */
const LOGGED_PRODUCTS = 10;

const idOf = (k: ProjectionKey): string => [k.tenantId, k.storeId, k.revision, TIME_BASIS_EPOCH, k.timezone].join("|");

@Injectable()
export class ProjectionSummaries {
  private readonly logger = new Logger(ProjectionSummaries.name);
  /** Insertion order is age: the oldest use is evicted first. */
  private readonly kept = new Map<string, ProjectionSummary>();
  private readonly building = new Map<string, Promise<ProjectionSummary>>();
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** The summary when it is already built. */
  peek(key: ProjectionKey): ProjectionSummary | undefined {
    const id = idOf(key);
    const summary = this.kept.get(id);
    if (summary !== undefined) {
      this.kept.delete(id);
      this.kept.set(id, summary);
    }
    return summary;
  }

  /** The summary, built when needed. Call it with no database connection held. */
  get(key: ProjectionKey): Promise<ProjectionSummary> {
    const ready = this.peek(key);
    if (ready !== undefined) return Promise.resolve(ready);
    const id = idOf(key);
    const running = this.building.get(id);
    if (running !== undefined) return running;
    const build = this.limited(() => this.build(key))
      .then((summary) => {
        this.keep(id, summary);
        return summary;
      })
      .finally(() => this.building.delete(id));
    this.building.set(id, build);
    return build;
  }

  private keep(id: string, summary: ProjectionSummary): void {
    this.kept.set(id, summary);
    const oldest = this.kept.keys().next().value;
    if (this.kept.size > MAX_KEPT && oldest !== undefined) this.kept.delete(oldest);
  }

  private async limited<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= MAX_BUILDS) await new Promise<void>((go) => this.waiting.push(go));
    else this.running += 1;
    try {
      return await work();
    } finally {
      // Hand the slot straight to the next build, or free it.
      const next = this.waiting.shift();
      if (next !== undefined) next();
      else this.running -= 1;
    }
  }

  private build(key: ProjectionKey): Promise<ProjectionSummary> {
    return runWithTenantContext(this.pool, { tenantId: key.tenantId, isPlatformAdmin: false }, (client) => this.walk(client, key));
  }

  private async walk(client: PoolClient, key: ProjectionKey): Promise<ProjectionSummary> {
    const hasher = new ProjectionHasher();
    const ctx = await loadProjectionContext(client, key);
    if (ctx === null) return hasher.finish();
    const project = keyProjector(ctx);
    const errors = new Map<string, number>();
    const products: string[] = [];
    let after: PriceKey | null = null;
    let turnStarted = performance.now();
    do {
      const slice = await readSlice(client, ctx, project, after, BATCH_KEYS);
      for (const projected of slice.keys) {
        if (projected.entry !== null) hasher.add(projected.entry);
        for (const reason of projected.errors) errors.set(reason, (errors.get(reason) ?? 0) + 1);
        if (projected.errors.length > 0 && products.length < LOGGED_PRODUCTS) products.push(projected.productId);
        if (performance.now() - turnStarted > MAX_TURN_MS) {
          await nextTurn();
          turnStarted = performance.now();
        }
      }
      after = slice.next;
    } while (after !== null);
    if (errors.size > 0) this.reportErrors(key, errors, products);
    return hasher.finish();
  }

  /** A stretch the resolver answers with `error` is served as a gap; it is a data defect someone must see. */
  private reportErrors(key: ProjectionKey, errors: ReadonlyMap<string, number>, products: readonly string[]): void {
    for (const [reason, count] of errors) recordProjectionErrors(reason, count);
    this.logger.error({
      msg: "pricing projection has stretches with no usable price",
      tenant_id: key.tenantId,
      store_id: key.storeId,
      revision: key.revision,
      errors: Object.fromEntries(errors),
      product_ids: products,
    });
  }
}
