// e2e journey J2 (RTV-157): one till shift with sales, a partial cash return, a void and the close.
//
// Flow, on the same ephemeral stack and with the same simulated Connector as J1:
//   open a shift with a float -> sell twice for cash -> both sales are posted -> return one unit of the first
//   sale (replay is a no-op, returning too much is refused) -> void the second sale (a later return is
//   refused) -> exactly one reversal per action reaches the posting feed -> close the shift with the cash the
//   till would count -> the manager's shift-close read shows it.
//
// Two things the running stack does not give, both set up here and removed with the stack:
//   * Returns and cash tenders are off by default, as in production. This suite starts a second API
//     container from the same image with POS_RETURNS_ENABLED and POS_SALE_TENDERS_ENABLED on, and sends
//     the till's calls to it. The first API, which J1 and the smoke test use, is not changed.
//   * A void needs a manager other than the seller. No product API adds a user without a real identity
//     provider, so one throwaway `store_manager` is inserted with SQL, as stack-up.sh inserts the owner.
// Everything else goes through the product's own API.
//
// Inputs: those of journey-lib.mjs, plus FUZZ_PROJECT (set by .github/workflows/e2e.yml). The stack's
// throwaway passwords are read from stack.env next to the envelope file. Optional: E2E_FLAGS_API_PORT.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  call,
  consoleSale,
  ENVELOPE_FILE,
  FEED,
  feedItemsFor,
  readFeed,
  SALES,
  sleep,
  useConnectorSecret,
  waitFor,
} from "./journey-lib.mjs";

const PROJECT = process.env.FUZZ_PROJECT ?? "e2e-smoke";
const FLAGS_PORT = process.env.E2E_FLAGS_API_PORT ?? "23101";
const FLAGS_API = `http://127.0.0.1:${FLAGS_PORT}`;
const FLAGS_CONTAINER = `${PROJECT}-api-returns`;
const COMPOSE_FILE = fileURLToPath(
  new URL("../../services/backend-core/tools/schemathesis/compose.yml", import.meta.url),
);

/** `docker compose` on the running stack, with the variables stack-up.sh wrote for it. */
function compose(args, input) {
  const stackEnv = Object.fromEntries(
    readFileSync(join(dirname(ENVELOPE_FILE), "stack.env"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
  return execFileSync("docker", ["compose", "-p", PROJECT, "-f", COMPOSE_FILE, ...args], {
    env: { API_IMAGE: "api-fuzz-api:local", ...process.env, ...stackEnv },
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
}

async function startFlagsApi() {
  compose([
    "run",
    "-d",
    "--no-deps",
    "--name",
    FLAGS_CONTAINER,
    "-p",
    `127.0.0.1:${FLAGS_PORT}:3000`,
    "-e",
    "POS_RETURNS_ENABLED=true",
    "-e",
    "POS_SALE_TENDERS_ENABLED=true",
    "api",
  ]);
  await waitFor("the returns-enabled API", async () => {
    try {
      const res = await call("GET", `${SALES}/00000000-0000-4000-8000-000000000000`, { base: FLAGS_API });
      return { done: res.status === 404, observed: { status: res.status } };
    } catch (err) {
      return { done: false, observed: { error: String(err.cause ?? err) } };
    }
  });
}

/** A throwaway store manager of the seeded tenant: the void's second person. */
function insertManager(tenantId, userId) {
  const sql = `BEGIN;
SELECT set_config('app.current_tenant', :'t', true);
SELECT set_config('app.is_platform_admin', 'true', true);
INSERT INTO users (id, email, email_verified_at, display_name)
VALUES (:'u', 'e2e-manager-' || :'u' || '@example.invalid', now(), 'E2E Manager');
INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind)
SELECT gen_random_uuid(), :'t', :'u', r.id, 'all' FROM roles r WHERE r.tenant_id = :'t' AND r.code = 'store_manager';
COMMIT;`;
  compose(
    ["exec", "-T", "postgres", "psql", "-v", "ON_ERROR_STOP=1", "-U", "fuzz_owner", "-d", "fuzz", "-qAt", "-v", `t=${tenantId}`, "-v", `u=${userId}`],
    sql,
  );
}

/** A till write on the returns-enabled API. */
const till = (path, body, key) => call("POST", path, { base: FLAGS_API, body, key });

const reversalsFor = async (saleRef) =>
  feedItemsFor(await readFeed(), saleRef).filter((item) => item.kind === "reversal");

/** The sale's one reversal, after a short settle so a duplicated effect would show. */
async function theOneReversal(saleRef) {
  await waitFor("the reversal work item on the feed", async () => {
    const found = await reversalsFor(saleRef);
    return { done: found.length > 0, observed: { matching: found.length } };
  });
  await sleep(1500);
  const settled = await reversalsFor(saleRef);
  assert.equal(settled.length, 1, `expected one reversal for the sale, saw ${settled.length}`);
  return settled[0];
}

async function acknowledge(item, doctype) {
  const res = await call("POST", `${FEED}/${item.workItemRef}/outcome`, {
    as: "connector",
    key: `e2e-j2-ack-${item.workItemRef}`,
    body: { outcome: "posted", documentRef: { doctype, name: `E2E-${item.workItemRef.slice(0, 8)}` } },
  });
  assert.equal(res.status, 201, res.text);
}

const evidence = {
  suite: "e2e/journey-j2",
  issue: "RTV-157",
  environment: "isolated CI stack, ERP simulated by a Connector-shaped client",
  startedAt: new Date().toISOString(),
  checks: {},
};
const record = (name, observed) => {
  evidence.checks[name] = observed;
};

describe("e2e/journey J2: a shift with sales, a return, a void and the close (ERP simulated)", () => {
  const run = randomUUID();
  const shiftId = randomUUID();
  const managerId = randomUUID();
  const sales = [];
  let ownerId;
  let productRef;
  let returnRef;
  let voidRef;

  before(async () => {
    const me = await call("GET", "/api/v1/context/me", { as: "owner" });
    assert.equal(me.status, 200, me.text);
    ownerId = me.json.user.id;
    insertManager(me.json.active_tenant.id, managerId);
    await startFlagsApi();

    const product = await call("POST", "/api/v1/catalog/products", {
      as: "owner",
      key: `e2e-j2-product-${run}`,
      body: { name: `e2e j2 item ${run}`, taxCategory: "standard" },
    });
    assert.equal(product.status, 201, product.text);
    productRef = product.json.summary.productId;
    const suggested = await call("POST", "/api/v1/catalog/erpnext-item-mappings", {
      as: "owner",
      body: { tenant_product_id: productRef, erpnext_item_ref: `E2E-J2-${run.slice(0, 8)}` },
    });
    assert.equal(suggested.status, 201, suggested.text);
    const confirmed = await call("POST", `/api/v1/catalog/erpnext-item-mappings/${suggested.json.id}/confirm`, {
      as: "owner",
      body: { version: suggested.json.version },
    });
    assert.equal(confirmed.status, 200, confirmed.text);

    const instance = await call("POST", "/api/v1/connector/instances", {
      as: "owner",
      body: { display_name: "e2e j2 connector", erpnext_site_ref: `e2e-j2-${run}.invalid`, environment: "dev" },
    });
    assert.equal(instance.status, 201, instance.text);
    const credential = await call("POST", `/api/v1/connector/instances/${instance.json.id}/credentials`, {
      as: "owner",
      body: { expires_in_days: 1 },
    });
    assert.equal(credential.status, 201, credential.text);
    useConnectorSecret(credential.json.secret);

    // The seeded tenant has one store, the envelope's. One stock warehouse map per store: set it, or keep
    // the one J1 (running beside this) has set.
    const stores = await call("GET", "/api/v1/stores", { as: "owner" });
    assert.equal(stores.status, 200, stores.text);
    assert.equal(stores.json.length, 1, stores.text);
    const warehouse = await call("POST", "/api/v1/catalog/erpnext-warehouse-mappings", {
      as: "owner",
      body: { store_id: stores.json[0].id, erpnext_warehouse_ref: `E2E J2 Stores ${run.slice(0, 8)}` },
    });
    assert.ok([201, 409].includes(warehouse.status), warehouse.text);
  });

  after(() => {
    evidence.finishedAt = new Date().toISOString();
    console.log(`E2E_EVIDENCE ${JSON.stringify(evidence)}`);
    try {
      execFileSync("docker", ["rm", "-f", FLAGS_CONTAINER], { stdio: "ignore" });
    } catch {
      // The stack's tear-down removes it too.
    }
  });

  test("opens a shift with a float and sells twice for cash; both sales are posted", async () => {
    const opened = await till(
      "/api/pos/v1/shifts",
      { shiftId, openedAt: new Date().toISOString(), openingUserId: ownerId, currencyCode: "EGP", openingFloat: "100.00" },
      `e2e-j2-open-${shiftId}`,
    );
    assert.equal(opened.status, 201, opened.text);


    for (let n = 0; n < 2; n += 1) {
      const id = randomUUID();
      const res = await till(
        SALES,
        {
          sourceSystem: "pos-pulse",
          externalId: `pos-pulse:${id}`,
          currencyCode: "EGP",
          posTotal: "20.00",
          occurredAt: new Date().toISOString(),
          lines: [
            {
              lineName: "e2e j2 item (synthetic, test-only)",
              unitPrice: "10.00",
              currencyCode: "EGP",
              quantity: "2",
              lineAmount: "20.00",
              unit: "pcs",
              tenantProductRef: productRef,
            },
          ],
          tenders: [{ method: "cash", amount: "20.00" }],
        },
        `e2e-j2-capture-${id}`,
      );
      assert.equal(res.status, 201, res.text);
      sales.push({ ref: res.json.saleRef, lineRef: res.json.lines[0].lineRef });
    }

    for (const sale of sales) {
      const item = await waitFor("the sale's posting work item on the feed", async () => {
        const [found] = feedItemsFor(await readFeed(), sale.ref);
        return { done: found !== undefined, value: found, observed: {} };
      });
      await acknowledge(item, "Sales Invoice");
    }
  });

  test("a partial cash return is recorded once, refuses too much and reverses 10.00", async () => {
    const [sale] = sales;
    const path = `${SALES}/${sale.ref}/returns`;
    const body = {
      sourceSystem: "pos-pulse",
      externalId: `pos-pulse:${randomUUID()}`,
      lines: [{ lineRef: sale.lineRef, quantity: "1" }],
      refundTenders: [{ method: "cash", amount: "10.00" }],
    };
    const first = await till(path, body, `e2e-j2-return-${run}`);
    assert.equal(first.status, 201, first.text);
    assert.equal(Number(first.json.returnTotal), 10);
    returnRef = first.json.returnRef;

    // The same return re-delivered under another key is the stored one, not a second one.
    const replay = await till(path, body, `e2e-j2-return-again-${run}`);
    assert.equal(replay.status, 200, replay.text);
    assert.equal(replay.headers.get("idempotent-replayed"), "true");
    assert.equal(replay.json.returnRef, returnRef);

    // One unit is left of two: returning both is too much.
    const tooMuch = await till(
      path,
      {
        ...body,
        externalId: `pos-pulse:${randomUUID()}`,
        lines: [{ lineRef: sale.lineRef, quantity: "2" }],
        refundTenders: [{ method: "cash", amount: "20.00" }],
      },
      `e2e-j2-over-return-${run}`,
    );
    assert.equal(tooMuch.status, 409, tooMuch.text);
    assert.match(tooMuch.text, /over_return/);

    const item = await theOneReversal(sale.ref);
    assert.equal(item.reversalOf.reversalKind, "return");
    assert.equal(item.reversalOf.returnLines.length, 1);
    assert.equal(Number(item.reversalOf.returnLines[0].quantity), 1);
    assert.equal(Number(item.reversalOf.returnLines[0].lineAmount), 10);
    assert.deepEqual(
      item.reversalOf.refundTenders.map((t) => [t.method, Number(t.amount)]),
      [["cash", 10]],
    );
    await acknowledge(item, "Sales Invoice");
    record("return", { returnRef, total: 10, replay: replay.status, tooMuch: tooMuch.status, reversals: 1 });
  });

  test("a void reverses the sale once, and a later return is refused", async () => {
    const sale = sales[1];
    const before = await consoleSale(sale.ref);
    const body = {
      sourceSystem: "pos-pulse",
      externalId: `pos-pulse:${randomUUID()}`,
      businessDate: before.summary.businessDate,
      approval: {
        approvalId: randomUUID(),
        action: "sale.void",
        saleRef: sale.ref,
        amount: "20.00",
        requesterUserId: ownerId,
        approverUserId: managerId,
        policyVersion: "1",
        approvedAt: new Date().toISOString(),
      },
    };
    const first = await till(`${SALES}/${sale.ref}/void`, body, `e2e-j2-void-${run}`);
    assert.equal(first.status, 201, first.text);
    voidRef = first.json.eventRef;

    const late = await till(
      `${SALES}/${sale.ref}/returns`,
      {
        sourceSystem: "pos-pulse",
        externalId: `pos-pulse:${randomUUID()}`,
        lines: [{ lineRef: sale.lineRef, quantity: "1" }],
        refundTenders: [{ method: "cash", amount: "10.00" }],
      },
      `e2e-j2-return-voided-${run}`,
    );
    assert.equal(late.status, 409, late.text);

    const item = await theOneReversal(sale.ref);
    assert.equal(item.reversalOf.reversalKind, "void");
    await acknowledge(item, "Sales Invoice");
    assert.equal((await consoleSale(sale.ref)).summary.voided, true);
    record("void", { voidRef, returnAfterVoid: late.status, reversals: 1 });
  });

  test("closes the shift with agreeing cash, and the manager's read shows it", async () => {
    // Float 100 + cash sales 40 - cash given back (return 10, voided sale 20) = 110.
    const close = {
      closedAt: new Date().toISOString(),
      closingUserId: ownerId,
      closeKind: "normal",
      openingFloat: "100.00",
      cashSalesTotal: "40.00",
      cashRefundsTotal: "30.00",
      payInTotal: "0.00",
      payOutTotal: "0.00",
      expectedCash: "110.00",
      countedCash: "110.00",
      variance: "0.00",
      saleCount: 2,
      cashRefundReturnRefs: [returnRef],
      cashVoidPayouts: [{ voidRef, amount: "20.00" }],
      cashVoidExceptions: [],
    };
    const path = `/api/pos/v1/shifts/${shiftId}/close`;
    const first = await till(path, close, `e2e-j2-close-${shiftId}`);
    assert.equal(first.status, 201, first.text);
    const replay = await till(path, close, `e2e-j2-close-again-${shiftId}`);
    assert.equal(replay.status, 200, replay.text);
    assert.equal(replay.headers.get("idempotent-replayed"), "true");

    const read = await call("GET", `/api/v1/shift-closes/${shiftId}`, { as: "owner" });
    assert.equal(read.status, 200, read.text);
    assert.equal(Number(read.json.openingFloat), 100);
    assert.equal(Number(read.json.expectedCash), 110);
    assert.equal(Number(read.json.countedCash), 110);
    assert.equal(Number(read.json.variance), 0);
    assert.equal(Number(read.json.cashSalesTotal), 40);
    assert.equal(Number(read.json.cashRefundsTotal), 30);
    assert.equal(read.json.saleCount, 2);
    assert.deepEqual(read.json.cashRefundReturnRefs, [returnRef]);
    // The server matched the void's cash to the recorded void, with nothing left for a manager to check.
    assert.deepEqual(
      read.json.voidCashLines.map((line) => [line.voidRef, Number(line.amount), line.outcome, line.findings]),
      [[voidRef, 20, "claimed", []]],
    );
    assert.equal(read.json.voidCashToCheck, false);
    record("shift_close_read", {
      expectedCash: read.json.expectedCash,
      countedCash: read.json.countedCash,
      variance: read.json.variance,
      cashRefundReturnRefs: read.json.cashRefundReturnRefs.length,
      voidCashOutcomes: read.json.voidCashLines.map((line) => line.outcome),
    });
  });
});
