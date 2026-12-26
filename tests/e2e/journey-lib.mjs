// Shared plumbing of the e2e journey suites: the stack's throwaway credentials, one HTTP helper, the
// Connector posting feed and a bounded poll. Not a test file (`node --test tests/e2e/*.test.mjs`).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export const BASE = process.env.E2E_BASE_URL;
export const ENVELOPE_FILE = process.env.E2E_ENVELOPE_FILE;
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
export const SALES = "/api/pos/v1/sales";
export const FEED = "/api/connector/v1/erpnext/postings";

let connectorSecret;

/** The bearer every `as: "connector"` call sends, once a suite has issued its connector credential. */
export function useConnectorSecret(secret) {
  connectorSecret = secret;
}

export async function call(method, path, { body, key, as = "pos", base = BASE } = {}) {
  const headers = { accept: "application/json" };
  if (as === "pos") headers.authorization = `Bearer ${ENVELOPE}`;
  if (as === "connector") headers.authorization = `Bearer ${connectorSecret}`;
  if (as === "owner") {
    headers.cookie = `dp2_session=${COOKIE}`;
    headers.origin = ORIGIN;
  }
  if (body !== undefined) headers["content-type"] = "application/json";
  if (key) headers["idempotency-key"] = key;
  const res = await fetch(`${base}${path}`, {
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

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Every pending work item on the feed, paged from the start. */
export async function readFeed() {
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

export const feedItemsFor = (items, saleRef) => items.filter((i) => i.sale?.saleRef === saleRef);

export async function consoleSale(saleRef) {
  const res = await call("GET", `/api/v1/sales/${saleRef}`, { as: "owner" });
  assert.equal(res.status, 200, `manager sales read: ${res.status} ${res.text}`);
  return res.json;
}

/** Poll until `probe` returns a value, or fail naming the boundary that never moved. */
export async function waitFor(what, probe) {
  const deadline = Date.now() + WAIT_MS;
  let last;
  while (Date.now() < deadline) {
    last = await probe();
    if (last.done) return last.value;
    await sleep(500);
  }
  throw new Error(`timed out after ${WAIT_MS} ms waiting for ${what}; last observed: ${JSON.stringify(last?.observed)}`);
}
