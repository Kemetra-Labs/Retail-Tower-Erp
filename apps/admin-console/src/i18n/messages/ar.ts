import { aiManagerCatalog } from "./ar/aiManagerCatalog";
import { aiManagerOps } from "./ar/aiManagerOps";
/**
 * The Arabic catalog: the authoritative key set (RT-266 plan §3.2). One flat
 * object of dotted keys, assembled from per-surface modules so surfaces don't
 * collide in one file. Keys are namespaced by surface (`shell.nav.stores`),
 * never by English text. tests/unit/i18n-catalog.test.ts fails on a key
 * defined by two modules.
 */
import { aiManagerSales } from "./ar/aiManagerSales";
import { aiManagerShift } from "./ar/aiManagerShift";
import { aiManagerStock } from "./ar/aiManagerStock";
import { aiPlan } from "./ar/aiPlan";
import { alerts } from "./ar/alerts";
import { askAnywhere } from "./ar/askAnywhere";
import { askRating } from "./ar/askRating";
import { audit } from "./ar/audit";
import { auth } from "./ar/auth";
import { booksCutover } from "./ar/booksCutover";
import { branding } from "./ar/branding";
import { brands } from "./ar/brands";
import { briefing } from "./ar/briefing";
import { cashDifferences } from "./ar/cashDifferences";
import { cashPolicy } from "./ar/cashPolicy";
import { cashierExceptions } from "./ar/cashierExceptions";
import { catalog } from "./ar/catalog";
import { catalogImport } from "./ar/catalogImport";
import { categories } from "./ar/categories";
import { common } from "./ar/common";
import { counts } from "./ar/counts";
import { dayClose } from "./ar/dayClose";
import { devices } from "./ar/devices";
import { downloadPos } from "./ar/downloadPos";
import { erp } from "./ar/erp";
import { forceActions } from "./ar/forceActions";
import { inventory } from "./ar/inventory";
import { lostDemand } from "./ar/lostDemand";
import { metrics } from "./ar/metrics";
import { money } from "./ar/money";
import { notSelling } from "./ar/notSelling";
import { offers } from "./ar/offers";
import { operators } from "./ar/operators";
import { overview } from "./ar/overview";
import { platform } from "./ar/platform";
import { posPilot } from "./ar/posPilot";
import { postingHealth } from "./ar/postingHealth";
import { postingRepair } from "./ar/postingRepair";
import { productRecon } from "./ar/productRecon";
import { purchaseOrders } from "./ar/purchaseOrders";
import { purchasing } from "./ar/purchasing";
import { redistribution } from "./ar/redistribution";
import { reorder } from "./ar/reorder";
import { saleQuarantine } from "./ar/saleQuarantine";
import { saleSync } from "./ar/saleSync";
import { sales } from "./ar/sales";
import { salesByStore } from "./ar/salesByStore";
import { salesDaily } from "./ar/salesDaily";
import { search } from "./ar/search";
import { settings } from "./ar/settings";
import { shell } from "./ar/shell";
import { shift } from "./ar/shift";
import { stock } from "./ar/stock";
import { stockWhy } from "./ar/stockWhy";
import { storeDeletion } from "./ar/storeDeletion";
import { tenants } from "./ar/tenants";
import { trackedSelling } from "./ar/trackedSelling";
import { tracking } from "./ar/tracking";
import { transfers } from "./ar/transfers";
import { vatSetting } from "./ar/vatSetting";
import { vouchers } from "./ar/vouchers";

export const AR_MODULES = {
  common,
  shell,
  platform,
  auth,
  tenants,
  operators,
  audit,
  stock,
  shift,
  money,
  overview,
  erp,
  productRecon,
  devices,
  forceActions,
  storeDeletion,
  downloadPos,
  posPilot,
  sales,
  saleSync,
  saleQuarantine,
  postingRepair,
  postingHealth,
  cashPolicy,
  inventory,
  counts,
  transfers,
  purchaseOrders,
  purchasing,
  redistribution,
  aiPlan,
  aiManagerSales,
  aiManagerCatalog,
  aiManagerOps,
  aiManagerShift,
  aiManagerStock,
  branding,
  askAnywhere,
  askRating,
  briefing,
  catalog,
  catalogImport,
  metrics,
  salesDaily,
  salesByStore,
  alerts,
  search,
  tracking,
  trackedSelling,
  vatSetting,
  booksCutover,
  vouchers,
  brands,
  categories,
  offers,
  settings,
  lostDemand,
  cashDifferences,
  dayClose,
  cashierExceptions,
  reorder,
  notSelling,
  stockWhy,
};

export const ar = {
  ...common,
  ...shell,
  ...platform,
  ...auth,
  ...tenants,
  ...operators,
  ...audit,
  ...stock,
  ...shift,
  ...money,
  ...overview,
  ...erp,
  ...productRecon,
  ...devices,
  ...forceActions,
  ...storeDeletion,
  ...downloadPos,
  ...posPilot,
  ...sales,
  ...saleSync,
  ...saleQuarantine,
  ...postingRepair,
  ...postingHealth,
  ...cashPolicy,
  ...inventory,
  ...counts,
  ...transfers,
  ...purchaseOrders,
  ...purchasing,
  ...redistribution,
  ...aiPlan,
  ...aiManagerSales,
  ...aiManagerCatalog,
  ...aiManagerOps,
  ...aiManagerShift,
  ...aiManagerStock,
  ...branding,
  ...askAnywhere,
  ...askRating,
  ...briefing,
  ...catalog,
  ...catalogImport,
  ...metrics,
  ...salesDaily,
  ...salesByStore,
  ...alerts,
  ...search,
  ...tracking,
  ...trackedSelling,
  ...vatSetting,
  ...booksCutover,
  ...vouchers,
  ...brands,
  ...categories,
  ...offers,
  ...settings,
  ...lostDemand,
  ...cashDifferences,
  ...dayClose,
  ...cashierExceptions,
  ...reorder,
  ...notSelling,
  ...stockWhy,
};
