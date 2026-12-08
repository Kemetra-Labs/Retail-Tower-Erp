/* RT-1706 Phase A — offline regression checks for the two HTML review surfaces.
 *
 * Design evidence only: not an Admin Console test, not discovered by Vitest (`tests/unit/**`)
 * and not a CI job. Run by hand from this folder:
 *
 *   node --test tests/review-surfaces.check.cjs
 *
 * Needs `jsdom` (an Admin Console devDependency: run `pnpm install` in apps/admin-console first,
 * or point NODE_PATH at any node_modules that has jsdom 25). JSDOM has no layout engine, so
 * geometry claims (scaled matrix width, overlay containing block, specificity) are checked
 * against the CSS text; behaviour claims are checked by driving the real page scripts.
 * Live-browser rendering and axe remain NOT VERIFIED (CI-only capture policy).
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { JSDOM } = require("jsdom");

const ROOT = path.resolve(__dirname, "..");
const SURFACES = [
  { name: "board", file: "products-baseline-board.html", tabs: false },
  { name: "owner-review", file: "rt1706-products-owner-review.html", tabs: true },
];
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const CSS = read("products-baseline.css");
const FIXTURES = read("products-fixtures.js");

function layoutStubs(window) {
  // JSDOM has no layout: model "rendered" as "not inside [hidden] / display:none".
  const hidden = (el) => !!el.closest("[hidden]") || el.hasAttribute("data-test-hidden");
  Object.defineProperty(window.HTMLElement.prototype, "offsetParent", {
    configurable: true,
    get() {
      return hidden(this) ? null : this.parentElement || this.ownerDocument.body;
    },
  });
  window.HTMLElement.prototype.getClientRects = function getClientRects() {
    return hidden(this) ? [] : [{ width: 1, height: 1 }];
  };
}

async function open(file) {
  const dom = await JSDOM.fromFile(path.join(ROOT, file), {
    runScripts: "dangerously",
    resources: "usable",
    pretendToBeVisual: true,
    beforeParse: layoutStubs,
  });
  await new Promise((res) => dom.window.addEventListener("load", res));
  const w = dom.window;
  const d = w.document;
  const $ = (s) => d.querySelector(s);
  const $$ = (s) => Array.from(d.querySelectorAll(s));
  const fire = (el, type) => el.dispatchEvent(new w.Event(type, { bubbles: true }));
  const preset = (n) => $(`[data-preset="${n}"]`).click();
  const setCtl = (id, v) => {
    $(id).value = v;
    fire($(id), "change");
  };
  const key = (k, extra = {}) => {
    const e = new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...extra });
    d.dispatchEvent(e);
    return e;
  };
  return { w, d, $, $$, fire, preset, setCtl, key, close: () => w.close() };
}

for (const S of SURFACES) {
  test(`${S.name}: DOM-derived values cannot inject markup (CodeQL #120/#121 class)`, async () => {
    const p = await open(S.file);
    const bad = '"><img src=x onerror=window.__pwned=1>';
    // data-* attributes, select values and free text are all DOM text that feeds state.
    const themeBtn = p.$('[data-ctl="theme"][data-val="dark"]');
    themeBtn.setAttribute("data-val", bad);
    themeBtn.click();
    assert.equal(p.$(".pl-app").getAttribute("data-theme"), "light", "bad theme value is ignored");

    const opt = p.d.createElement("option");
    opt.value = bad;
    p.$("#ctl-font").appendChild(opt);
    p.setCtl("#ctl-font", bad);
    assert.equal(p.$(".pl-app").getAttribute("data-font-mode"), "plex", "bad font value is ignored");

    const q = p.$('[data-filter-input="q"]');
    q.value = bad;
    p.fire(q, "input");
    p.$("[data-apply-filters]").click();
    assert.equal(p.$$("img[src=x]").length, 0, "free text is escaped, never parsed as HTML");
    assert.ok(p.$$(".pl-chip bdi").some((x) => x.textContent.includes("<img")), "payload is shown as literal text");
    assert.equal(p.w.__pwned, undefined);
    p.close();
  });

  test(`${S.name}: selection follows the filtered list`, async () => {
    const p = await open(S.file);
    p.preset("ar_light_1440");
    const first = p.$$("[data-select-id]")[0];
    first.click();
    const before = p.$(".pl-inspector .pl-subcode").textContent;
    // Filter to retired items only; the previously selected active product must not linger.
    const st = p.$('[data-filter-input="status"]');
    st.value = "retired";
    p.fire(st, "change");
    p.$("[data-apply-filters]").click();
    const rows = p.$$("[data-select-id]");
    assert.ok(rows.length > 0);
    const inspectorText = p.$(".pl-inspector .pl-subcode").textContent;
    assert.notEqual(inspectorText, before, "inspector moved off the filtered-out product");
    const rowSkus = rows.map((r) => r.closest("tr,article").textContent);
    assert.ok(rowSkus.some((t) => inspectorText.split("·")[0].trim() && t.includes(inspectorText.split("·")[0].trim())),
      "inspector product is one of the visible rows");
    p.close();
  });

  test(`${S.name}: D10/D10a navigation parity per role`, async () => {
    const p = await open(S.file);
    const nav = () => ({
      settings: !!p.$('a[href="#nav-settings"]'),
      accounting: !!p.$('a[href="#nav-accounting"]'),
    });
    for (const role of ["owner", "tenant_admin"]) {
      p.setCtl("#ctl-role", role);
      assert.deepEqual(nav(), { settings: true, accounting: true }, role);
    }
    for (const role of ["store_manager", "store_staff"]) {
      p.setCtl("#ctl-role", role);
      assert.deepEqual(nav(), { settings: true, accounting: false }, `${role}: Settings (/devices D10a) stays, only Accounting hides`);
    }
    p.close();
  });

  test(`${S.name}: busy override cannot be dismissed by scrim, Escape or row selection`, async () => {
    const p = await open(S.file);
    p.preset("mobile_sheet_390");
    p.setCtl("#ctl-state", "busy");
    assert.ok(p.$(".pl-inspector[data-override-sku]"), "busy override is open");
    const scrim = p.$(".pl-inspector-backdrop");
    assert.ok(scrim.disabled, "scrim is disabled while in flight");
    scrim.removeAttribute("disabled"); // prove the handler guard, not just the attribute
    scrim.click();
    assert.ok(p.$(".pl-inspector[data-override-sku]"), "scrim click is ignored");
    p.key("Escape");
    assert.ok(p.$(".pl-inspector[data-override-sku]"), "Escape is ignored");
    assert.ok(p.$$("[data-select-id]").every((b) => b.disabled), "row Inspect buttons are locked");

    // Not locked where no editable Save exists: store_staff may dismiss.
    p.setCtl("#ctl-role", "store_staff");
    p.$(".pl-inspector-backdrop").click();
    assert.equal(p.$(".pl-inspector"), null, "no in-flight lock for a read-only role");
    p.close();
  });

  test(`${S.name}: Escape still closes a non-busy overlay inspector`, async () => {
    const p = await open(S.file);
    p.preset("mobile_sheet_390");
    assert.ok(p.$(".pl-inspector"));
    p.key("Escape");
    assert.equal(p.$(".pl-inspector"), null);
    p.close();
  });

  test(`${S.name}: conflict reload preserves the override draft`, async () => {
    const p = await open(S.file);
    p.preset("conflict_409");
    const avail = p.$('[data-ov-radio="available"]');
    avail.checked = true;
    p.fire(avail, "change");
    const tax = p.$("[data-ov-tax]");
    tax.value = "exempt";
    p.fire(tax, "change");
    p.$("[data-reload-override]").click();
    assert.equal(p.$('[data-ov-radio="available"]').checked, true, "availability choice kept");
    assert.equal(p.$("[data-ov-tax]").value, "exempt", "tax choice kept");
    p.close();
  });

  test(`${S.name}: keyboard focus moves into overlays and stays on the radio group`, async () => {
    const p = await open(S.file);
    p.$('[data-ctl="width"][data-val="768"]').click();
    p.$$("[data-select-id]")[1].click();
    assert.ok(p.$(".pl-inspector").contains(p.d.activeElement), "768 Inspect focuses inside the modal inspector");
    p.key("Escape");
    p.$('[data-open-inspector="1"]').click();
    assert.ok(p.$(".pl-inspector").contains(p.d.activeElement), "Show inspector focuses inside, not the scrim");

    p.preset("store_override");
    p.$('[data-ctl="width"][data-val="1440"]').click();
    const unavailable = p.$('[data-ov-radio="unavailable"]');
    unavailable.checked = true;
    p.fire(unavailable, "change");
    assert.equal(p.d.activeElement, p.$('[data-ov-radio="unavailable"]'), "replacement radio keeps focus");

    p.$('[data-ctl="width"][data-val="390"]').click();
    p.$(".pl-menu-toggle").click();
    assert.ok(p.$(".pl-sidebar").contains(p.d.activeElement), "compact nav opens with focus inside");
    p.close();
  });

  test(`${S.name}: 4-Up Matrix keeps focus inside the preview the user acted in`, async () => {
    const p = await open(S.file);
    p.preset("matrix");
    p.setCtl("#ctl-state", "override");
    const cards = p.$$(".lab-matrix-stage > .viewport-frame");
    assert.equal(cards.length, 4);
    assert.equal(p.$("#viewport-frame").children.length, 0, "no stale hidden single preview is left in the DOM");
    const card = p.$$(".lab-matrix-stage > .viewport-frame")[2];
    const nsBefore = card.querySelector(".pl-app").getAttribute("data-ns");
    const radio = card.querySelector('[data-ov-radio="unavailable"]');
    radio.checked = true;
    p.fire(radio, "change");
    const active = p.d.activeElement;
    assert.equal(active.getAttribute("data-ov-radio"), "unavailable");
    assert.equal(active.closest(".pl-app").getAttribute("data-ns"), nsBefore, "focus stays in the originating card");
    p.close();
  });

  test(`${S.name}: Tab trap ignores hidden controls and recovers focus from outside`, async () => {
    const p = await open(S.file);
    p.preset("mobile_sheet_390");
    const dlg = p.$(".pl-inspector[role=dialog]");
    const ghost = p.d.createElement("button");
    ghost.textContent = "ghost";
    ghost.setAttribute("data-test-hidden", "1");
    dlg.appendChild(ghost);
    const visible = Array.from(dlg.querySelectorAll("a[href], button:not([disabled]), input:not([disabled]), select:not([disabled])")).filter((e) => e !== ghost);
    visible[visible.length - 1].focus();
    const e = p.key("Tab");
    assert.ok(e.defaultPrevented, "wraps from the last visible control");
    assert.equal(p.d.activeElement, visible[0], "wraps to the first visible control, never to the hidden one");

    p.$("#ctl-role").focus(); // outside the modal
    const e2 = p.key("Tab");
    assert.ok(e2.defaultPrevented);
    assert.ok(dlg.contains(p.d.activeElement), "focus recovered into the dialog");
    p.close();
  });

  test(`${S.name}: stale scope banner offers its recovery action`, async () => {
    const p = await open(S.file);
    p.setCtl("#ctl-state", "stale");
    const btn = p.$(".pl-banner [data-reset-ready]");
    assert.ok(btn, "refresh action present");
    assert.ok(btn.textContent.trim().length > 0);
    btn.click();
    assert.ok(p.$$("[data-select-id]").length > 0, "ready fixture view restored");
    assert.equal(p.$(".pl-banner--warning"), null);
    p.close();
  });

  test(`${S.name}: confirmed override removal is reflected in row and inspector`, async () => {
    const p = await open(S.file);
    p.preset("store_override");
    p.setCtl("#ctl-state", "ready");
    p.$(`[data-open-override]`).click();
    const sku = p.$(".pl-inspector[data-override-sku]").getAttribute("data-override-sku");
    const row = () => p.$$("tr").find((r) => r.textContent.includes(sku));
    if (!p.$("[data-retire-start]")) {
      // pick a product that carries an override
      p.$$("[data-select-id]").find((b) => b.closest("tr").querySelector(".pl-override-note")).click();
      p.$("[data-open-override]").click();
    }
    const target = p.$(".pl-inspector[data-override-sku]").getAttribute("data-override-sku");
    assert.ok(p.$("[data-retire-start]"), "override exists before removal");
    p.$("[data-retire-start]").click();
    p.$("[data-retire-confirm]").click();
    const r = p.$$("tr").find((x) => x.textContent.includes(target));
    assert.equal(r.querySelector(".pl-override-note"), null, "row no longer marked as store-specific");
    p.$("[data-open-override]").click();
    assert.equal(p.$("[data-retire-start]"), null, "removal is not offered again");
    assert.ok(row);
    p.close();
  });
}

test("owner-review: non-visual tabs hide the visual controls and a retained matrix", async () => {
  const p = await open("rt1706-products-owner-review.html");
  p.preset("matrix");
  assert.equal(p.$$(".lab-matrix-stage > .viewport-frame[data-width='1280']").length, 4);
  p.$('.lab-tab[data-tab="delta"]').click();
  assert.equal(p.$("#visual-controls").hidden, true);
  assert.equal(p.$("#visual-presets").hidden, true);
  assert.match(CSS, /\.lab-shell \[hidden\]\s*\{\s*display:\s*none;/, "[hidden] beats author display:flex/grid");
  p.$('.lab-tab[data-tab="visual"]').click();
  p.$("#ctl-matrix").click(); // matrix off
  assert.equal(p.$("#lab-matrix").hidden, true);
  p.close();
});

test("css: each matrix card is a real 1280px layout, scaled rather than squeezed", () => {
  assert.match(CSS, /\.lab-matrix-stage > \.viewport-frame\[data-width\]\s*\{[^}]*width:\s*1280px;[^}]*max-width:\s*none;[^}]*transform-origin:\s*top left;/s);
});

test("css: closing the 1280 inspector releases its column (specificity)", () => {
  const i1280 = CSS.indexOf('.pl-app[data-width="1280"] .pl-split {');
  const iNone = CSS.indexOf(".pl-app[data-width] .pl-split.is-no-inspector {");
  assert.ok(i1280 > 0 && iNone > i1280, "release rule exists and comes after the 1280 rule");
  // [data-width]=(0,1,0) .pl-app,.pl-split,.is-no-inspector => (0,4,0) > (0,3,0)
});

test("css: overlay inspector and scrim share the app shell as containing block", () => {
  assert.match(CSS, /\.pl-app\.is-overlay-inspector \.pl-split\s*\{[^}]*position:\s*static;/s);
  for (const sel of [".pl-main-wrap", ".pl-workspace", ".pl-work-surface"]) {
    const m = CSS.match(new RegExp(`^${sel.replace(".", "\\.")}\\s*\\{[^}]*\\}`, "m"));
    assert.ok(m, sel);
    assert.doesNotMatch(m[0], /position:\s*(relative|absolute|fixed|sticky)|transform:/, `${sel} must not become the containing block`);
  }
});

test("css: sidebar focus ring keeps the approved colour in light and dark", () => {
  assert.match(CSS, /\.pl-app \.pl-sidebar \.pl-nav__item:focus-visible\s*\{\s*outline:\s*2px solid var\(--pl-sidebar-focus\);/);
  // generic rule is (0,3,0); the sidebar rule is (0,4,0)
  assert.match(CSS, /\.pl-app :is\(button, a, input, select, \[tabindex\]\):focus-visible/);
});

test("css: request reference keeps the 13px label floor, 12px only for the LTR value", () => {
  assert.match(CSS, /\.pl-banner__ref\s*\{[^}]*font-size:\s*0\.8125rem;/s);
  assert.match(CSS, /\.pl-banner__ref bdi\s*\{[^}]*font-family:\s*var\(--pl-font-mono\);[^}]*font-size:\s*0\.75rem;/s);
});

test("parity: both surfaces carry identical shared CSS, fixtures and page script", () => {
  const review = read("rt1706-products-owner-review.html");
  const board = read("products-baseline-board.html");
  const css = review.match(/<style id="embedded-products-baseline-css">\n([\s\S]*?)<\/style>/)[1];
  assert.equal(css.trimEnd(), CSS.trimEnd(), "embedded CSS == products-baseline.css");
  const fx = review.match(/<script id="embedded-products-fixtures-js">\n([\s\S]*?)<\/script>/)[1];
  assert.equal(fx.trimEnd(), FIXTURES.trimEnd(), "embedded fixtures == products-fixtures.js");
  const norm = (s) => s.split("\n").map((l) => l.trimEnd()).filter(Boolean).join("\n");
  const boardJs = board.match(/<script>\n([\s\S]*?)<\/script>/)[1];
  let reviewJs = review.match(/<script>\n([\s\S]*?)<\/script>/)[1];
  const a = reviewJs.indexOf('document.querySelectorAll(".lab-tab")');
  const b = reviewJs.indexOf("code-js-viewer");
  const bEnd = reviewJs.indexOf("\n", b);
  reviewJs = reviewJs.slice(0, a) + reviewJs.slice(bEnd + 1);
  assert.equal(norm(reviewJs), norm(boardJs), "page script identical apart from the review-only tab/code-viewer wiring");
});

test("reference integrity: checksums, embeds and inventory match the checkout", () => {
  const refDir = path.join(ROOT, "reference-v0.1");
  const lines = fs.readFileSync(path.join(refDir, "CHECKSUMS.sha256"), "utf8").split("\n").filter((l) => l && !l.startsWith("#"));
  assert.equal(lines.length, 2);
  for (const l of lines) assert.match(l, /^[0-9a-f]{64} {2}[\w.-]+$/, "record ends at the filename (sha256sum -c compatible)");
  const md = fs.readFileSync(path.join(refDir, "extracted", "DESIGN-REFERENCE.md"), "utf8");
  for (const m of md.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
    assert.ok(fs.existsSync(path.join(refDir, "extracted", m[1])), `embedded image exists: ${m[1]}`);
  }
  const readme = read("README.md");
  assert.doesNotMatch(readme, /9 workshop `\.png` mockups\)/);
  assert.match(readme, /not committed/i);
});
