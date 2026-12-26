# Spec 043 — Offline scheduled-price activation on POS (Pricing Gate 4 design)

| | |
|---|---|
| **Jira** | RT-487 (RT-282 PR-G4, Pricing Planning Gate 4). Builds on RT-483 / spec 041 and RT-484 / spec 042 |
| **Work Mode** | Planning. This folder is the deliverable. No code, OpenAPI or migration |
| **Repositories** | Primary `Kemetra/Backend-Core`. `Kemetra/POS` was **read only** (coordinator authorization under the owner's standing delegation, recorded on RT-487) |
| **Baselines** | Backend-Core `origin/main` @ `c6635b89` (2026-10-18). POS `origin/main` @ `70972209` (read-only clone) |
| **Decisions honoured** | Confluence RETAIL 23855106: 510, 528–529, 602–611 (cart lock, boundary only), 618–630, 631–640 (readiness, boundary only), 637–638. RT-284 ratified P-E / P-F (offline modes) |
| **Decision record** | [decision-record.md](decision-record.md) — G4-1 to G4-14 |
| **Status** | PLANNED. Decisions were selected under the owner's standing delegation, then given **preliminary** owner approval with changes on 2026-11-19 (RT-487 c17645, c17655, c17659). This design was aligned to those changes by RT-1492; see the owner disposition table in [decision-record.md](decision-record.md). **G4a is not met yet**: the G4-5 restart fail-safe (§4.1–4.2) needs owner ratification. Runtime closure (**G4b**) is PR-V2. Implementation is RT-1486 (post-pilot); it is not authorized by this document |
| **Alignment baseline** | RT-1492 edits checked against `Kemetra-Labs/Retail-Tower-Erp` `origin/main` @ `61f2b9c9a` (2026-11-19). The §2 facts keep their original baselines unless they are marked 2026-11-19 |

## 1. Objective

Define, on paper, how a POS terminal applies Retail Pricing **offline**, trustworthily and coherently:

1. **Trusted time** on a device whose clock cannot be trusted (622).
2. **Coherent revision apply**: whole store revisions, atomic, never mixed (628).
3. **Pre-delivery** of future prices, activated offline at the right instant per Store (621, 510, 637).
4. **Staleness**: configurable maximum, visible stale state, POS behaviour when stale (624–626).
5. **Critical corrections**: a short TTL or online-only behaviour, and an emergency fix overriding scheduled prices (627, 638).
6. **Failed apply** leaves the previous revision active and identifiable (629).
7. **Sale snapshot**: what the sale freezes, consistent with PR-07 (630).
8. The **additive contract changes** for the later `[GATED]` items, the **test plan** and the **implementation slices** per repo.

## 2. What exists today

### 2.1 Backend-Core (`c6635b89`)

| # | Fact | Evidence |
|---|---|---|
| B1 | Catalogue read-down is `GET /api/pos/v1/catalog/snapshot` (paged, one consistent cursor) and `…/deltas` (since-cursor, `snapshot_required` 409). Device-bearer auth; tenant and store come from the device row. No pricing revision, no future-dated rows, no server time. | `packages/contracts/openapi/catalog/read-down.yaml:1-140` |
| B2 | The snapshot cursor is the head of `catalog_change_log.sequence`. Sellable = active AND priced AND currency AND representable: a product without a current price is **absent** from the stream. | `apps/api/src/catalog/read-down/read-down.service.ts:21-22,139-161`; contract description |
| B3 | Precedent for a server time on a POS response: `server_time` on cashier admission; POS computes expiry from its own receipt time and clamps the server's `offline_grace_seconds` to a local 72 h ceiling. | `packages/contracts/openapi/pos-cashier-admissions.openapi.yaml:57-62,527-551` |
| B4 | Spec 041 gives the bitemporal resolver `resolve(item, sellUnit, store, instant, asOfRevision)`, `time_basis` (`store_local` / `absolute`) converted per Store, the Store applied revision (sparse, monotonic, `max(revision_no)` of `pricing_revision_stores`), the new-Store bootstrap row, and `earliest_effective_at` (UTC+14 lower bound, **only** the G4 pre-delivery horizon). | spec 041 §4.1–4.3; data-model §2.5–2.6 |
| B5 | Spec 042: publish happens **now** with a future effective time (Q-B4); publish is atomic under a per-tenant lock that Store lifecycle **and time-zone** writes also take; the emergency path may skip **lead time** (and past-date with a reason), but it **never** skips prior approval by an independent second authorized person, validation, preview, the bound `previewHash` or audit (owner-ratified Q-B3, 2026-10-18). It also defers critical-correction TTL to RT-487. *Corrected 2026-11-19 (RT-1492): this row previously said the emergency path skips the second approver. Spec 042 is authoritative.* | spec 042 §3, §7, §8, Q-B3, Q-B4 |
| B6 | RT-284 (ratified 2026-10-15, P-F): offline modes `allow_cached` / `deny_if_stale` / `online_only`; staleness = `trusted_now − bundle_received_at` using the POS trusted-clock floor; a clock rollback counts as stale; POS clamps server values to local ceilings; delivery is a device **policy bundle** (not the catalogue read-down). The bundle runtime (PE-BC4 / PE-POS1) is not built. | RT-284 comments (planning record + owner ratification) |

### 2.2 POS (`70972209`, read only)

| # | Fact | Evidence |
|---|---|---|
| P1 | POS calls **only** the catalogue snapshot (deltas deferred by spec 010). It walks all pages, requires the same cursor on every page, and fails the whole fetch on any bad page. | `src/main/catalogue/read-down/read-down-client.ts:56-64,206-280`; `specs/010-…/spec.md:38` |
| P2 | Cadence: one tick at start, then **hourly**, plus a manual refresh. No backoff and no online detection. | `src/main/index.ts:1625-1636`; `read-down-driver.ts:414-436` |
| P3 | Apply = stage, then **one better-sqlite3 transaction** that deletes live rows, copies staging, clears staging and records success. A throw rolls back and keeps the previous catalogue. | `src/main/catalogue/read-down/read-down-writer.ts:245-298` |
| P4 | `catalogue_sync_state` holds `last_success_at`, `source_snapshot_id`, `last_attempt_at`, `last_outcome`. There is **no staleness threshold or policy**; the UI shows the last success time only. | `migrations/0033_create_catalogue_sync_state.sql`; `src/main/catalogue/catalogue-bridge.ts:210-228` |
| P5 | `products.price_minor` (integer minor units), **no currency column**, no effective dates. The price is frozen on the cart line at scan; park/resume shows an explicit repricing diff that the cashier accepts. | `migrations/0029_create_products.sql`; `src/main/catalogue/resolve-item-ref.ts:62-80`; `src/main/cart/park/resume-diff.ts:85-121` |
| P6 | Response validation is a hand-written check of **required fields only**; extra fields are tolerated (no zod/ajv). The contract pin (`contracts/backend-core/PIN`) is checked by blob SHA, so any contract bump the POS adopts needs a re-pin. | `read-down-client.ts:97-113,176-201`; `contracts/backend-core/PIN` |
| P7 | Trusted-clock machinery exists for offline cashier grants: a sealed wall-clock **high-water mark** that only rises, written every 60 s; offline admission refused as `clock_suspect` when `now < hwm − 5 min`. `performance.now()` anchors other deadlines. | `src/main/operator/offline-grant-store.ts:30-68,643-686`; `offline-grant-wiring.ts:66`; `cashier-admission.ts:86-95` |
| P8 | The POS store zone is a **build constant** (`Africa/Cairo`), deliberately not read from settings or the OS. | `src/shared/time/business-day.ts:1-13` |
| P9 | Sale capture lines carry no pricing provenance, cursor or revision. | `src/main/sales-sync/create-sale-sync-client.ts:236-268` |
| P10 | *(2026-11-19, monorepo `apps/pos`)* The Offer Pack has a **server-anchored trusted clock**. Trusted "now" = server time of the last successful read (`issuedAt` on a 200, `X-Server-Time` on a 304) plus elapsed time on a **monotonic** clock. The wall clock is used only to refuse (it may run at most 10 min ahead of the monotonic clock). Server time may regress at most 5 min. The anchor lives **in memory only**, so a restart loses it; the Pack and its ETag survive, but never as a time anchor. Backend-Core serves a strong ETag with `If-None-Match` → 304 plus `X-Server-Time`. | `apps/pos/src/main/offers/offer-pack-service.ts:6-43,127-170`; `services/backend-core/apps/api/src/offers/offers-pos.controller.ts` |

Everything in this design is therefore greenfield on both sides, except three things it reuses: the apply pattern (P3), the clock high-water mark (P7), and the Offer Pack trusted clock and ETag pattern (P10).

## 3. Design overview

```
 Backend-Core                                             POS (offline-capable)
 ───────────                                              ─────────────────────
 publish (042) ─► revision R fans out to Stores (041 §2.6)
                         │
 GET  /pricing/manifest  │  {storeRevision, timeBasisEpoch, serverTime,      ──►  trusted clock re-anchors
      (ETag, cheap)      │   contentHash, freshness policy, urgent, …}            (serverTime + monotonic)
 GET  /pricing/snapshot  │  all entries at exactly (R, epoch), paged          ──►  stage → verify count+hash
      ?revision=R        │  each entry = timeline segments with ABSOLUTE           → ONE transaction promote
                         │  per-Store instants + provenance                        (previous kept on failure)
 POST /pricing/acks      ◄──────────────────────────── received / applied / failed (R, epoch)
                                                          scan: segment where from ≤ t_lo < to
 PR-12 Pricing Health ◄── acks + earliest_effective_at       staleness: t_hi − lastCheck vs maxStaleness
 sale sync (PR-07)    ◄── line provenance + sale pricingContext (revision, stale, clockState)
```

Four ideas carry the design:

1. **The server does all time-zone work.** Every segment the POS receives has absolute UTC bounds for *that* Store (G4-1). POS compares instants; it never converts zones (P8 makes that the only safe choice).
2. **A store revision is applied whole or not at all.** The pricing projection is a separate stream from the catalogue, identified by `(storeRevision, timeBasisEpoch)`, verified by a content hash, and promoted in one SQLite transaction (G4-2, G4-3).
3. **Activation is evaluation, not a job.** Future segments are already on the device. At each scan the POS picks the segment that contains a *trusted lower bound* of now. Nothing has to "run" at midnight, so nothing can fail to run (G4-5).
4. **Time is bounded in both directions.** Activation uses a lower bound of trusted time (late-biased, never early). Staleness uses an upper bound (early-biased, never hidden). A clock that cannot be trusted makes pricing *stale*, never silently *fresh* (G4-6, G4-7).

## 4. Trusted time on the terminal (622)

### 4.1 Clock model

POS keeps **one shared trusted clock** service in the main process, used by both pricing and offers (G4-5, owner disposition 2026-11-19). It generalises the Offer Pack server anchor (P10): server time plus monotonic elapsed time, with the wall clock used only to detect problems. To that anchor it adds the P7 sealed high-water-mark machinery, split into **two sealed marks** so that untrusted time can never become trusted. Offers and pricing do not keep two parallel clocks.

| Input | Source | Trust |
|---|---|---|
| `anchor = (serverTime, mono_at_receipt, wall_at_receipt)` | `serverTime` on every pricing manifest response (and any other BC response that carries one, e.g. cashier admission `server_time`). Accepted only when the request's round trip is ≤ 5 s; the anchor error is then ≤ RTT. | trusted while the process lives |
| `mono` | `performance.now()` / `process.hrtime` | monotonic within one process; **reset by restart**; may or may not advance across OS suspend, so it is never assumed to |
| `wall` | `Date.now()` | untrusted |
| `hwm_trusted` | sealed mark raised **only from `t_anch`** (anchored time), every 60 s, at every apply, at every **scan** and at every sale while `anchored` | trusted floor; only rises; never fed by the wall clock. Raising it at every scan means no scan ever used a `t_lo` above the sealed floor, so the post-restart freeze at `hwm_trusted` cannot un-activate a segment that a scan already used *(RT-1492)* |
| `wall_seen` | sealed mark raised from `wall` every 60 s and at every sale, in any state | **rollback detector only**; never used as a time value for activation |

Derived values:

- **Anchored estimate** (same process, anchor present): `t_anch = serverTime + (mono_now − mono_at_receipt)`.
- **Drift** = `(wall_now − t_anch) − (wall_at_receipt − serverTime)`, the change of the wall-minus-server offset since the anchor.
- **Lower bound `t_lo`** (used for **activation**):
  - `anchored`: `max(hwm_trusted, t_anch)`;
  - `unverified` (no anchor since process start or OS resume): **`hwm_trusted`**. Activation is frozen at the last trusted instant until the next anchor. **Needs owner ratification** (G4-5 owner disposition): this fail-safe replaces the earlier authored rule `max(hwm_trusted, min(wall_now, hwm_trusted + maxStaleness))`, which let untrusted workstation time advance activation after a restart. That rule is **removed** as approved behaviour;
  - `suspect`: frozen at the `t_lo` it had when it became suspect (§4.2).

While `unverified`, no **new** scheduled price activates and nothing un-activates. Selling continues from the applied projection at `t_lo = hwm_trusted`, under the tenant's `offlineMode` (§7.3). An already-open cart is untouched (603). Staleness still uses `t_hi` (below), so it is never hidden. The next successful anchor resumes activation at true time.
- **Upper bound `t_hi`** (used for **staleness**): `max(t_lo, wall_now)`. A forward-set wall clock can only make pricing look *older*, never fresher.

`t_lo` never decreases in any state. With the `unverified` freeze it is always `hwm_trusted` until the next anchor, and the anchor moves it forward to true time. (The earlier "re-anchor moves `t_lo` back" correction no longer exists.) Because `hwm_trusted` is only ever fed by anchored time, a forward-set clock cannot poison the floor that later trusted time is compared against.

**As built, the one exception:** a *server* time that was once far ahead does raise `hwm_trusted`, and every right answer after it is then refused as replayed, also after a restart. A manager signed in on the till can repair that from the diagnostics page (`apps/pos/src/main/trusted-clock/clock-repair.ts`): the till asks the server again, and only an answer to a price check that arrives after the click, is refused as well and moved on as the till's monotonic clock did becomes the new `hwm_trusted`. The dialog shows both times, and the repair is refused when they are no longer the ones it would act on. A price list download that a repair interrupts is read again, so no check time from the wrong clock is kept, and offers drop their own last reading. A server that is steadily *behind* gives two such answers too, so the repair is refused when the wall clock is nearer to `hwm_trusted` than to the server's time; the wall clock is only a veto here, never a source. Remaining risk: a wrong server and a wall clock wrong in the same direction together; the next right server time heals it. The repair is the only way `t_lo` goes down; it never happens by itself. The new marks, the forgotten `last_check` and the audit record (`terminal.trusted_clock.repaired`) are one transaction, and episode numbers are never reused. Lines and sales priced while the time was wrong keep their price.

### 4.2 Clock states

| State | Entered when | Activation | Staleness |
|---|---|---|---|
| `anchored` | an anchor was taken in this process and `|drift| ≤ 120 s` | by `t_lo` | by `t_hi` |
| `unverified` | after a restart or an OS resume (see "OS suspend" below), before the next anchor, with `wall ≥ hwm_trusted − 5 min` and `wall ≥ wall_seen − 5 min` | **frozen at `hwm_trusted`**: no new activation until a fresh anchor (§4.1; Needs owner ratification). *Proposed, owner to ratify:* a non-blocking "clock not verified, scheduled price changes paused" indicator | by `t_hi`; lines record `clockState = unverified` |
| `suspect` | `wall < hwm_trusted − 5 min` or `wall < wall_seen − 5 min` (rollback, the P7 rule), **or** `|drift| > 120 s` in this process with no resume event (the wall clock moved against the monotonic clock) | **frozen**: no further activation | **treated as stale** whatever the age (RT-284 P-F: "a clock rollback counts as stale") |

Leaving `suspect` or `unverified` needs a fresh anchor (a successful manifest check). **On that transition only** (never on the routine re-anchors of every poll while `anchored`), POS compares the wall-clock time it observed while untrusted with the server's. Each transition **out of `anchored`** (restart, OS resume, or entry into `suspect`) starts a new **untrusted episode** with a POS-local, monotonic `untrustedEpisode` number (sealed with the clock marks). Moving between `unverified` and `suspect` without an anchor **stays in the same episode**, so one episode covers the whole untrusted stretch until the next anchor. A restart or OS resume while already `unverified` or `suspect` also stays in the current episode: `untrustedEpisode`, `trustedFloor`, `untrusted_from` and `wall_untrusted_max` are all sealed with the clock marks and restored after a restart, so `byMs` covers every line of the episode. Every line priced during the episode records that number (§9.1). At episode start POS seals `trustedFloor` = the `t_lo` frozen at that moment: `hwm_trusted` after a restart or resume, or the last anchored `t_lo` on entry into `suspect`. Because `hwm_trusted` is raised at every scan, these are the same trusted instant, never fed by the wall clock. During the episode it keeps two values. `wall_untrusted_max` is the highest **wall-clock** reading seen during the episode, sealed every 60 s and at every sale. `untrusted_from` is the first wall-clock reading of the episode (device domain, possibly already forged). Detection uses the **wall clock** rather than `t_lo`, because `t_lo` is frozen at `hwm_trusted` while `unverified` (G4-5 fail-safe) and so cannot show that the clock ran ahead:

- if `wall_untrusted_max > t_anch + 120 s`, the device's wall clock **ran ahead** while untrusted. POS records a **clock incident** `{ kind: ran_ahead, untrustedEpisode, byMs: wall_untrusted_max − t_anch, trustedFloor, from: untrusted_from, anchoredAt: t_anch }`. Under the freeze, this is evidence of tampering or of a misconfigured clock, not of early activation;
- a rollback seen while offline (`suspect` from `wall_seen`) is likewise recorded as `{ kind: rolled_back, untrustedEpisode, byMs, trustedFloor, from: untrusted_from, anchoredAt: t_anch }`. One episode can raise both kinds (set forward, then back): both carry the same episode number, so every line of the episode matches.

Incidents are matched to lines by **`untrustedEpisode`**, not by time ranges: `from` and the lines' `pricedAt` are device-domain values while `anchoredAt` is server time, so an interval test across the two would miss exactly the lines priced with a clock that ran ahead.

A wall clock that is merely fast but steady while `anchored` raises no incident: `anchored` activation never uses the wall clock. Incidents go to BC on their **own** endpoint immediately after the transition (§9.2), not on a pricing ack, and stay queued until accepted or finally refused (400 or 404, per `pos-pricing.yaml`).

**OS suspend.** Whether the monotonic clock advances across sleep depends on the platform, so the design does not rely on it. On Electron's `powerMonitor` `resume` event, POS **drops the anchor** and moves to `unverified`, exactly as after a restart. A store PC that sleeps overnight and wakes **offline** therefore does **not** activate the morning's scheduled prices from its wall clock. It keeps selling the prices in effect at the last trusted instant, and it shows the paused indicator until it reconnects. On reconnect it re-anchors, and every segment whose `from` has passed activates at the next scan. It does not enter `suspect` merely for sleeping. A drift seen *without* a resume event is still `suspect`.

**Tension with `allow_cached` past 24 h (stated, owner to ratify with G4-5).** An `unverified` device under the default `allow_cached` can keep selling for a long time at the prices in effect at `hwm_trusted`. This includes a price whose scheduled withdrawal or replacement has already passed in real time. The device is visibly stale once `t_hi − lastCheckAt_lo` passes 24 h, and every line records `clockState = unverified`. On sync, BC revalidation at the line's `pricedAt` (= `hwm_trusted`) finds no `price_mismatch`, because the price was correct at that instant. The exposure appears in three places instead: the `unverified` and `stale` stamps on each line; per sale, `sold_before_correction` for critical revisions, judged against the line's upper bound `pricedAtUpper` (§9.3); and per device, `critical_not_applied`. A tenant that cannot accept this exposure chooses `deny_if_stale` with a short `maxStaleness`.

The 120 s drift budget matches the existing future-dating tolerance on the void approval path (RT-530) and is a constant on POS, not server policy. The 5 min rollback tolerance is the existing P7 constant.

### 4.3 What the clock does not protect against (stated residual risk)

- **Forward tampering while unverified.** After a restart with no network, the POS cannot tell a correct wall clock from one set forward. Under the G4-5 fail-safe (§4.1), a forward-set clock **no longer activates future segments early**: `unverified` activation is frozen at `hwm_trusted`, which only anchored time feeds. A forward-set clock can only make pricing look staler, because staleness uses `t_hi`. The detection machinery below is kept as defence in depth, and for the case where the owner later accepts a bounded wall-time path:
  - staleness uses `t_hi`, so under `deny_if_stale` a forward-set clock makes the device stop selling at cached prices sooner, never later;
  - every line records `clockState = unverified` and its `pricedAt` (§9.1);
  - **detection is through clock incidents, not the sale's own times.** If the device re-anchors while its clock is still ahead, the `ran_ahead` incident (with its size `byMs` and its bounds `trustedFloor` / `anchoredAt`) is sent to BC right after the re-anchor (§9.2), and BC re-checks that device's lines of the same `untrustedEpisode` (§9.3). If someone sets the clock back before reconnecting, `wall_seen` turns that into a `rolled_back` incident, which is reported the same way;
  - **undetectable case, stated plainly:** a device that stays offline, with its clock ahead, until real time overtakes the forged time leaves no discrepancy at re-anchor, and its sales look like ordinary `unverified` sales. Under the fail-safe, those sales use prices that were in effect at `hwm_trusted`, so the forged clock cannot buy an early price. The residual risk is selling an **old** price (see the §4.2 tension note). A tenant that cannot accept that uses `deny_if_stale` with a short `maxStaleness`;
  - `hwm_trusted` and `wall_seen` prevent the reverse attack (rolling back to keep an old price).
- **Same-Windows-user edits of the sealed marks** are the accepted P7 residual risk (OD11); unchanged here.
- **No signed manifest in v1** (RT-284 Q7 precedent): integrity is TLS, sealed local state, a monotonic `(revision, epoch)` that rejects downgrades, the content hash, and server revalidation on sync.

## 5. Coherent revision apply (628, 629)

### 5.1 What a "store revision" is on the wire

The unit POS applies is the **store pricing projection at `(storeRevision, timeBasisEpoch)`**:

- `storeRevision` = the Store's applied revision of spec 041 data-model §2.6 (`max(revision_no)` over its fan-out rows, including the bootstrap row).
- `timeBasisEpoch` = a per-Store integer that Backend-Core increments when the Store's time zone changes (G4-3). A zone change creates no pricing revision (spec 042 Q-B8), but it moves every `store_local` instant the device already holds, so the device must re-apply.
- Order is lexicographic on `(storeRevision, timeBasisEpoch)`. Both only rise. A manifest or snapshot with a lower pair than the one applied is a **downgrade** and is refused (logged, not applied).

The projection is a pure function of `(store, storeRevision, timeBasisEpoch)`: for every `(product, sellUnit)` that has any segment ending after the pair's **`projectionFloor`**, the **ordered, non-overlapping timeline segments** that the resolver (spec 041 §4) returns at `asOfRevision = storeRevision`, with absolute bounds for that Store. `projectionFloor = max(published_at of storeRevision, started_at of timeBasisEpoch)` is fixed for the pair, so trimming never depends on when the projection is generated: the manifest, every snapshot page and the `contentHash` describe exactly the same rows for the whole life of the pair. Segments that ended after the floor but before now stay in the projection; they are harmless, because POS selects by `t_lo`.

### 5.2 Why a separate stream from the catalogue (G4-2)

The catalogue read-down's coherence unit is the global `catalog_change_log.sequence` (B2). A pricing revision is a different unit: one publish can touch every product of hundreds of Stores, and its coherence boundary is the revision, not a change-log position. Folding pricing into catalogue rows would force either a change-log row per product per Store per revision, or a composite cursor that both streams must respect page by page. A sibling stream keyed by store revision is simpler and leaves spec 010 untouched.

Consequences:

- **Sellability post-cutover** (G4-12). Today a product without a current price is absent from the catalogue stream (B2). That would drop a product that has only a *future* price, so it could never be pre-delivered. When a tenant's pricing authority is `pricing` (RT-485 / PR-16b cutover), the catalogue stream must include active products **regardless of current price**, and the POS decides sellability as *catalogue active AND a segment of the applied pricing projection contains `t_lo`*. Before cutover, nothing changes: POS keeps the catalogue row price (legacy), as today.
- **Single price source at the till.** The manifest says `authority: legacy | pricing` for the tenant. Under `pricing`, the POS ignores the catalogue row price for selling (it may show it in diagnostics). Under `legacy`, the POS does not consume the pricing snapshot. There is never a mix within one device at one time.
- **Switching authority is staged on the device.** The two streams are fetched independently, so flipping both server-side values in one transaction is not enough. The catalogue snapshot response gains an additive `pricingAuthority` field. When the manifest's `authority` differs from the device's current one, POS **keeps selling under the current authority**, immediately refreshes the catalogue (and, for `pricing`, applies the projection), and switches only when the promoted catalogue snapshot carries the new `pricingAuthority` (and, for `pricing`, a projection is applied). A rollback to `legacy` therefore never sells from catalogue rows produced under `pricing`, and a cutover never sells from a pre-cutover catalogue that hides future-only products.

### 5.3 Fetch and apply on POS

1. **Check.** `GET /pricing/manifest` with `If-None-Match` carrying the ETag of the manifest whose pair it **applied** (not of the last manifest seen). A `200` with the same pair (for example a freshness-policy change) also counts as a check. A `304` therefore always means "the applied pair is current": it re-anchors the clock and refreshes freshness (§7.1). After a failed apply of a newer pair, the next check returns `200` with the newer pair, so a till stuck on an older revision is never counted as fresh.
2. **Fetch.** If the manifest pair is higher than the applied pair, page `GET /pricing/snapshot?revision=R&epoch=E` to the end. Every page must echo the same `(R, E)` (the P1 rule, reused). Any bad page fails the fetch.
3. **Stage** into `pricing_segments_staging` (one transaction).
4. **Verify** before promote: `entryCount` and `contentHash` from the final page and the manifest match the staged rows (canonical hash: rows sorted by `productId, sellUnit, from`, fields in a fixed order, decimals as the wire strings). Every segment has `currencyCode` equal to the Book currency, a representable amount, `from < to` when `to` is set, and no overlap within a key.
5. **Promote** in **one** better-sqlite3 transaction: delete live segments for the tenant, copy staging, clear staging, write `pricing_sync_state` (applied pair, hash, `applied_at_t_lo`, clear the failure fields). This is the P3 pattern.
6. **Ack** `applied (R, E)` (§9.2). An ack that cannot be sent is queued; it never blocks selling.

A cart that is open during a promote is untouched: its lines are frozen (602–603, P5). The next scan reads the new projection. Promote runs between scans, never inside a scan's read.

**Deltas.** v1 POS uses the snapshot only, like P1. The contract reserves `GET /pricing/deltas?fromRevision&fromEpoch` (a whole-revision diff pinned to a target pair, with `snapshot_required` on a gap or an epoch change); a POS that adopts it later must still verify the full-projection hash after merging in staging, so the apply stays whole-revision.

### 5.4 Failed apply (629)

| Failure | POS outcome |
|---|---|
| transport / 5xx / timeout | nothing staged or promoted; previous pair stays applied; retry with backoff (30 s, 60 s, 2 min, 5 min cap) |
| page mismatch, malformed row, validation failure, hash or count mismatch | staging cleared; previous pair stays applied; `pricing_sync_state.last_failed_pair`, `last_failure_code` (closed set: `transport`, `page_inconsistent`, `malformed`, `invalid_segment`, `hash_mismatch`, `downgrade`, `storage`), `last_failed_at`; ack `failed` with the code |
| promote transaction throws | rolled back by SQLite; same as above with `storage` |
| three consecutive failures for the same pair | the next attempt re-fetches from page 1 with a fresh manifest (no partial reuse) |

"Identifiable" means: the applied pair is shown in catalogue/pricing diagnostics and on the stale banner; it is stamped on every sale (§9.1); and BC holds it per device from the acks (PR-05 table, §10.3). A device is never in an "unknown revision" state: before the first successful apply it is `never_applied`, which under `pricing` authority means nothing is sellable (480, 506: missing price means not sellable).

## 6. Pre-delivery and offline activation (510, 621, 637)

### 6.1 What is delivered

The snapshot carries the **whole future timeline** for each key, not a window (G4-4). Publishing is always "now" with a future effective time (spec 042 Q-B4), so a scheduled change reaches every Store's projection as soon as its revision is published, and POS receives it at its next successful check.

Size guard: the snapshot is paged like the catalogue, and the number of future segments per key is bounded by authoring (one active event per key and scope per instant, spec 041 §5). Should a tenant author an unusually long schedule, BC logs a size metric; a delivery window is a later optimisation, not v1.

### 6.2 Segment shape and instants

Each entry is `(productId, sellUnit)` with an ordered list of segments `{ from, to | null, amount, currencyCode, taxPriceBasis, provenance }`. The `offlinePolicy?` and `criticalRevision` fields are deferred with G4-9 (§10.1):

- `from` / `to` are **absolute instants for this Store**. For a `store_local` event, BC converts the local bound with the Store's zone and the spec 041 DST rules (gap → first valid instant after; overlap → earlier occurrence). For `absolute` events, they are passed through.
- A gap with no price is **not** a segment; POS treats "no segment contains `t_lo`" as not sellable.
- `provenance` is the `origin: "pricing"` union variant of spec 041 §4.4, with `pricingRevision` = the **store revision the projection was resolved at** (`asOfRevision`), so `resolve(item, store, instant, pricingRevision)` reproduces the POS's belief (G4-11).

### 6.3 Activation rule

At scan (and at any price display):

```
segment = the one segment of (product, sellUnit) with from ≤ t_lo < (to ?? +∞)
```

- No job, timer or write is involved. Activation happens at the first scan whose `t_lo` crosses `from`.
- `t_lo` never decreases (it is floored by `hwm_trusted`, and frozen at it while `unverified` or `suspect`), so a segment in effect cannot revert through clock changes.
- The boundary is inclusive at `from`, exclusive at `to`, the same as the resolver.
- A line scanned before the boundary keeps its frozen price (603). Lines scanned after it use the new price. A park/resume after the boundary uses the existing resume diff (P5), which now compares against the segment at `t_lo`.
- Held-cart Price Lock TTL and business-day revalidation (605–607) are cart decisions, not G4. They read the same `t_lo`.

### 6.4 The pre-delivery deadline (`earliest_effective_at`)

A revision's `earliest_effective_at` (data-model §2.5) is the conservative earliest instant it can change any price. It is used for exactly two things (G4-4):

1. **Health.** For each Store in the revision's fan-out, BC computes the exact first activation instant for that Store at read time (spec 042 §3 display rule). A device that has not acked `applied` for the revision (or a later pair) by that instant raises **`missed_pre_delivery`** (634). Pricing Health shows a **`pre_delivery_at_risk`** warning from `earliest_effective_at − pricing.preDeliveryWarnLead` (tenant setting, default 2 h).
2. **Urgency.** A revision whose `earliest_effective_at ≤ publish time + manifest poll interval` is flagged `urgent` on the manifest, so an online POS fetches it before its next scan rather than at its next idle moment.

It is never used to compute a POS activation instant.

### 6.5 Store time-zone change after pre-delivery

**Gated target (G4-3 owner disposition, 2026-11-19).** This section describes the approved post-pilot target. It is not shipped behaviour. It depends on RT-279 owning a reviewed, bounded contract for store time-zone history and zone updates, which is **Needs verification**: `main` has no versioned store time-zone history today, and spec 041 Q-3's v1 "current zone" limitation applies until this target ships.

The zone change takes the pricing publish lock (spec 042 §8), increments `timeBasisEpoch` for that Store, and BC flags the manifest `urgent`. Devices re-apply the projection with re-converted instants. A device that misses it while offline keeps the old instants; this is the same exposure as missing a revision, it is visible in Health (`missed_pre_delivery` if an instant moved earlier), and spec 038 already blocks a zone change during an open shift.

## 7. Staleness (624–626)

### 7.1 Definition

```
age = t_hi − lastCheckAt_lo
stale ⇔ age > maxStaleness  OR  clockState = suspect  OR  never_applied
```

- `lastCheckAt_lo` is the `t_lo` at the last **successful check**: a manifest `200` that led to a successful apply, or a `304` / an unchanged pair, while the applied pair equals the manifest pair. A fetch that fails does **not** refresh it; the device is then running a known-older revision. A check that finds a newer pair it cannot apply does not refresh it either.
- Using `t_lo` for the check and `t_hi` for now makes `age` an upper bound.

### 7.2 Policy

Freshness is policy (624) and configurable (626). The values, per tenant with an optional Store override:

| Key | Meaning | v1 default |
|---|---|---|
| `offlineMode` | `allow_cached` \| `deny_if_stale` \| `online_only` (RT-284 P-F semantics) | `allow_cached` (G4-7) |
| `maxStalenessSeconds` | the stale threshold | 86 400 (24 h) |
| `warnAfterSeconds` | visible "pricing ageing" indicator before stale | 43 200 (12 h) |
| `onlineWindowSeconds` | how recent a successful check must be to count as "online" for `online_only` | 360 (poll + 60) |
| `pollIntervalSeconds` | manifest check cadence while online | 300 (min 60) |

POS **clamps**: `maxStalenessSeconds ≤ 72 h` (the existing P7 ceiling), `pollIntervalSeconds ∈ [60, 3600]`, and `onlineWindowSeconds ≥ pollIntervalSeconds + 60`, so a connected till that polls on schedule is always inside the window. A value outside the clamp is clamped, never rejected. The 72 h clamp is an upper bound on the **configured** stale threshold only. It is not the 24 h default, and it is not a time at which `allow_cached` stops selling (owner clarification, RT-487 c17659). In addition, whenever `online_only` applies (the tenant mode) and a scan finds the window lapsed, POS first runs an **on-demand manifest check** (5 s timeout) and refuses the item only if that check fails.

**Two different freshness clocks.** Pricing age counts from the last successful manifest check of the applied pair (§7.1). RT-284 policy-bundle age counts from bundle receipt. Neither substitutes for the other. Pricing `allow_cached` never relaxes RT-284 capability policy: sensitive capabilities stay `deny_if_stale`, critical capabilities stay `online_only` (RT-284 Q6), and a never-fetched sensitive or critical bundle fails closed (RT-284 Q10).

**Delivery (G4-8).** Until the RT-284 device policy bundle exists (PE-BC4 / PE-POS1), these values travel on the **pricing manifest** as `freshness { …, policySource, policyRevisionId }`, the spec 040 interim pattern. RT-284 P-F rejected carrying *policy* on the **catalogue** read-down; the pricing manifest is a pricing surface and carries only pricing freshness. When the bundle ships, the bundle becomes the source, `policySource` says so, and the manifest field is removed in a later contract version. Never-fetched POS (no manifest yet): defaults above, clamped.

### 7.3 POS behaviour

| Mode | Fresh | Ageing (`age > warnAfter`) | Stale |
|---|---|---|---|
| `allow_cached` | normal | non-blocking "prices last checked N h ago" indicator on the sale screen (default from 12 h) | from the stale threshold (default 24 h): a persistent, non-dismissible **stale banner** on the sale screen and the receipt preview. Selling **continues**, with no time limit, at the last correctly applied, valid projection. Every affected line and the sale aggregate record `stale = true`. A product with no valid segment at `t_lo`, or inactive in the catalogue, is still refused |
| `deny_if_stale` | normal | indicator | items cannot be added at a cached price: scan shows "pricing out of date — reconnect"; lines already in the cart stay (they were priced while fresh) and the sale can complete; a manager override is **not** offered in v1 |
| `online_only` | allowed while `t_hi − lastCheckAt_lo ≤ onlineWindow` **and** the clock is `anchored`; otherwise one on-demand check (5 s) at scan. While `unverified` or `suspect` (no anchor in this process), a line can be added only after a fresh successful check, because the frozen `t_lo` would otherwise never let the window lapse *(RT-1492)* | — | items cannot be added if the on-demand check fails; same message |

Stale is **never hidden** (625): the banner cannot be dismissed while the condition holds, the diagnostics screen shows the applied pair, `lastCheckAt`, `clockState`, the mode and the last failure, and BC's Pricing Health shows the device as stale from its acks (§10.3).

While online, a stale device is just one that cannot reach BC; the driver checks immediately on reconnect, on app start, on a manual refresh, and every `pollIntervalSeconds`.

## 8. Critical corrections (627, 638)

### 8.1 Model

**Scope (G4-9 owner disposition, 2026-11-19).** In scope now: the `critical` flag, manifest `urgent`, Health `critical_not_applied` and the finding `sold_before_correction`, together with the existing rule that a missing price means not sellable. **Deferred:** per-line `offlinePolicy` overrides and the open-cart old/new acceptance UI. They are kept below, marked *Deferred*, as design input for a later item. They are not part of the current contract or acceptance criteria.

- A Change Set of `kind = emergency` (spec 042 §7) may be marked **`critical = true`**. It needs the `pricing.emergency` capability **and** the prior approval of an independent second authorized person before publication (spec 042 §7, Q-B3). Emergency skips lead time only; it never skips approval, validation, preview, the bound `previewHash` or audit. `critical` is recorded on the revision (`pricing_revisions.critical`, new column, G4-9). It is governed and audited like any publish, and it never changes or erases the facts of a completed sale (611).
- A critical revision **supersedes scheduled events like any revision** (spec 041 §3.1): a bad future price is ended or replaced, and the next projection simply no longer contains it. Pre-delivered segments are never patched on the device; the whole projection is replaced (§5).
- *Deferred:* each line of a critical set may carry an **`offlinePolicy`** override for the key: `{ mode: deny_if_stale | online_only, maxStalenessSeconds?, until }` with `until` required (default `activation + 72 h`, max 30 days). The override would travel on the affected segments and apply only to them. It is how a tenant would say "for this item, do not sell from an old cache for a while" (shorter TTL or online-only, 627). Until it ships, a tenant gets those levers only through its tenant-wide `offlineMode` / `maxStaleness`.

### 8.2 Behaviour

| Device situation | What happens |
|---|---|
| online, idle | manifest shows `urgent: true` and the new pair; POS fetches and applies before the next scan |
| online, cart open | applied between scans. **Before tender** (and at each scan), POS re-evaluates every open-cart line. **(a) In scope now:** if **no** segment is in effect any more for the line's key at `t_lo` (the key is absent from the applied projection, or its timeline has a gap there), the line is **flagged unsellable** whatever caused it, because a missing price means not sellable (480, 506). The sale cannot be tendered until the cashier removes the line explicitly. This covers a critical **withdrawal** even when the device skipped the revision that withdrew it. **(b) *Deferred* (old/new acceptance):** otherwise, if the segment in effect differs from the one the line was priced from **and** the new segment carries `criticalRevision` (§10.1), the line would be flagged for old / new acceptance before tender (608); declining would remove the line. **Interim until (b) ships:** such a line keeps its frozen price (603) and the sale completes. That interim is listed for owner confirmation (decision record, open item 2). A completed sale is never repriced (611) |
| offline, already applied the critical revision | the device sells the corrected projection under the tenant's `offlineMode` / `maxStaleness`. *Deferred:* a per-line `offlinePolicy` would apply to those keys until `until` |
| offline, has **not** received it | nothing can reach it. It sells at its cached projection, visibly stale once past `maxStaleness`. On reconnect: the critical revision applies first; BC raises a **`critical_not_applied`** Health finding from the publish onward for every device without an `applied` ack, and the sale revalidation (§9.3) lists the sales captured on older pairs after the correction's activation instant as **`sold_before_correction`** findings for follow-up. Sales are never rewritten (611) |

The last row's exposure is bounded only when the tenant chooses `deny_if_stale` (with a short `maxStaleness`) or `online_only`. Under the default `allow_cached`, `maxStaleness` only marks the device stale; it does not stop selling (G4-7). That trade-off is the owner's, and it is explicit in the setting. Manifest `urgent` reaches **online** devices only. A device that never received the critical revision cannot be corrected while it is offline; the correction is applied, and the exposure reported, only after it reconnects.

## 9. Sale snapshot and server revalidation (630)

### 9.1 What a sale line freezes (consistent with PR-07)

On the line (PR-07's `pricingProvenance` union, unchanged in shape):

- `origin: "pricing"`: `sourceScope`, `priceEventId`, `priceKind`, `pricingRevision` (= the store revision the POS applied, §6.2);
- `origin: "legacy"`: `sourceScope` (`legacy_tenant | legacy_store`), `catalogCursor`.

POS stores the segment's provenance **verbatim** and sends it unchanged; it never recomputes it.

Next to the union, each line also freezes a **`pricingCapture`** object. It is a sibling optional field, not part of the union, so PR-06 and PR-07 still share one union shape:

```jsonc
"pricingCapture": {
  "pricedAt": "2026-11-01T07:02:11Z",  // the t_lo used to select the segment (§6.3)
  "timeBasisEpoch": 3,                 // the epoch of the projection the segment came from
  "stale": false,                      // §7.1, evaluated when this line was priced
  "clockState": "anchored",            // anchored | unverified | suspect, when this line was priced
  "untrustedEpisode": null,            // the §4.2 episode number when clockState ≠ anchored, else null
  "pricedAtUpper": "2026-11-01T07:02:11Z"  // t_hi at capture (§4.1); equals pricedAt when anchored
}
```

`pricedAtUpper` is the line's **upper** time bound. It is added because an `unverified` line's `pricedAt` is frozen at `hwm_trusted`, which can sit well before the moment the sale actually happened. Revalidation uses `pricedAt` to reproduce the price and `pricedAtUpper` to avoid hiding exposure (§9.3). It is untrusted device time. A wall clock that runs ahead makes it over-report. A wall clock that runs behind or was rolled back makes it too low, which is why §9.3 also uses a server-certain bound for untrusted lines.

Freezing these **per line** matters because they can change inside one open cart: a line can be added after the staleness threshold is crossed, after the clock turns `suspect`, or after a mid-cart apply of a new revision or epoch. `pricedAt` and `timeBasisEpoch` let revalidation (§9.3) evaluate exactly what the device evaluated.

On the **sale** (one object per sale, additive to PR-07, G4-11), an **aggregate** of its lines plus the device's freshness settings:

```jsonc
"pricingContext": {
  "appliedRevision": 418,          // highest pricingRevision among the lines; null under legacy authority
  "stale": true,                   // true if ANY line was priced stale
  "clockState": "unverified",      // the worst line state: suspect > unverified > anchored
  "offlineMode": "allow_cached",
  "lastPricingCheckAt": "2026-11-01T06:58:10Z"   // t_lo of the last successful check when the sale was finalized
}
```

A sale that started fresh and later added a stale line therefore reports `stale = true`, and the stale line is identifiable. A line added after a mid-cart apply carries the newer `pricingRevision` in its own provenance and the newer epoch in its `pricingCapture`, so the mix is explicit, not hidden.

### 9.2 Acks

`POST /api/pos/v1/pricing/acks` (device bearer, idempotent on `(device, pair, status)`): `{ status: received | applied | failed, storeRevision, timeBasisEpoch, failureCode?, deviceAppliedAt (t_lo), clockState }`. BC persists the latest per status per device (PR-05 table). An ack is evidence for Health; BC never trusts it for authority.

`POST /api/pos/v1/pricing/clock-incidents` (device bearer, idempotent on `(device, kind, untrustedEpisode)`): `{ incidents: [{ kind: ran_ahead | rolled_back, untrustedEpisode, byMs, trustedFloor, from, anchoredAt }] }`. Sent right after the re-anchor that detects them, independent of acks (an incident usually appears on a plain check with no new pair), and retried from the local queue until accepted or finally refused (400 or 404, per `pos-pricing.yaml`). BC stores them in `pricing_device_clock_incidents` and runs the §9.3 matching.

### 9.3 Revalidation on sale sync

When a sale arrives, BC (asynchronously, never on the capture path) recomputes, for each line, `resolve(item, sellUnit, store, pricedAt, pricingRevision)` **using the Store time zone that was in force at the line's `timeBasisEpoch`** (from the epoch history, §10.3), not the Store's current zone. *Gated (G4-3, RT-279):* until the epoch history ships, every Store stays at epoch 0, and revalidation uses the Store's current zone. That is the spec 041 Q-3 v1 limitation, so a zone change between capture and sync can then produce a false `price_mismatch`. It compares the result with the line's unit price and provenance:

- equal → nothing;
- different → `price_mismatch` finding (tampered projection or POS defect). Because the epoch's zone is used, a time-zone change between capture and sync does not cause a false mismatch;
- the line's **key** `(product, sellUnit)` was changed for that Store by a critical revision newer than the line's `pricingRevision`, and the line's time is at or after **that key's** activation instant in that revision for that Store → `sold_before_correction`. The line's time is `pricedAt` for an `anchored` line, and **`max(pricedAt, pricedAtUpper)`** for an `unverified` or `suspect` line. Otherwise the frozen `pricedAt` would hide exactly the offline-restart case: a till that restarts offline and keeps selling after a critical withdrawal or correction. Keys the critical revision did not touch are never flagged, and each key uses its own activation instant;
- for an `unverified` or `suspect` line **not** flagged by the rule above, BC also takes a **server-certain** upper bound: the matching incident's `anchoredAt` when the episode raised one, otherwise BC's receive time of the sale. If the key's activation instant is at or before that bound → **`possible_sold_before_correction`** (a suspicion for review, because the true time lies somewhere in `[pricedAt, bound]`). This covers a slow or rolled-back wall clock, where `pricedAtUpper` collapses to the frozen `pricedAt`. Together the two rules hide nothing; the second over-reports when sync is late. *(RT-1492; this basis is part of the G4-5 fail-safe the owner ratifies.)*
- **early activation**, judged from evidence tied to trusted time, not from the sale's own clock:
  - the line is `unverified` or `suspect` and its `untrustedEpisode` matches a reported **`ran_ahead`** incident of that device (a `rolled_back` incident never implies early activation; it raises the device-level Health finding `clock_rolled_back` instead, since a rollback cannot activate a price early and the `hwm_trusted` floor stops it from deactivating one). BC does **not** subtract a single offset, because the lead measured at re-anchor shrinks with every minute of reconnect delay. It uses the only bounds that are certain: the line's true time lies in **`[incident.trustedFloor, incident.anchoredAt]`**. If the segment the line used starts **after `anchoredAt`** → `early_activation` (certain: it was not in effect even at re-anchor). If it starts inside `(trustedFloor, anchoredAt]` → `possible_early_activation` (a suspicion for review: true time is unknown inside the interval). `byMs` is kept for diagnostics only. A `ran_ahead` incident that arrives *after* the sale is matched retroactively when it arrives;
  - the selected segment's `from` is later than BC's receive time of the sale → `early_activation` (the price was not in effect even when BC received it);
  - `pricedAt` later than the receive time + 120 s → `device_clock_ahead`.

A forward-clock sale that leaves none of this evidence is the undetectable case stated in §4.3. Revalidation does not claim to catch it. Under the G4-5 fail-safe, an `unverified` line is priced at `hwm_trusted` and cannot activate a price early. For a compliant POS, the early-activation checks can no longer fire: both `unverified` and `suspect` lines are priced at trusted time. They are kept as defence in depth, and they now catch only a tampered POS or projection, or a wall-time path the owner might later accept.

Findings feed Pricing Health (PR-12). Capture never fails because of them, and sale facts are never changed (611, 612–617).

## 10. Proposed contract and schema additions (not made here)

All are **additive** and belong to later `[GATED]` items. OD-6 evidence: POS validates read-down responses leniently at runtime (P6) but pins contract blobs, so each bump the POS adopts needs a POS re-pin in the same rollout.

### 10.1 PR-06 `[GATED OpenAPI]` — new `pos-pricing` document (device bearer)

| Operation | Shape (draft) |
|---|---|
| `GET /api/pos/v1/pricing/manifest` | `ETag` over `(storeRevision, timeBasisEpoch, authority, freshness.policyRevisionId)`; `If-None-Match` → 304 with `serverTime` header echo. Body: `authority` (`legacy`\|`pricing`), `storeRevision` (int64 \| null), `timeBasisEpoch` (int), `serverTime` (date-time), `contentHash` (string), `entryCount` (int), `urgent` (bool; true when the pair is newer than the one the device applied, known from its `If-None-Match`, and a critical revision or an imminent activation lies in between; §6.4), `freshness` {`offlineMode`, `maxStalenessSeconds`, `warnAfterSeconds`, `onlineWindowSeconds`, `pollIntervalSeconds`, `policySource`, `policyRevisionId`} |
| `GET /api/pos/v1/pricing/snapshot?revision&epoch&page_token&limit` | pages of `PricingEntry { productId, sellUnit, segments: PricingSegment[] }`; every page echoes `storeRevision`, `timeBasisEpoch`, `serverTime`; the final page carries `contentHash`, `entryCount`. A pair that is no longer current → 409 `pricing_revision_superseded` (the device re-reads the manifest) |
| `PricingSegment` | `{ from, to \| null, amount (decimal string), currencyCode, taxPriceBasis, provenance (PR-07 union) }`. *Deferred with G4-9's old/new acceptance and per-line policy, not in the current contract:* `criticalRevision (int64 \| null)` and `offlinePolicy? {mode, maxStalenessSeconds?, until}` |
| `GET /api/pos/v1/pricing/deltas?fromRevision&fromEpoch` | reserved (§5.3); `snapshot_required` 409 on gap or epoch change |
| `POST /api/pos/v1/pricing/acks` | §9.2; 202; idempotent on `(device, pair, status)` |
| `POST /api/pos/v1/pricing/clock-incidents` | §9.2; 202; idempotent on `(device, kind, untrustedEpisode)` |
| `serverTime` | also in the `X-Server-Time` header of every 2xx and 304 pricing response (RTV-20 B1) |

Error vocabulary: the read-down `Error` envelope plus `pricing_revision_superseded`. Scope comes from the device row only; a foreign revision or epoch is refused non-disclosingly (§II, §XII).

Also in PR-06 (Console-facing, moved there by RT-282): the **distribution-status** and **Pricing Health** read models with these per-device states: `never_applied`, `pending` (a newer pair exists), `received`, `applied`, `failed` (+code), `stale` (from last check age on BC's side), `clock_suspect`, `clock_rolled_back`, `missed_pre_delivery`, `critical_not_applied`; plus sale findings `price_mismatch`, `sold_before_correction`, `possible_sold_before_correction`, `early_activation`, `possible_early_activation`, `device_clock_ahead`.

### 10.2 Other contract additions

| Item | Addition |
|---|---|
| PR-07 `[GATED]` sales | line-level `pricingCapture` (including `pricedAtUpper`) and sale-level aggregate `pricingContext` (§9.1), optional and additive, frozen on capture. The line union is unchanged |
| PR-11 / PR-16b catalogue read-down | under `pricing` authority the snapshot includes active products **without** a current price (§5.2), in `unpriced_items` / `unpriced_row` (RTV-20 B1). Rows keep `price` as a compatibility field. Legacy rows gain the `origin: "legacy"` provenance (already planned in PR-11) |
| PR-04 change-set contract (spec 042) | `critical` on emergency sets. *Deferred:* per-line `offlinePolicy` |
| Tenant settings (interim, retired into RT-284) | `pricing.offline` (the §7.2 values) and `pricing.preDeliveryWarnLead` |

### 10.3 PR-05 `[GATED migration]` — revision-state shape (the G4a-gated second migration)

- `pricing_device_revision_state` (RLS by tenant): `tenant_id`, `store_id`, `device_id` (FK `devices`), `last_received_revision`, `last_received_epoch`, `last_received_at`, `last_applied_revision`, `last_applied_epoch`, `device_applied_at`, `last_applied_ack_at`, `last_failed_revision`, `last_failed_epoch`, `last_failure_code`, `last_failed_at`, `last_clock_state`, `last_check_at` (server time of the latest manifest read by this device). PK `(tenant_id, device_id)`.
- Store-level state is **derived** from it (worst device), not stored.
- `store_pricing_time_basis_epochs` (`tenant_id`, `store_id`, `epoch`, `timezone`, `started_at`; PK `(tenant_id, store_id, epoch)`; insert-only): the current epoch is the highest row. A row is inserted under the pricing publish lock on a zone change, and at Store creation (epoch 0). It is the zone history that revalidation needs (§9.3), so it also answers spec 041 Q-3 for pricing revalidation, though not for general historical inquiry. **Gated on RT-279** (G4-3): it is not built until RT-279 owns a reviewed contract for store time-zone history and zone updates.
- `pricing_device_clock_incidents` (RLS by tenant): `tenant_id`, `device_id`, `kind`, `untrusted_episode`, `by_ms`, `trusted_floor`, `from_at` (device domain), `anchored_at` (server time), `reported_at`; unique on `(device_id, kind, untrusted_episode)` so a resent incident is idempotent.
- `pricing_revisions.critical boolean NOT NULL DEFAULT false`, copied from `change_sets.critical` by a trigger. The Change Set holds the flag from its draft on, and it changes only in a draft, so an approver and the published revision see the same flag *(RTV-20 B2)*. *Deferred (G4-9):* a per-line `offline_policy` jsonb on change-set lines and on the published events it produces.
- `pricing_offline_policy_revisions` (RLS by tenant), the interim `pricing.offline` setting (§7.2) *(RTV-20 B2)*: one immutable row per change at tenant or Store level, a linear chain per level; a Store level can be cleared. A row holds all five §7.2 values, inside the clamp, so the stored value is the value in effect. No row means the §7.2 defaults. The Console contract is `pricing/pricing-offline-settings.yaml`: a Store may only be stricter than its tenant. `pricing.preDeliveryWarnLead` is not stored: it only tunes a Pricing Health finding, so B5 decides whether it needs storage.
- Migration: `0163_pos_pricing_stream_state`. `pricing_device_clock_incidents` also has `store_id`, so its foreign key pins the device to its own tenant and Store.

### 10.4 POS `[GATED local migration]`

`pricing_segments`, `pricing_segments_staging` (both keyed `(tenant_id, product_id, sell_unit, from)`, amount as **decimal string** plus `currency_code`, unlike `products.price_minor`), `pricing_sync_state` (authority, applied pair, hash, `last_check_at_lo`, failure fields), the two sealed clock marks `hwm_trusted` and `wall_seen` (generalising `cashier_offline_clock_hwm`), `wall_untrusted_max` / `untrusted_from` and the sealed `untrustedEpisode` counter, and local queues for acks and clock incidents. *Deferred with G4-9 (b):* a per-segment `critical_revision`.

*As built (RTV-20 B4, POS migration 0080):* staging and live rows share `pricing_segments`, told apart by a `generation` number, and `pricing_sync_state.active_generation` names the live one. The §5.3 step 5 promote therefore moves one number instead of copying the rows: copying a list of 220,000 segments stopped the till for over a second. It is still one transaction, and a reader still sees exactly one pair.

*As built (RTV-20 B4, POS migration 0081), the staged switch of §5.2:* the till's own authority is that of the catalogue it holds (`catalogue_sync_state.pricing_authority`), written in the transaction that promotes the snapshot, so rows and authority always switch together. A `pricing` snapshot is not promoted over this Store's legacy catalogue until the till holds the price list of the current manifest; until then it goes on selling the legacy catalogue. Products without a price are kept in `products_unpriced`, apart from `products`, so nothing that reads a price can meet them. When a manifest names another authority than the till's, the till asks for an ordinary catalogue sync: the cursor's flip component makes Backend-Core answer that delta with a 409, and the till then takes the full snapshot.

*As built (RTV-20 B4, POS migration 0084), selling:* under `pricing` every price on the till (scan, search, resume) is read from the list at that moment, and `products.price_minor` is never read. While the list or a trusted time is missing, or the build has the stream switched off, nothing is for sale (`pricing_out_of_date`). A segment in another currency than the till's (EGP), or one whose basis is `exclusive`, is no price: such a Book must not be cut over. While the clock is `anchored`, the age of the list is counted in trusted time, as §9.1 does for `pricedAtUpper`, so a wall clock set forward does not stop an online till. What a line was priced from is kept in `cart_line_pricing`, beside `cart_lines`. A scanned unit joins a line only if the line has the same price event and amount; otherwise it starts a line of its own. More units on a line (`+`) need that line's own price to be in effect still, and pass the Store's offline setting like a scan. A line whose units were priced at different moments keeps the least trusted record. A sale cannot be tendered while one of its products has no price in effect; an old list alone does not stop tender.

*As built (RTV-20 B4), showing:* one frame banner, most serious first: `blocked` (no unit can be added now: no usable list or time, `deny_if_stale` past the limit, or `online_only` outside its window), `stale`, `paused` (the clock is not `anchored`, so scheduled changes do not start, however fresh the list), `ageing`. It cannot be dismissed. The receipt preview repeats `blocked` and `stale`. The catalogue diagnostics show the applied pair, the last check, the mode, the clock state and the last failure. The list is checked at once on app start, when the connection comes back, and on a manual refresh. A payment or a park is refused while a unit the cashier asked for still waits for its `online_only` check.

## 11. Interactions

- **RT-485 (migration and cutover, planned in parallel).** The `authority` flag on the manifest is the POS side of RT-485's per-tenant switch (PR-16b). Three dependencies for RT-485 to note: (1) the cutover flips the catalogue sellable filter (§5.2) and the manifest `authority` **in the same transaction**; (2) the first `pricing` revision after `legacy_import` must be fanned out to every Store (bootstrap at head), so every device has a projection to apply before it can sell; (3) a rollback to `legacy` authority flips the manifest back, and POS returns to the catalogue row price only after it has promoted a catalogue snapshot marked `pricingAuthority: legacy` (§5.2 staged switch). This design does not block on RT-485.
- **RT-284.** Offline modes, clamping and "rollback = stale" are RT-284 P-F. The freshness policy moves to the RT-284 bundle when its runtime exists (G4-8); RT-284 being Planning Done does not prove that runtime. Pricing freshness never relaxes RT-284 sensitive or critical capability policy (§7.2). The deferred per-line `offlinePolicy` would become a policy entry only if RT-284 later models per-object policy; until then it would be pricing data.
- **RT-279 / spec 038.** The POS zone constant (P8) is irrelevant to pricing because BC sends absolute instants. Zone changes reach POS through `timeBasisEpoch`. **G4-3 readiness gate:** RT-279 must own a reviewed, bounded contract for store time-zone history and zone updates before the epoch history is implemented (Needs verification).
- **RT-280 (Store Authority Lease).** No decision in specs 041–043 references it, and no contract overlap was found. Whether it should govern offline pricing is unproven. It is neither a blocker nor a waiver for this design.
- **Shared trusted clock with Offer Packs (P10).** POS-G4-1 generalises the Offer Pack clock rather than adding a second one. Offers keep their current behaviour unless their own item decides otherwise.
- **Cart decisions 602–611.** Frozen lines and explicit repricing are respected; held-cart TTL is out of scope.
- **PR-V2 (G4b).** Runs the §12.3 scenarios end-to-end on rt9.

## 12. Test plan

### 12.1 Backend-Core

| Layer | Tests |
|---|---|
| Contract (PR-06/07) | oasdiff additive-only; strict schemas; every 4xx in the envelope; example payloads validate |
| Projection (PR-11) | identical rows, `entryCount` and `contentHash` for one pair whatever the generation time (a segment that ends between the manifest and the last page does not change the hash); property: projection at `(R, E)` equals `resolve()` sampled at every segment boundary ± 1 ms; deterministic hash across row order; a revision outside a Store's fan-out leaves its projection and hash unchanged; Book event across two zones → two different absolute `from`s; DST gap and overlap (spec 041 Q-2); *(gated on RT-279)* zone change → epoch + 1, instants move, hash changes; future-only product appears; paging consistent while a new revision is published mid-walk (`pricing_revision_superseded`) |
| Auth / isolation | device of store A cannot read store B's pair (non-disclosing 404); cross-tenant; revoked device 401 |
| Acks / state (PR-05/12) | idempotent replay; out-of-order acks keep the highest pair; `failed` keeps `applied`; health states incl. `missed_pre_delivery` at the exact per-Store instant and `critical_not_applied` |
| Revalidation | equal → none; tampered price → `price_mismatch`; line of a corrected key priced on an older revision after that key's activation → `sold_before_correction`, an untouched key in the same window → none; an `unverified` line with `pricedAt` (= `hwm_trusted`) before the correction's activation but `pricedAtUpper` after it → `sold_before_correction` (the offline-restart case); an `unverified` line with a rolled-back wall clock (`pricedAtUpper` = `pricedAt`) and the activation before BC's receive time → `possible_sold_before_correction`; the same line `anchored` → judged by `pricedAt` only; segment `from` after receive time → `early_activation`; a `rolled_back`-only episode → `clock_rolled_back` on the device and no line finding; a ran-ahead line whose segment starts after `anchoredAt` → `early_activation`, inside `(trustedFloor, anchoredAt]` → `possible_early_activation`, independent of reconnect delay; `ran_ahead` incident with the line's `untrustedEpisode` (including lines whose device-domain `pricedAt` is later than the server's `anchoredAt`), before or after the sale arrives → classified by the same `[trustedFloor, anchoredAt]` rule (`early_activation` / `possible_early_activation`); `pricedAt` ahead of receive time → `device_clock_ahead`; *gated on RT-279 (G4-3):* a time-zone change between capture and sync → no false `price_mismatch` (epoch history used); capture never fails |
| Publish lock | zone change vs publish race → either order yields a consistent `(R, E)` |

### 12.2 POS

| Area | Tests |
|---|---|
| Clock | one shared clock module used by pricing and Offer Packs (P10), with existing Offer Pack tests kept green; matrix `{anchored, unverified, suspect} × {wall correct, forward 1 h, forward 1 day, back 10 min, back 2 min, suspend 8 h}`; `hwm_trusted` raised at every scan, so a restart never un-activates a segment a scan already used; `online_only` while `unverified` refuses a line without a fresh check: `t_lo` never decreases while anchored, activation never early in `anchored`, **`unverified` activation frozen at `hwm_trusted` (no new scheduled activation from wall time, whatever the wall clock says)**, the paused indicator is shown while `unverified`, re-anchor resumes activation at true time, `suspect` freezes activation and forces stale; **tension cases**: offline restart before a scheduled change → old price sold after the boundary with `clockState = unverified`, stale banner once age > 24 h under `allow_cached`, selling continues; the same under `deny_if_stale` → new lines refused once stale; a cart open across the restart keeps its lines unchanged; `hwm_trusted` never raised from wall time (offline restart with clock +1 day → no activation while offline; re-anchor → correct activation and a `ran_ahead` incident detected from `wall_untrusted_max`); set-forward-then-back offline → one episode with both a `ran_ahead` and a `rolled_back` incident, and every line of the episode matches; two offline restarts within one untrusted stretch → same episode, `wall_untrusted_max` restored, `byMs` covers lines from before the second restart; offline restart with clock +1 day → the incident carries `trustedFloor` (not the forged first wall reading), and every `unverified` line has `pricedAt = hwm_trusted` and `pricedAtUpper` = its wall-based `t_hi`; a steadily fast wall clock while `anchored` → no incident across many polls; incidents sent on their own endpoint right after the transition and retried until accepted, a resend is idempotent; anchor rejected when RTT > 5 s; both marks sealed and restored after restart |
| Apply | promote atomicity (throw inside the transaction keeps previous pair and rows); hash mismatch, count mismatch, page pair mismatch, downgrade → previous kept, ack `failed` with the code; never a mix of two pairs (rows of one pair only, checked after every failure injection) |
| Activation | boundary inclusive/exclusive at `from` ± 1 ms; a line scanned before the boundary keeps its price; resume diff after the boundary; gap → not sellable |
| Staleness | per mode × {fresh, ageing, stale, never applied, clock suspect}; `allow_cached` defaults: indicator from 12 h, banner from 24 h, selling continues past 24 h (for example at 30 h and 70 h) with `stale = true` on lines and the sale; a configured `maxStaleness` above 72 h is clamped to 72 h; no valid segment or an inactive product is refused in every mode; 304 (ETag of the applied pair) refreshes the check, a failed fetch or a failed apply of a newer pair does not; clamps incl. `onlineWindow ≥ poll + 60`; `online_only` on-demand check at scan (success → sellable, timeout → refused) |
| Critical | urgent fetch before next scan; a withdrawal mid-cart (key absent or gap at `t_lo`), including one from a skipped pair (R1 priced, critical withdrawal R2, device applies R3 directly), flags the line unsellable and blocks tender until it is removed; a critical *price change* to a line already in the cart leaves the line at its frozen price (interim, until the deferred old/new acceptance ships); a completed sale is never changed. *Deferred tests:* old/new acceptance of flagged lines, pre-delivered critical segment crossing `from` with a cart open, per-line `offlinePolicy` until `until` |
| Sale | provenance verbatim; per-line `pricingCapture` frozen; a cart that turns stale or `suspect` mid-way has the later lines `stale` / `suspect` and the sale aggregate `stale = true`; mid-cart apply gives lines with two revisions or epochs, each explicit |
| Authority | `legacy` → catalogue price used, pricing snapshot not fetched; `pricing` → catalogue price ignored; manifest flips first → device keeps the old authority until a catalogue snapshot with the new `pricingAuthority` is promoted (both directions) |

### 12.3 PR-V2 end-to-end (rt9, produces G4b)

1. Publish a scheduled change (store-local 00:00) a day ahead; device applies; disconnect; cross midnight offline; first scan after 00:00 shows the new price; sale carries the revision; Connector posts the exact rate; Health shows `applied`.
2. Same, but the device reboots offline before midnight (`unverified`): the midnight price does **not** activate while offline (activation frozen at `hwm_trusted`, G4-5 fail-safe). The old price is sold with `unverified` on the line and the paused indicator shown. On reconnect the device re-anchors and the next scan uses the new price.
3. Wall clock rolled back 1 h offline → `suspect`: banner, stale, no activation change.
4. Stale scenarios for `allow_cached` and `deny_if_stale`.
5. Critical correction of a pre-delivered bad price: online device drops it; offline device sells it, then on reconnect applies the correction and BC lists `sold_before_correction`.
6. Failed apply (injected hash mismatch): previous revision kept and shown; Health `failed`.
7. *Gated on RT-279 (G4-3), outside G4b until that contract ships:* Store zone change with a pending scheduled price: epoch bump; new instant used.

## 13. Implementation slices

Ratifying this design (G4a) unlocks these. `[GATED]` items need their own owner authorization.

*Execution order and acceptance (RTV-18, 2026-12-19): see spec 044 §14. Two adjustments there: the "(PR-11)" label on BC-G4-5 is not spec 044's PR-11 (shadow and sweep, which G4a does not gate); and the unsellable-line check at tender for a withdrawn price moves from POS-G4-5 into POS-G4-4, so it holds from the first sale under `pricing`.*

### Backend-Core

| Slice | Content | Gate / depends on |
|---|---|---|
| **BC-G4-1** (part of PR-06) `[GATED OpenAPI]` | `pos-pricing` document (§10.1), distribution/health read models | G4a; PR-07 union; OD-6 re-pin note to POS |
| **BC-G4-2** (part of PR-07) `[GATED]` | line `pricingCapture`, sale `pricingContext` | with PR-07 |
| **BC-G4-3** (PR-05 second migration) `[GATED migration]` | §10.3 tables and columns, **except** `store_pricing_time_basis_epochs` | G4a; PR-05 core tables |
| **BC-G4-3b** `[GATED migration]` | `store_pricing_time_basis_epochs` (G4-3 epoch history) | BC-G4-3; **RT-279 time-zone history contract** |
| **BC-G4-4** (part of PR-04/PR-10) | `critical` flag in the change-set contract and publish, with spec 042 prior independent approval for emergency sets. *Deferred:* per-line `offlinePolicy` | PR-04, PR-10 |
| **BC-G4-5** (PR-11) | projection builder, manifest, snapshot, hash, `serverTime`, acks endpoint; serves `authority: legacy` until cutover | BC-G4-1, BC-G4-3, PR-08 |
| **BC-G4-6** (PR-12) | Health: states and findings of §10.1, `missed_pre_delivery`, `critical_not_applied`, async sale revalidation | BC-G4-5, PR-07 runtime |
| **BC-G4-7** (PR-16b, with RT-485) | atomic flip of catalogue sellability and manifest authority per tenant | RT-485 cutover plan |
| **BC-G4-8** (with spec 038 path) | `timeBasisEpoch` increment under the publish lock on a zone change | BC-G4-3b; **RT-279 time-zone history contract** (G4-3 gate) |

### POS (`Kemetra/POS`, needs its own Jira authorization)

| Slice | Content | Depends on |
|---|---|---|
| **POS-G4-1** | one shared trusted clock module, generalised from the Offer Pack clock (P10), used by pricing and offers: anchor, `t_lo` / `t_hi`, states, the two sealed marks (P7), the `unverified` freeze, clock incidents | G4a, including owner ratification of the G4-5 fail-safe |
| **POS-G4-2** `[GATED local migration]` | §10.4 tables | BC-G4-1 contract |
| **POS-G4-3** | manifest / snapshot client and driver (poll cadence, backoff, urgent), stage → verify → promote, acks queue, contract re-pin | POS-G4-1, POS-G4-2, BC-G4-5 |
| **POS-G4-4** | scan-time evaluation, sellability under `pricing` authority, mode enforcement, ageing/stale banner, diagnostics; unsellable-line flag before tender for a withdrawn price (moved from POS-G4-5, spec 044 §14) | POS-G4-3 |
| **POS-G4-5** (PR-P2) | line provenance verbatim + `pricingCapture` + sale `pricingContext`. *Deferred:* critical old/new accept before tender | POS-G4-4, BC-G4-2 |

PR-V2 (§12.3) closes G4b once BC-G4-5…7 and POS-G4-1…5 are on rt9. BC-G4-6 and POS-G4-5 may land after rt9 is cut over, but PR-V2, and so any real-tenant cutover, waits for them (spec 044 §14.3).

## 14. Acceptance-criteria trace (RT-487)

| RT-487 scope / AC | Where |
|---|---|
| 1 Trusted time | §4; G4-5, G4-6 |
| 2 Future revisions, pre-delivery, atomic whole-revision apply (628) | §5, §6; G4-2, G4-3, G4-4 |
| 3 Failed apply leaves previous identifiable (629) | §5.4; G4-10 |
| 4 Configurable staleness, visible stale state (624–626) | §7; G4-7, G4-8 |
| 5 Critical corrections, RT-284 modes (627) | §8; G4-9 |
| 6 Sale snapshot consistent with PR-07 (630) | §9; G4-11 |
| 7 Revision granularity per OD-3 | §5.1 (store applied revision + epoch) |
| Additive contract changes listed for a later `[GATED]` item | §10 |
| Design doc + decision record | this file, [decision-record.md](decision-record.md) |
| No code, OpenAPI or migration | this PR touches `specs/043-*` only |
