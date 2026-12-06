import type { shell as ar } from "../ar/shell";
import type { MessagesOf } from "../types";

export const shell: MessagesOf<typeof ar> = {
  "shell.nav.label": "Primary",
  "shell.sidebar.label": "Scope and navigation",
  "shell.status.title": "System status",
  "shell.status.refresh": "Check again",
  "shell.status.loading": "Checking…",
  "shell.status.readFailed": "The status could not be read. Nothing is confirmed.",
  "shell.status.asOf": "As of {time}",
  "shell.status.stale": "Snapshot is {age} old. Check again to update.",
  "shell.status.component.server": "Server",
  "shell.status.component.saleSync": "Sale sync",
  "shell.status.component.erpConnector": "ERP connector",
  // RT-1552: the optional shipment-Transfer component (RT-1516).
  "shell.status.component.shipmentTransfers": "Stock transfers",
  "shell.status.state.ok": "OK",
  "shell.status.state.degraded": "Degraded",
  "shell.status.state.down": "Down",
  "shell.status.state.unknown": "Unknown",
  "shell.status.reason.answered": "Answering",
  "shell.status.reason.keeping_up": "Keeping up",
  "shell.status.reason.queue_behind": "Queue is behind",
  "shell.status.reason.needs_repair": "Sales need repair",
  "shell.status.reason.queue_stalled": "Queue has stalled",
  "shell.status.reason.check_timed_out": "Check timed out",
  "shell.status.reason.heartbeat_fresh": "Heartbeat is recent",
  "shell.status.reason.erp_unreachable_reported": "Connector reports ERP unreachable",
  "shell.status.reason.some_instances_stale": "Some instances are silent",
  "shell.status.reason.heartbeat_stale": "Heartbeat is stale",
  "shell.status.reason.not_configured": "Not configured",
  "shell.status.reason.all_disabled": "All instances disabled",
  "shell.status.reason.never_seen": "No heartbeat yet",
  // RT-1552: `keeping_up` and `check_timed_out` above are shared with the sale-sync reasons.
  "shell.status.reason.transfers_delayed": "Transfers are delayed",
  "shell.status.reason.postings_stuck": "Transfer postings are stuck",
  "shell.status.reason.postings_need_attention": "Transfer postings need attention",
  // RT-1552: the one count line of a degraded transfers row. The threshold is the tenant's, in days.
  "shell.status.fact.days": { one: "{count} day", other: "{count} days" },
  "shell.status.fact.transfers_delayed": "In transit longer than {threshold}: {count}",
  "shell.status.fact.postings_stuck": "Postings waiting too long: {count}",
  "shell.status.fact.postings_need_attention": "To review: {count}",
  "shell.nav.overview": "Overview",
  // RT-1291: the labels of the first two nav groups (they replace the one unheaded group of
  // RT-995 D-V9), shown in the sidebar and in the list band of each page.
  "shell.nav.section.daily": "Daily",
  "shell.nav.section.stock": "Stock and items",
  "shell.nav.section.management": "Management",
  "shell.nav.section.platform": "Platform",
  // RT-1708 phase 1: the seven areas of DESIGN.md §13.5 (sidebar headings). The page bands keep the
  // older `shell.nav.section.*` names until their screens migrate (phases 2 to 5). UX-12 review pending.
  "shell.nav.area.home": "Home",
  "shell.nav.area.sales": "Sales",
  "shell.nav.area.items": "Items",
  "shell.nav.area.stock": "Inventory",
  "shell.nav.area.reports": "Reports",
  "shell.nav.area.accounting": "Accounting",
  "shell.nav.area.settings": "Settings",
  "shell.nav.tenants": "Tenants",
  "shell.nav.stores": "Stores",
  "shell.nav.operators": "Operators",
  "shell.nav.audit": "Audit",
  "shell.nav.stockDiscrepancies": "Stock discrepancies",
  "shell.nav.shiftCloses": "Shift closes",
  "shell.nav.unknownItems": "Unknown items",
  "shell.skipToContent": "Skip to content",
  "shell.signOut": "Sign out",
  "shell.menu": "Menu",

  "shell.overview.title": "Overview",
  "shell.overview.scope": "{tenant} · {store}",

  "shell.scope.menuGroup": "STORE · {tenant}",
  "shell.scope.allStores": "All stores",
  // RT-1726: a store-limited member with no active store is looking at their granted stores only.
  "shell.scope.myStores": "My stores",
  "shell.scope.myStoresCount": "My stores · {n}",
  "shell.scope.loading": "Loading stores…",
  "shell.scope.loadFailed": "Couldn't load stores.",
  "shell.scope.noStores": "No stores you can open in this tenant.",
  "shell.scope.announce": "Now working in {tenant}, {store}.",
  "shell.scope.in": " in ",

  "shell.navigator.open": "Go to a page or store",
  "shell.navigator.title": "Go to",
  "shell.navigator.input": "Page or store name",
  "shell.navigator.pages": "Pages",
  "shell.navigator.stores": "Stores",
  "shell.navigator.current": "(current)",
  "shell.navigator.empty": "No page or store matches “{query}”.",
  "shell.userMenu.prefs": "Preferences",
  "shell.userMenu.account": "My account",

  "shell.gate.title": "Select your context",
  "shell.gate.sub": "Choose a tenant to continue.",
  "shell.gate.searchPlaceholder": "Search tenants…",
  "shell.gate.searchLabel": "Search tenants",
  "shell.gate.listLabel": "Available tenants",

  "shell.mismatch.label": "Scope",
  "shell.mismatch.message":
    "This link is for a different store. You are working in {store}, and your scope was not changed.",
  "shell.mismatch.switch": "Switch to this store",
  "shell.mismatch.stay": "Stay in {store}",
  "shell.access.limited.title": "Your account is limited",
  "shell.access.limited.message":
    "This workspace is limited until it is activated. You can set up your catalog, stores and team now; connecting a POS and posting sales to ERP start after activation.",
  "shell.access.limited.requested":
    "Activation has been requested and is in progress. You can keep setting up your catalog, stores and team; connecting a POS and posting sales to ERP start once it finishes.",

  "shell.leave.title": "Leave without saving?",
  "shell.leave.desc": "This page has changes that are not saved. If you leave, they are lost.",
  "shell.leave.stay": "Stay on this page",
  "shell.leave.discard": "Discard changes",

  "components.banner.requestRef": "request_id: {id}",
  "components.readingNote.summary": "How to read this page",
  "components.list.loading": "Loading {label}…",
  "components.list.loadingDefault": "items",
  "components.confirmDelete.label": "Confirm: {action}",
  "components.confirmDelete.prompt": "{action} {name}? It can be restored by an administrator.",
  "components.errorSummary.title": {
    one: "{count} problem needs fixing",
    other: "{count} problems need fixing",
  },

  "platform.label": "Platform",
  "platform.nav.label": "Platform",
  "platform.nav.tenants": "Organizations",
  // RT-1329: the POS pilot release activation and tenant allowlist page.
  "platform.nav.posPilot": "POS pilot",
  "platform.tenants.emptyTitle": "No organizations",
  "platform.tenants.emptyBody": "There are no organizations on the platform to show yet.",
  "platform.noAccess.title": "Not available",
  "platform.noAccess.body": "This page isn't available for your account.",
  "platform.noAccess.home": "Back to home",

  // RT-1612 (D10): shared no-access state for system-plumbing routes (/audit, /stock-discrepancies).
  "shell.systemNoAccess.title": "You can't open this page",
  "shell.systemNoAccess.body":
    "Only the owner or an organization administrator can open this page.",
};
