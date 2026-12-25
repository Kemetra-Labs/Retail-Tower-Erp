import { type Locale, useLocale } from "@/i18n";
import type { StepId, StepNote, StepState } from "./setupLogic";

/**
 * RTV-151 the setup checklist's own copy. Glossary as `copy.ts`; Latin digits in both languages.
 * It says what was checked and nothing more: no step claims the shop is ready to open.
 */
interface NoteFill {
  names: string;
  n: number;
}

export interface SetupListCopy {
  lead: string;
  refresh: string;
  needed: string;
  optional: string;
  done: (done: number, all: number) => string;
  unchecked: (n: number) => string;
  checking: string;
  next: string;
  noneLeft: string;
  state: Record<StepState, string>;
  title: Record<StepId, string>;
  /** Why the step matters, under its title when its note adds nothing. */
  why: Record<StepId, string>;
  note: Record<
    Exclude<StepNote, "loading" | "done" | "todo" | "optional">,
    (f: NoteFill) => string
  >;
  go: Record<Exclude<StepId, "activation">, string>;
  listSep: string;
}

const en: SetupListCopy = {
  lead: "Worked out from this organization's own data each time you open it. Nothing here needs ticking off.",
  refresh: "Check again",
  needed: "Before the first sale",
  optional: "Good to have",
  done: (done, all) => `Done: ${done} of ${all}`,
  unchecked: (n) => `Not checked here: ${n}`,
  checking: "Checking…",
  next: "Next step",
  noneLeft:
    "None of the steps checked here is left for you. This is a setup list, not a full opening check.",
  state: {
    loading: "Checking…",
    done: "Done",
    todo: "To do",
    optional: "Optional",
    unchecked: "Not checked here",
  },
  title: {
    activation: "Account activated",
    store: "Add a store",
    timezone: "Set each store's time zone",
    vat: "Choose the VAT setting",
    warehouse: "Link each store to its ERPNext warehouse",
    products: "Add products",
    prices: "Set prices",
    items: "Link products to ERPNext Items",
    till: "Pair a till",
    team: "Invite your team",
    cash: "Set the shift variance policy",
    writeOffs: "Set write-off approval",
    logo: "Add your logo",
  },
  why: {
    activation: "Retail Tower has activated this organization.",
    store: "Sales, stock and tills all belong to a store.",
    timezone: "Each sale is dated in its store's own time zone.",
    vat: "The VAT choice is set and the accounting system applied it.",
    warehouse: "Stock and sales reach the books through this link.",
    products: "Tills sell only what is in the catalog.",
    prices: "A till cannot sell a product that has no price.",
    items: "Sales reach the books only for linked products.",
    till: "At least one till is needed to sell.",
    team: "Give managers and staff their own access.",
    cash: "How much a shift's cash may differ from the expected amount.",
    writeOffs: "When a stock write-off needs a second person.",
    logo: "It shows on till screens and on the printed receipt.",
  },
  note: {
    failed: () => "This could not be read now, so it is not counted as done. Check again.",
    limited: () =>
      "Your access covers some stores only. Someone with access to all stores can check this.",
    activationWait: () =>
      "Retail Tower activates the account. Until then, till pairing and posting to the books stay off.",
    activationAsked: () =>
      "Activation was requested and Retail Tower is reviewing it. Till pairing and posting stay off until then.",
    activationFirst: () => "A till can be paired once Retail Tower activates the account.",
    storeFirst: () => "Add a store first.",
    zoneUtc: (f) => `Still on UTC, the starting value: ${f.names}.`,
    zoneUnknown: () => "A store's time zone did not come with its data.",
    vatOff: () =>
      "Set to not registered, which is also the starting value. If the shop is VAT registered, the owner turns it on.",
    vatNoErp: () => "The choice is saved. It is applied once ERPNext is set up for this shop.",
    vatPending: () => "The choice is saved and waits for ERPNext to apply it.",
    vatFailed: () => "The choice is saved, but ERPNext could not apply it. See Tax.",
    warehouseMissing: (f) => `Not linked yet: ${f.names}.`,
    productsFirst: () => "Add products first.",
    pricesNone: () =>
      "No product read here has a price. Retail Tower loads a new shop's first prices; after that you change them in Products.",
    pricesMissing: (f) => `Products without a price among those read here: ${f.n}.`,
    pricesPartly: (f) =>
      `The first ${f.n} products have a price. The rest of the catalog was not read.`,
    itemsLeft: (f) => `Products not linked yet: ${f.n}.`,
  },
  go: {
    store: "Open Stores",
    timezone: "Set the time zone",
    vat: "Open Tax",
    warehouse: "Open Links",
    products: "Import products",
    prices: "Open Products",
    items: "Open Item setup",
    till: "Open Pairing codes",
    team: "Open Team",
    cash: "Open Shift variance policy",
    writeOffs: "Open Write-off approval",
    logo: "Open Brand",
  },
  listSep: ", ",
};

const ar: SetupListCopy = {
  lead: "تُحسب هذه القائمة من بيانات المؤسسة نفسها كلما فتحتها، فلا تحتاج إلى وضع علامة على أي خطوة.",
  refresh: "تحقق من جديد",
  needed: "قبل أول عملية بيع",
  optional: "خطوات مفيدة",
  done: (done, all) => `تم: ${done} من ${all}`,
  unchecked: (n) => `لم يُتحقق منه هنا: ${n}`,
  checking: "جارٍ التحقق…",
  next: "الخطوة التالية",
  noneLeft:
    "لم تبقَ عليك خطوة من الخطوات التي جرى التحقق منها هنا. هذه قائمة تجهيز، وليست فحصًا كاملًا قبل الافتتاح.",
  state: {
    loading: "جارٍ التحقق…",
    done: "تم",
    todo: "مطلوب",
    optional: "اختياري",
    unchecked: "لم يُتحقق منه هنا",
  },
  title: {
    activation: "تفعيل الحساب",
    store: "إضافة متجر",
    timezone: "ضبط المنطقة الزمنية لكل متجر",
    vat: "اختيار إعداد ضريبة القيمة المضافة",
    warehouse: "ربط كل متجر بمستودعه في ERPNext",
    products: "إضافة الأصناف",
    prices: "تحديد الأسعار",
    items: "ربط المنتجات بأصناف ERPNext",
    till: "ربط نقطة بيع",
    team: "دعوة الفريق",
    cash: "تحديد سياسة فرق الوردية",
    writeOffs: "تحديد الموافقة على الشطب",
    logo: "إضافة الشعار",
  },
  why: {
    activation: "فعّل Retail Tower هذه المؤسسة.",
    store: "المبيعات والمخزون ونقاط البيع كلها تتبع متجرًا.",
    timezone: "يُسجَّل تاريخ كل عملية بيع بالمنطقة الزمنية لمتجرها.",
    vat: "اختير إعداد الضريبة وطبّقه النظام المحاسبي.",
    warehouse: "يصل المخزون والمبيعات إلى الحسابات عبر هذا الربط.",
    products: "لا تبيع نقاط البيع إلا ما هو موجود في الكتالوج.",
    prices: "لا يمكن لنقطة البيع بيع صنف بلا سعر.",
    items: "لا تصل المبيعات إلى الحسابات إلا للمنتجات المربوطة.",
    till: "يحتاج البيع إلى نقطة بيع واحدة على الأقل.",
    team: "امنح المديرين والموظفين حسابات خاصة بهم.",
    cash: "كم يمكن أن يختلف نقد الوردية عن المبلغ المتوقع.",
    writeOffs: "متى يحتاج شطب المخزون إلى موافقة شخص ثانٍ.",
    logo: "يظهر على شاشات نقطة البيع وعلى الإيصال المطبوع.",
  },
  note: {
    failed: () => "تعذّرت قراءة هذه الخطوة الآن، لذلك لا تُحسب ضمن ما تم. تحقق من جديد.",
    limited: () =>
      "صلاحيتك تشمل بعض المتاجر فقط. يمكن لمن يصل إلى كل المتاجر التحقق من هذه الخطوة.",
    activationWait: () =>
      "يتولى Retail Tower تفعيل الحساب. حتى ذلك الحين يظل ربط نقاط البيع والترحيل إلى الحسابات متوقفين.",
    activationAsked: () =>
      "طُلب التفعيل ويراجعه Retail Tower. حتى ذلك الحين يظل ربط نقاط البيع والترحيل إلى الحسابات متوقفين.",
    activationFirst: () => "يمكن ربط نقطة بيع بعد أن يفعّل Retail Tower الحساب.",
    storeFirst: () => "أضف متجرًا أولًا.",
    zoneUtc: (f) => `ما زالت على UTC، وهي القيمة الابتدائية: ${f.names}.`,
    zoneUnknown: () => "لم تصل المنطقة الزمنية لأحد المتاجر مع بياناته.",
    vatOff: () =>
      "الإعداد الحالي «غير مسجّلة»، وهو أيضًا القيمة الابتدائية. إذا كانت المؤسسة مسجّلة في الضريبة، يفعّله المالك.",
    vatNoErp: () => "حُفظ الاختيار، ويُطبَّق بعد تجهيز ERPNext لهذه المؤسسة.",
    vatPending: () => "حُفظ الاختيار، وينتظر أن يطبّقه ERPNext.",
    vatFailed: () => "حُفظ الاختيار، لكن تعذّر على ERPNext تطبيقه. راجع قسم الضريبة.",
    warehouseMissing: (f) => `لم تُربط بعد: ${f.names}.`,
    productsFirst: () => "أضف الأصناف إلى الكتالوج أولًا.",
    pricesNone: () =>
      "لا يوجد سعر لأي صنف قُرئ هنا. يحمّل Retail Tower الأسعار الأولى للمؤسسة الجديدة، وبعدها تغيّرها من قسم الأصناف.",
    pricesMissing: (f) => `الأصناف بلا سعر ضمن ما قُرئ هنا: ${f.n}.`,
    pricesPartly: (f) => `لأول الأصناف في الكتالوج (العدد: ${f.n}) أسعار، ولم يُقرأ الباقي.`,
    itemsLeft: (f) => `المنتجات غير المربوطة بعد: ${f.n}.`,
  },
  go: {
    store: "فتح المتاجر",
    timezone: "ضبط المنطقة الزمنية",
    vat: "فتح الضريبة",
    warehouse: "فتح الروابط",
    products: "استيراد الأصناف",
    prices: "فتح الأصناف",
    items: "فتح تجهيز الأصناف",
    till: "فتح رموز الربط",
    team: "فتح الفريق",
    cash: "فتح سياسة فرق الوردية",
    writeOffs: "فتح الموافقة على الشطب",
    logo: "فتح هوية المؤسسة",
  },
  listSep: "، ",
};

export function setupListCopyFor(locale: Locale): SetupListCopy {
  return locale === "ar" ? ar : en;
}

export function useSetupListCopy(): SetupListCopy {
  return setupListCopyFor(useLocale());
}
