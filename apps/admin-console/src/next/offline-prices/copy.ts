import { type Locale, useLocale } from "@/i18n";
import { type PanelCopy, panelCopyFor } from "../panel/copy";
import type { Mode, NumberKey } from "./logic";

/**
 * RTV-20 B6: the offline price screens' own words. UX-12 glossary: Tenant = «المؤسسة»,
 * Store = «المتجر». `noEffectYet` must be revisited before the first store moves to the new pricing.
 */
export interface OfflineCopy extends PanelCopy {
  title: string;
  noEffectYet: string;
  modeLabel: string;
  mode: Record<Mode, string>;
  field: Record<NumberKey, string>;
  source: string;
  sourceName: Record<"system" | "tenant" | "store", string>;
  changedAt: string;
  organizationValue: (value: string) => string;
  changeOrg: string;
  setStore: string;
  clearStore: string;
  review: string;
  confirmTitle: string;
  appliesOrg: string;
  appliesStore: string;
  keepsOwn: string;
  now: (value: string) => string;
  ownSetting: string;
  neverSet: string;
  removed: string;
  was: (next: string, before: string) => string;
  save: string;
  saved: string;
  ownerOnly: string;
  stricterOnly: string;
  reasonLabel: string;
  reasonHint: string;
  reasonEmpty: string;
  reasonLong: string;
  hoursRange: string;
  windowRange: string;
  pollRange: string;
  warnAfterStale: string;
  windowUnderPoll: string;
  stale: string;
  staleAfterNoAnswer: string;
  noAnswer: string;
  notSavedYet: string;
  changedSince: string;
  looserStores: string;
  looser: string;
  notActive: string;
  limited: string;
  sessionEnded: string;
  forbidden: string;
  unavailable: string;
  invalid: string;
  rereadFailed: string;
  retry: string;
}

const en: Omit<OfflineCopy, keyof PanelCopy> = {
  title: "Offline prices",
  noEffectYet:
    "These settings take effect only once the organization moves to the new pricing. Until then tills keep working as they do now.",
  modeLabel: "When prices are old",
  mode: {
    allow_cached: "Keep selling, and mark the price as old",
    deny_if_stale: "Stop adding items",
    online_only: "Add items only when connected",
  },
  field: {
    maxStalenessSeconds: "Prices count as old after (hours)",
    warnAfterSeconds: "The till warns after (hours)",
    onlineWindowSeconds: "Counts as connected if checked within (minutes)",
    pollIntervalSeconds: "Checks for new prices every (minutes)",
  },
  source: "Source",
  sourceName: {
    system: "Retail Tower default",
    tenant: "Organization setting",
    store: "This store's own setting",
  },
  changedAt: "Changed at",
  organizationValue: (value) => `Organization's value: ${value}`,
  changeOrg: "Change offline prices",
  setStore: "Set for this store",
  clearStore: "Use the organization's setting",
  review: "Review the change",
  confirmTitle: "Save offline price settings?",
  appliesOrg: "It applies to every store without its own setting.",
  appliesStore: "It applies to this store only.",
  keepsOwn: "The store then keeps these values when the organization's setting changes.",
  now: (value) => `Now: ${value}`,
  ownSetting: "This store's own setting",
  neverSet: "Never set.",
  removed: "Removed",
  was: (next, before) => `${next} (was ${before})`,
  save: "Save",
  saved: "Saved.",
  ownerOnly: "Only the owner can change a store's setting.",
  stricterOnly: "A store can only be stricter than the organization.",
  reasonLabel: "Reason",
  reasonHint: "Up to 200 characters, no personal data.",
  reasonEmpty: "Enter a reason.",
  reasonLong: "Use 200 characters or fewer.",
  hoursRange: "Enter a number above 0, up to 72.",
  windowRange: "Enter 2 to 4320 minutes.",
  pollRange: "Enter 1 to 60 minutes.",
  warnAfterStale: "The warning can't come after prices are old.",
  windowUnderPoll: "This must be at least 1 minute more than the check interval.",
  stale: "Someone else changed this setting. Nothing was saved. Check the values, then send again.",
  staleAfterNoAnswer:
    "The setting has changed since your earlier try, which got no answer. It may be your change. Check the current values.",
  noAnswer: "We got no answer.",
  notSavedYet: "We got no answer. The change is not saved so far. You can send it again.",
  changedSince:
    "We got no answer, and the setting has changed since. It may be your change. Check the current values.",
  looserStores:
    "Nothing was saved. These stores have a looser setting of their own. The owner must make it stricter or remove it first:",
  looser: "Nothing was saved. A store can only be stricter than the organization.",
  notActive: "This store already follows the organization.",
  limited: "Too many requests. Nothing was saved. Send again when the wait ends.",
  sessionEnded: "Your session ended. Sign in again.",
  forbidden: "You don't have access.",
  unavailable: "This setting is not available now.",
  invalid: "These values were not accepted. Nothing was saved.",
  rereadFailed: "The current value could not be read. Read it again before sending.",
  retry: "Read again",
};

const ar: Omit<OfflineCopy, keyof PanelCopy> = {
  title: "الأسعار دون اتصال",
  noEffectYet:
    "تسري هذه الإعدادات فقط بعد انتقال المؤسسة إلى نظام التسعير الجديد. حتى ذلك الحين تعمل نقاط البيع كما هي الآن.",
  modeLabel: "عندما تصبح الأسعار قديمة",
  mode: {
    allow_cached: "استمر في البيع مع تمييز السعر كقديم",
    deny_if_stale: "أوقف إضافة الأصناف",
    online_only: "أضف الأصناف عند الاتصال فقط",
  },
  field: {
    maxStalenessSeconds: "تُعد الأسعار قديمة بعد (ساعات)",
    warnAfterSeconds: "تنبّه نقطة البيع بعد (ساعات)",
    onlineWindowSeconds: "تُعد متصلة إذا تحققت خلال (دقائق)",
    pollIntervalSeconds: "تتحقق من الأسعار الجديدة كل (دقائق)",
  },
  source: "المصدر",
  sourceName: {
    system: "افتراضي Retail Tower",
    tenant: "إعداد المؤسسة",
    store: "إعداد خاص بهذا المتجر",
  },
  changedAt: "وقت التغيير",
  organizationValue: (value) => `قيمة المؤسسة: ${value}`,
  changeOrg: "غيّر إعداد الأسعار دون اتصال",
  setStore: "اضبط لهذا المتجر",
  clearStore: "استخدم إعداد المؤسسة",
  review: "راجع التغيير",
  confirmTitle: "حفظ إعداد الأسعار دون اتصال؟",
  appliesOrg: "يسري على كل متجر ليس له إعداد خاص.",
  appliesStore: "يسري على هذا المتجر فقط.",
  keepsOwn: "بعد الحفظ يحتفظ المتجر بهذه القيم حتى لو تغيّر إعداد المؤسسة.",
  now: (value) => `الحالي: ${value}`,
  ownSetting: "إعداد خاص بهذا المتجر",
  neverSet: "لم يُضبط من قبل.",
  removed: "أُزيل",
  was: (next, before) => `${next} (كان ${before})`,
  save: "حفظ",
  saved: "حُفظ.",
  ownerOnly: "المالك وحده يغيّر إعداد المتجر.",
  stricterOnly: "يمكن للمتجر أن يكون أشد من المؤسسة فقط.",
  reasonLabel: "السبب",
  reasonHint: "بحد أقصى 200 حرف، بلا بيانات شخصية.",
  reasonEmpty: "اكتب السبب.",
  reasonLong: "استخدم 200 حرف أو أقل.",
  hoursRange: "أدخل رقمًا أكبر من 0 ولا يتجاوز 72.",
  windowRange: "أدخل من 2 إلى 4320 دقيقة.",
  pollRange: "أدخل من 1 إلى 60 دقيقة.",
  warnAfterStale: "لا يمكن أن يأتي التنبيه بعد أن تصبح الأسعار قديمة.",
  windowUnderPoll: "يجب أن تزيد دقيقة على الأقل على مدة التحقق.",
  stale: "غيّر شخص آخر هذا الإعداد. لم يُحفظ شيء. راجع القيم ثم أرسل من جديد.",
  staleAfterNoAnswer:
    "تغيّر الإعداد منذ محاولتك السابقة التي لم يصل رد عليها. ربما يكون تغييرك. راجع القيم الحالية.",
  noAnswer: "لم يصل رد.",
  notSavedYet: "لم يصل رد. لم يُحفظ التغيير حتى الآن. يمكنك إرساله من جديد.",
  changedSince: "لم يصل رد، وقد تغيّر الإعداد منذ ذلك. ربما يكون تغييرك. راجع القيم الحالية.",
  looserStores: "لم يُحفظ شيء. لهذه المتاجر إعداد خاص أقل تشددًا. على المالك أن يشدده أو يزيله أولًا:",
  looser: "لم يُحفظ شيء. لا يمكن أن يكون المتجر أقل تشددًا من المؤسسة.",
  notActive: "يتبع هذا المتجر إعداد المؤسسة بالفعل.",
  limited: "طلبات كثيرة. لم يُحفظ شيء. أرسل من جديد بعد انتهاء الانتظار.",
  sessionEnded: "انتهت جلستك. سجّل الدخول من جديد.",
  forbidden: "لا تملك صلاحية الوصول.",
  unavailable: "هذا الإعداد غير متاح الآن.",
  invalid: "لم تُقبل هذه القيم. لم يُحفظ شيء.",
  rereadFailed: "تعذّرت قراءة القيمة الحالية. اقرأها من جديد قبل الإرسال.",
  retry: "اقرأ من جديد",
};

const COPY: Record<Locale, Omit<OfflineCopy, keyof PanelCopy>> = { en, ar };

export function useOfflineCopy(): OfflineCopy {
  const locale = useLocale();
  return { ...panelCopyFor(locale), ...COPY[locale] };
}
