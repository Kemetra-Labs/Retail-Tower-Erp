import { type Locale, useLocale } from "@/i18n";

/**
 * RT-1790 (O2) the settings views' own copy (RT-1749 sections 3.2 and 3.3). Values, states and
 * reasons that a classic section already words come from the shared catalog (`useT`) with the same
 * keys, so both consoles say the same thing; this file holds only what VNext adds. UX-12 glossary:
 * Tenant = «المؤسسة», Store = «المتجر». Native Arabic review is deferred to RT-1727.
 */
export interface SettingsCopy {
  loading: (section: string) => string;
  failed: (section: string) => string;
  sessionExpired: string;
  unavailable: string;
  rateLimited: string;
  settingsNoAccess: string;
  changeClassic: string;
  lastChange: string;
  by: string;
  reason: string;
  never: string;
  state: string;
  vatOwnerOnly: string;
  storeOverrides: string;
  storeList: string;
  unmetTitle: string;
  allMet: string;
  unknownCode: string;
  storeScoped: (store: string) => string;
  countsLimited: string;
  ownerOnlyNote: string;
  logoRevision: string;
  onScreen: string;
  onReceipt: string;
  receiptSize: (mm: string) => string;
}

const en: SettingsCopy = {
  loading: (section) => `Loading ${section}…`,
  failed: (section) => `Couldn't load ${section}. Try again.`,
  sessionExpired: "Your session ended. Sign in again to see this setting.",
  unavailable: "This setting is not available for this organization now.",
  rateLimited: "Too many requests. You can try again in a moment.",
  settingsNoAccess: "Organization settings are for the owner and organization admins.",
  changeClassic: "Change it in the current console",
  lastChange: "Last change",
  by: "By",
  reason: "Reason",
  never: "Not changed yet.",
  state: "State",
  vatOwnerOnly: "Only the owner can change the VAT registration.",
  storeOverrides: "A store can have its own limit. Store limits are on each store's page.",
  storeList: "Stores",
  unmetTitle: "Can't switch on yet. Conditions not met:",
  allMet: "Every condition for switching on is met now.",
  unknownCode: "Unknown condition:",
  storeScoped: (store) => `Store: ${store}`,
  countsLimited: "Only people with access to all stores can switch count sessions on or off.",
  ownerOnlyNote: "Only the owner sees and changes this.",
  logoRevision: "Revision",
  onScreen: "On the POS screens",
  onReceipt: "On the receipt",
  receiptSize: (mm) => `Printed ${mm} mm wide`,
};

const ar: SettingsCopy = {
  loading: (section) => `جارٍ تحميل ${section}…`,
  failed: (section) => `تعذّر تحميل ${section}. حاول مرة أخرى.`,
  sessionExpired: "انتهت جلستك. سجّل الدخول من جديد لترى هذا الإعداد.",
  unavailable: "هذا الإعداد غير متاح لهذه المؤسسة الآن.",
  rateLimited: "طلبات كثيرة. يمكنك المحاولة بعد قليل.",
  settingsNoAccess: "إعدادات المؤسسة متاحة للمالك ومديري المؤسسة.",
  changeClassic: "غيّره من لوحة التحكم الحالية",
  lastChange: "آخر تغيير",
  by: "بواسطة",
  reason: "السبب",
  never: "لم يتغيّر بعد.",
  state: "الحالة",
  vatOwnerOnly: "المالك وحده يغيّر التسجيل الضريبي.",
  storeOverrides: "يمكن أن يكون للمتجر حد خاص به. حدود المتاجر في صفحة كل متجر.",
  storeList: "المتاجر",
  unmetTitle: "لا يمكن التشغيل بعد. الشروط غير المستوفاة:",
  allMet: "كل شروط التشغيل مستوفاة الآن.",
  unknownCode: "شرط غير معروف:",
  storeScoped: (store) => `المتجر: ${store}`,
  countsLimited: "تشغيل جلسات الجرد وإيقافها لمن يصل إلى كل المتاجر.",
  ownerOnlyNote: "المالك وحده يرى هذا الإعداد ويغيّره.",
  logoRevision: "المراجعة",
  onScreen: "على شاشات نقطة البيع",
  onReceipt: "على الإيصال",
  receiptSize: (mm) => `يُطبع بعرض ${mm} مم`,
};

export function settingsCopyFor(locale: Locale): SettingsCopy {
  return locale === "ar" ? ar : en;
}

export function useSettingsCopy(): SettingsCopy {
  return settingsCopyFor(useLocale());
}
