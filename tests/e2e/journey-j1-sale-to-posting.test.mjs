// e2e/smoke journey J1 stage 1 (RT-1855, RT 2.0 package C0): sale capture to ERP posting, Backend-Core side.
//
// Flow, over HTTP against the ephemeral stack (API + Worker + Postgres + Redis, started by
// .github/workflows/e2e.yml with tools/schemathesis/compose.worker.yml):
//   capture a POS-shaped sale under an Idempotency-Key -> the replay is a no-op -> the Worker processes the
//   sale -> exactly one posting work item for it appears on the Connector posting feed -> a Connector-shaped
//   client acknowledges `posted` with an Idempotency-Key (replay echoes, a contradicting ack is 409) -> the
//   feed no longer offers it -> the manager sales read shows the sale posted, with the right totals.
// Negative: a line whose product has no confirmed ERPNext item map is `permanently_rejected` (unmapped_item)
// at creation and never appears on the posting feed.
//
// Setup uses product APIs only (store list, tenant product, ERPNext item and warehouse maps, connector
// instance and credential), as the owner session stack-up.sh mints. No SQL fixtures.
//
// What it is NOT: no real ERPNext (the ERP leg is simulated by this suite playing the Connector), no POS
// build, no lab. It is not RT-714 / G5 cross-product evidence and not pilot evidence (RT-20, RT-914,
// RT-1474). The nightly real-ERPNext journey belongs to RT-1554, which should reuse this suite.
//
// Inputs (set by .github/workflows/e2e.yml):
//   E2E_BASE_URL       API origin, e.g. http://127.0.0.1:23100
//   E2E_ENVELOPE_FILE  the throwaway pos_operator envelope written by stack-up.sh
//   E2E_OWNER_COOKIE_FILE  the throwaway owner dp2_session written by stack-up.sh
// Optional: E2E_POSTING_WAIT_MS (default 60000), how long to wait for the Worker.
//
// Evidence: one `E2E_EVIDENCE {json}` line on stdout with the expected and observed values (no secrets).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";

const BASE = process.env.E2E_BASE_URL;
const ENVELOPE_FILE = process.env.E2E_ENVELOPE_FILE;
const COOKIE_FILE = process.env.E2E_OWNER_COOKIE_FILE;
assert.ok(BASE, "E2E_BASE_URL is required");
assert.ok(ENVELOPE_FILE, "E2E_ENVELOPE_FILE is required");
assert.ok(COOKIE_FILE, "E2E_OWNER_COOKIE_FILE is required");
const ENVELOPE = readFileSync(ENVELOPE_FILE, "utf8").trim();
const COOKIE = readFileSync(COOKIE_FILE, "utf8").trim();
assert.ok(ENVELOPE.length > 0, "operator envelope file is empty");
assert.ok(COOKIE.length > 0, "owner cookie file is empty");
const WAIT_MS = Number(process.env.E2E_POSTING_WAIT_MS ?? "60000");

// RT-430: a cookie-authenticated POST needs a trusted Origin; the stack runs NODE_ENV=production, so the
// API's own origin is https://<Host>.
const ORIGIN = BASE.replace(/^http:/, "https:");
const SALES = "/api/pos/v1/sales";
const FEED = "/api/connector/v1/erpnext/postings";

let connectorSecret;

async function call(method, path, { body, key, as = "pos" } = {}) {
  const headers = { accept: "application/json" };
  if (as === "pos") headers.authorization = `Bearer ${ENVELOPE}`;
  if (as === "connector") headers.authorization = `Bearer ${connectorSecret}`;
  if (as === "owner") {
    headers.cookie = `dp2_session=${COOKIE}`;
    headers.origin = ORIGIN;
  }
  if (body !== undefined) headers["content-type"] = "application/json";
  if (key) headers["idempotency-key"] = key;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, json, text };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Every pending work item on the feed, paged from the start. */
async function readFeed() {
  const items = [];
  let since;
  for (let page = 0; page < 50; page += 1) {
    const res = await call("GET", since ? `${FEED}?since=${since}` : FEED, { as: "connector" });
    assert.equal(res.status, 200, `posting feed: ${res.status} ${res.text}`);
    items.push(...res.json.items);
    if (!res.json.next_page_token) return items;
    since = res.json.cursor;
  }
  throw new Error("posting feed did not end within 50 pages");
}

const feedItemsFor = (items, saleRef) => items.filter((i) => i.sale?.saleRef === saleRef);

async function consoleSale(saleRef) {
  const res = await call("GET", `/api/v1/sales/${saleRef}`, { as: "owner" });
  assert.equal(res.status, 200, `manager sales read: ${res.status} ${res.text}`);
  return res.json;
}

/** Poll until `probe` returns a value, or fail naming the boundary that never moved. */
async function waitFor(what, probe) {
  const deadline = Date.now() + WAIT_MS;
  let last;
  while (Date.now() < deadline) {
    last = await probe();
    if (last.done) return last.value;
    await sleep(500);
  }
  throw new Error(`timed out after ${WAIT_MS} ms waiting for ${what}; last observed: ${JSON.stringify(last?.observed)}`);
}

function saleBody(externalId, productRef) {
  return {
    sourceSystem: "pos-pulse",
    externalId,
    currencyCode: "EGP",
    posTotal: "20.00",
    occurredAt: new Date().toISOString(),
    lines: [
      {
        lineName: "e2e journey item (synthetic, test-only)",
        unitPrice: "10.00",
        currencyCode: "EGP",
        quantity: "2",
        lineAmount: "20.00",
        unit: "pcs",
        tenantProductRef: productRef,
      },
    ],
  };
}

const evidence = {
  suite: "e2e/journey-j1-stage1",
  issue: "RT-1855",
  environment: "isolated CI stack, ERP simulated by a Connector-shaped client",
  startedAt: new Date().toISOString(),
  checks: {},
};
function record(name, expected, observed) {
  evidence.checks[name] = { expected, observed };
}

describe("e2e/journey J1 stage 1: sale capture to ERP posting (ERP simulated)", () => {
  const run = randomUUID();
  const erpItemRef = `E2E-ITEM-${run.slice(0, 8)}`;
  const documentName = `ACC-SINV-E2E-${run.slice(0, 8)}`;
  let storeId;
  let mappedProduct;
  let unmappedProduct;
  let sale;
  let workItem;

  before(async () => {
    const probe = await call("GET", `${SALES}/00000000-0000-4000-8000-000000000000`);
    assert.equal(probe.status, 404, `API not ready or envelope rejected: ${probe.status} ${probe.text}`);

    // The store comes from the envelope itself: a probe capture (an ad-hoc line, no product) answers with the
    // store the envelope is bound to, so the warehouse map below lands on the store the journey sale uses.
    // The probe sale is synthetic too; with no product it is rejected unmapped_item and never offered.
    const probeUuid = randomUUID();
    const probeSale = await call("POST", SALES, {
      key: `e2e-journey-probe-${probeUuid}`,
      body: { ...saleBody(`pos-pulse:${probeUuid}`, undefined) },
    });
    assert.equal(probeSale.status, 201, probeSale.text);
    storeId = probeSale.json.storeId;
    assert.ok(storeId, "the probe capture named no store");

    const createProduct = async (name) => {
      const res = await call("POST", "/api/v1/catalog/products", {
        as: "owner",
        key: `e2e-journey-product-${randomUUID()}`,
        body: { name, taxCategory: "standard" },
      });
      assert.equal(res.status, 201, res.text);
      return res.json.summary.productId;
    };
    mappedProduct = await createProduct(`e2e journey mapped ${run}`);
    unmappedProduct = await createProduct(`e2e journey unmapped ${run}`);

    const suggested = await call("POST", "/api/v1/catalog/erpnext-item-mappings", {
      as: "owner",
      body: { tenant_product_id: mappedProduct, erpnext_item_ref: erpItemRef },
    });
    assert.equal(suggested.status, 201, suggested.text);
    const confirmed = await call("POST", `/api/v1/catalog/erpnext-item-mappings/${suggested.json.id}/confirm`, {
      as: "owner",
      body: { version: suggested.json.version },
    });
    assert.equal(confirmed.status, 200, confirmed.text);
    assert.equal(confirmed.json.state, "confirmed");

    // One stock warehouse map per store: set it, or keep the one an earlier run on this stack set.
    const warehouse = await call("POST", "/api/v1/catalog/erpnext-warehouse-mappings", {
      as: "owner",
      body: { store_id: storeId, erpnext_warehouse_ref: `E2E Stores ${run.slice(0, 8)}` },
    });
    if (warehouse.status !== 201) {
      assert.equal(warehouse.status, 409, warehouse.text);
      const list = await call("GET", "/api/v1/catalog/erpnext-warehouse-mappings", { as: "owner" });
      assert.ok(list.json.items.some((m) => m.store_id === storeId && m.purpose === "stock"), list.text);
    }

    // The deployment is DEPLOYMENT_ENVIRONMENT=dev, so the Connector instance is registered for dev.
    const instance = await call("POST", "/api/v1/connector/instances", {
      as: "owner",
      body: { display_name: "e2e journey connector", erpnext_site_ref: `e2e-${run}.invalid`, environment: "dev" },
    });
    assert.equal(instance.status, 201, instance.text);
    const credential = await call("POST", `/api/v1/connector/instances/${instance.json.id}/credentials`, {
      as: "owner",
      body: { expires_in_days: 1 },
    });
    assert.equal(credential.status, 201, credential.text);
    // A throwaway credential of a throwaway stack (1-day expiry, removed with `down -v`); it is never printed.
    connectorSecret = credential.json.secret;
    assert.ok(connectorSecret, "connector credential carried no secret");
  });

  after(() => {
    evidence.finishedAt = new Date().toISOString();
    console.log(`E2E_EVIDENCE ${JSON.stringify(evidence)}`);
  });

  test("captures a sale of a mapped product (201)", async () => {
    const saleUuid = randomUUID();
    const body = saleBody(`pos-pulse:${saleUuid}`, mappedProduct);
    const key = `e2e-journey-capture-${saleUuid}`;
    const res = await call("POST", SALES, { body, key });
    assert.equal(res.status, 201, res.text);
    sale = { ref: res.json.saleRef, externalId: body.externalId, body, key };
    assert.equal(res.json.lines.length, 1);
    record("capture", { status: 201 }, { status: res.status, saleRef: sale.ref });
  });

  test("replaying the capture returns the same sale and adds no second effect", async () => {
    const res = await call("POST", SALES, { body: sale.body, key: sale.key });
    assert.ok([200, 201].includes(res.status), res.text);
    assert.equal(res.headers.get("idempotent-replayed"), "true");
    assert.equal(res.json.saleRef, sale.ref);
    record("capture_replay", { replayed: "true", saleRef: sale.ref }, {
      status: res.status,
      replayed: res.headers.get("idempotent-replayed"),
      saleRef: res.json.saleRef,
    });
  });

  test("the Worker turns the sale into exactly one posting work item on the feed", async () => {
    const items = await waitFor("the sale's posting work item on the feed", async () => {
      const found = feedItemsFor(await readFeed(), sale.ref);
      return { done: found.length > 0, value: found, observed: { matching: found.length } };
    });
    // A short settle, then read again: a duplicated pending effect would show as a second item. The last test
    // checks the feed once more, later, for the same sale.
    await sleep(1500);
    const settled = feedItemsFor(await readFeed(), sale.ref);
    assert.equal(settled.length, 1, `expected one work item for the sale, saw ${settled.length}`);
    assert.equal(items[0].workItemRef, settled[0].workItemRef);
    workItem = settled[0];
    assert.equal(workItem.kind, "sale_post");
    assert.equal(workItem.externalId, sale.externalId);
    assert.equal(workItem.sale.storeId, storeId);
    assert.equal(Number(workItem.sale.posTotal), 20);
    record("feed_work_item_pending_in_settle_window", { count: 1, kind: "sale_post", posTotal: 20 }, {
      count: settled.length,
      kind: workItem.kind,
      posTotal: Number(workItem.sale.posTotal),
      workItemRef: workItem.workItemRef,
    });
  });

  test("the Connector acknowledges `posted`; the replay echoes and a contradicting ack is 409", async () => {
    const path = `${FEED}/${workItem.workItemRef}/outcome`;
    const ack = { outcome: "posted", documentRef: { doctype: "Sales Invoice", name: documentName } };
    const key = `e2e-journey-ack-${workItem.workItemRef}`;

    const first = await call("POST", path, { as: "connector", key, body: ack });
    assert.equal(first.status, 201, first.text);
    assert.equal(first.json.workItemRef, workItem.workItemRef);
    assert.equal(first.json.outcome, "posted");
    assert.deepEqual(first.json.documentRef, ack.documentRef);

    const replay = await call("POST", path, { as: "connector", key, body: ack });
    // The HTTP idempotency layer replays the first response (its 201) with Idempotent-Replayed.
    assert.ok([200, 201].includes(replay.status), replay.text);
    assert.equal(replay.headers.get("idempotent-replayed"), "true");
    assert.equal(replay.json.workItemRef, first.json.workItemRef);
    assert.equal(replay.json.recordedAt, first.json.recordedAt);

    const contradicting = await call("POST", path, {
      as: "connector",
      key: `e2e-journey-ack-b-${workItem.workItemRef}`,
      body: { outcome: "permanently_rejected", reason: { category: "validation", message: "e2e contradicting ack" } },
    });
    assert.equal(contradicting.status, 409, contradicting.text);
    record("ack", { first: 201, replayReplayed: "true", contradicting: 409 }, {
      first: first.status,
      replay: replay.status,
      replayReplayed: replay.headers.get("idempotent-replayed"),
      contradicting: contradicting.status,
    });
  });

  test("the feed no longer offers the posted work item", async () => {
    const remaining = feedItemsFor(await readFeed(), sale.ref);
    assert.equal(remaining.length, 0);
    record("feed_after_ack", { matching: 0 }, { matching: remaining.length });
  });

  test("the manager sales read shows the sale posted, with the captured totals", async () => {
    const detail = await consoleSale(sale.ref);
    assert.equal(detail.summary.saleRef, sale.ref);
    assert.equal(detail.summary.storeRef, storeId);
    assert.equal(Number(detail.summary.posTotal), 20);
    assert.equal(detail.summary.voided, false);
    assert.equal(detail.summary.erpPostingState, "posted");
    assert.equal(detail.erpPosting.sale, "posted");
    // The read carries the recorded ERP document reference as its JSON text.
    assert.deepEqual(JSON.parse(detail.erpPosting.saleDocumentRef), { doctype: "Sales Invoice", name: documentName });
    assert.equal(detail.lines.length, 1);
    assert.equal(Number(detail.lines[0].quantity), 2);
    assert.equal(Number(detail.lines[0].lineAmount), 20);

    const list = await call(
      "GET",
      `/api/v1/sales?store_id=${storeId}&from=${detail.summary.businessDate}&to=${detail.summary.businessDate}`,
      { as: "owner" },
    );
    assert.equal(list.status, 200, list.text);
    const listed = list.json.items.filter((s) => s.saleRef === sale.ref);
    assert.equal(listed.length, 1, "the sale should be listed exactly once");
    record("manager_read", { erpPosting: "posted", documentRef: documentName, posTotal: 20, listed: 1 }, {
      erpPosting: detail.erpPosting.sale,
      documentRef: JSON.parse(detail.erpPosting.saleDocumentRef).name,
      posTotal: Number(detail.summary.posTotal),
      listed: listed.length,
    });
  });

  test("negative: a line with no confirmed ERPNext item map is rejected unmapped_item and never offered", async () => {
    const saleUuid = randomUUID();
    const body = saleBody(`pos-pulse:${saleUuid}`, unmappedProduct);
    const res = await call("POST", SALES, { body, key: `e2e-journey-unmapped-${saleUuid}` });
    assert.equal(res.status, 201, res.text);
    const ref = res.json.saleRef;

    const detail = await waitFor("the unmapped sale's posting verdict", async () => {
      const d = await consoleSale(ref);
      return { done: d.erpPosting.sale !== "unknown", value: d, observed: d.erpPosting };
    });
    assert.equal(detail.erpPosting.sale, "failed");
    assert.equal(detail.erpPostingFailure?.sale?.rejectionCategory, "unmapped_item");
    const offered = feedItemsFor(await readFeed(), ref);
    assert.equal(offered.length, 0, "an unmapped sale must never be offered on the posting feed");
    // Late duplicate guard: by now the Worker has drained twice more; the posted sale still has no pending item.
    assert.equal(feedItemsFor(await readFeed(), sale.ref).length, 0, "a late second work item appeared for the posted sale");
    record("negative_unmapped_item", { erpPosting: "failed", category: "unmapped_item", offered: 0 }, {
      erpPosting: detail.erpPosting.sale,
      category: detail.erpPostingFailure?.sale?.rejectionCategory ?? null,
      offered: offered.length,
    });
  });
});
