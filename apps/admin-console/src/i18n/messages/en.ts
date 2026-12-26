/**
 * The English catalog (the second locale). Every module is typed against its
 * Arabic counterpart, and the whole is typed against the Arabic key set, so a
 * missing English string is a compile error.
 */
import type { ar } from "./ar";
import { aiManagerCatalog } from "./en/aiManagerCatalog";
import { aiManagerOps } from "./en/aiManagerOps";
import { aiManagerSales } from "./en/aiManagerSales";
import { aiManagerShift } from "./en/aiManagerShift";
import { aiManagerStock } from "./en/aiManagerStock";
import { aiPlan } from "./en/aiPlan";
import { alerts } from "./en/alerts";
import { askAnywhere } from "./en/askAnywhere";
import { askRating } from "./en/askRating";
import { audit } from "./en/audit";
import { auth } from "./en/auth";
import { booksCutover } from "./en/booksCutover";
import { branding } from "./en/branding";
import { brands } from "./en/brands";
import { briefing } from "./en/briefing";
import { cashDifferences } from "./en/cashDifferences";
import { cashPolicy } from "./en/cashPolicy";
import { cashierExceptions } from "./en/cashierExceptions";
import { catalog } from "./en/catalog";
import { catalogImport } from "./en/catalogImport";
import { categories } from "./en/categories";
import { common } from "./en/common";
import { counts } from "./en/counts";
import { dayClose } from "./en/dayClose";
import { devices } from "./en/devices";
import { downloadPos } from "./en/downloadPos";
import { erp } from "./en/erp";
import { forceActions } from "./en/forceActions";
import { inventory } from "./en/inventory";
import { lostDemand } from "./en/lostDemand";
import { metrics } from "./en/metrics";
import { money } from "./en/money";
import { notSelling } from "./en/notSelling";
import { offers } from "./en/offers";
import { operators } from "./en/operators";
import { overview } from "./en/overview";
import { platform } from "./en/platform";
import { posPilot } from "./en/posPilot";
import { postingHealth } from "./en/postingHealth";
import { postingRepair } from "./en/postingRepair";
import { productRecon } from "./en/productRecon";
import { purchaseOrders } from "./en/purchaseOrders";
import { purchasing } from "./en/purchasing";
import { redistribution } from "./en/redistribution";
import { reorder } from "./en/reorder";
import { saleQuarantine } from "./en/saleQuarantine";
import { saleSync } from "./en/saleSync";
import { sales } from "./en/sales";
import { salesByStore } from "./en/salesByStore";
import { salesDaily } from "./en/salesDaily";
import { search } from "./en/search";
import { settings } from "./en/settings";
import { shell } from "./en/shell";
import { shift } from "./en/shift";
import { stock } from "./en/stock";
import { stockWhy } from "./en/stockWhy";
import { storeDeletion } from "./en/storeDeletion";
import { tenants } from "./en/tenants";
import { trackedSelling } from "./en/trackedSelling";
import { tracking } from "./en/tracking";
import { transfers } from "./en/transfers";
import { vatSetting } from "./en/vatSetting";
import { vouchers } from "./en/vouchers";
import type { MessagesOf } from "./types";

export const EN_MODULES = {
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

export const en: MessagesOf<typeof ar> = {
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
