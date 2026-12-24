import { type Locale, useLocale } from "@/i18n";
import { type PanelCopy, panelCopyFor } from "../panel/copy";

/** RTV-30 the words of Organization > Write-offs. Native Arabic review by a person is RT-1727. */
export interface WriteOffLimitCopy extends PanelCopy {
  title: string;
  rule: string;
  every: string;
  above: string;
  none: string;
  everyHint: string;
  amountHint: (currency: string) => string;
  noneHint: string;
  amount: string;
  reason: string;
  reasonHint: (max: number) => string;
  changedAt: string;
  changedBy: string;
  nameUnknown: string;
  neverChanged: string;
  notInConsole: string;
  ownerOnly: string;
  change: string;
  review: string;
  confirmTitle: string;
  confirm: string;
  from: string;
  to: string;
  waitingKept: string;
  sameChoice: string;
  changedMeanwhile: string;
  rereadFailed: string;
  retry: string;
  saved: string;
  alreadySet: string;
  notSaved: string;
  unknown: string;
  rateLimited: string;
  sessionExpired: string;
  rejected: string;
  errors: {
    amountRequired: string;
    amountInvalid: string;
    amountZero: string;
    reasonRequired: string;
    reasonTooLong: (max: number) => string;
  };
}

type Own = Omit<WriteOffLimitCopy, keyof PanelCopy>;

const en: Own = {
  title: "Write-off approval",
  rule: "Rule",
  every: "Every write-off needs approval",
  above: "Approval above an amount",
  none: "No approval needed",
  everyHint: "A second person approves every write-off before stock changes.",
  amountHint: (currency) =>
    `In ${currency}, at the store's selling price. The amount also counts what the same person wrote off without approval in that store in the last 24 hours. Goods with no known value always need approval.`,
  noneHint:
    "Stock changes at once. Goods on quality or recall hold still wait unless an owner or admin records them.",
  amount: "Amount",
  reason: "Reason",
  reasonHint: (max) => `Up to ${max} characters. It is kept in the audit log; no personal data.`,
  changedAt: "Last change",
  changedBy: "By",
  nameUnknown: "Name not available",
  neverChanged: "Not changed yet. This is the starting rule.",
  notInConsole: "Screens to record and approve write-offs are not in this console yet.",
  ownerOnly: "Only the business owner can change this.",
  change: "Change the rule",
  review: "Review the change",
  confirmTitle: "Change the write-off rule?",
  confirm: "Change the rule",
  from: "Now",
  to: "New",
  waitingKept: "Write-offs already waiting for approval keep waiting.",
  sameChoice: "This is already the saved rule. Nothing would be saved.",
  changedMeanwhile: "The rule changed while this was open. Check the rule shown now.",
  rereadFailed: "The current rule could not be read, so nothing was sent.",
  retry: "Read again",
  saved: "The write-off rule was saved.",
  alreadySet: "This rule was already saved, so nothing changed and your reason was not recorded.",
  notSaved:
    "No confirmation arrived. The rule shown now is the one saved. Check it before sending again.",
  unknown: "No answer arrived and the rule could not be read, so we do not know if it was saved.",
  rateLimited: "Too many requests. Try again when the wait ends.",
  sessionExpired: "Your session ended. Sign in again to change this.",
  rejected: "The change was not accepted.",
  errors: {
    amountRequired: "Enter an amount.",
    amountInvalid: "Use digits, with up to 4 decimals.",
    amountZero: "For zero, choose “Every write-off needs approval”.",
    reasonRequired: "Say why you are changing it.",
    reasonTooLong: (max) => `Use ${max} characters or fewer.`,
  },
};

const ar: Own = {
  title: "الموافقة على الشطب",
  rule: "القاعدة",
  every: "كل عملية شطب تحتاج موافقة",
  above: "الموافقة فوق مبلغ محدد",
  none: "لا حاجة إلى موافقة",
  everyHint: "يوافق شخص ثانٍ على كل عملية شطب قبل أن يتغيّر المخزون.",
  amountHint: (currency) =>
    `بعملة ${currency} وبسعر البيع في المتجر. ويُحتسب معه ما شطبه الشخص نفسه دون موافقة في المتجر نفسه خلال آخر 24 ساعة. البضاعة التي لا تُعرف قيمتها تحتاج موافقة دائمًا.`,
  noneHint:
    "يتغيّر المخزون فورًا. البضاعة المحجوزة للجودة أو للاستدعاء تظل تنتظر الموافقة ما لم يسجّلها المالك أو مدير المؤسسة.",
  amount: "المبلغ",
  reason: "السبب",
  reasonHint: (max) => `حتى ${max} حرف. يُحفظ في سجل التدقيق؛ لا تكتب بيانات شخصية.`,
  changedAt: "آخر تغيير",
  changedBy: "بواسطة",
  nameUnknown: "الاسم غير متاح",
  neverChanged: "لم تتغيّر بعد. هذه هي القاعدة الافتراضية.",
  notInConsole: "شاشات تسجيل الشطب والموافقة عليه ليست في هذه اللوحة بعد.",
  ownerOnly: "مالك النشاط وحده يستطيع تغيير هذا.",
  change: "تغيير القاعدة",
  review: "مراجعة التغيير",
  confirmTitle: "تغيير قاعدة الشطب؟",
  confirm: "تغيير القاعدة",
  from: "الآن",
  to: "الجديد",
  waitingKept: "طلبات الشطب المنتظرة للموافقة تظل منتظرة.",
  sameChoice: "هذه هي القاعدة المحفوظة بالفعل. لن يُحفظ شيء.",
  changedMeanwhile: "تغيّرت القاعدة أثناء فتح هذا النموذج. راجع القاعدة المعروضة الآن.",
  rereadFailed: "تعذّرت قراءة القاعدة الحالية، لذلك لم يُرسل شيء.",
  retry: "إعادة القراءة",
  saved: "حُفظت قاعدة الشطب.",
  alreadySet: "هذه القاعدة محفوظة بالفعل، لذلك لم يتغيّر شيء ولم يُسجَّل سببك.",
  notSaved: "لم يصل تأكيد. القاعدة المعروضة الآن هي المحفوظة. راجعها قبل الإرسال مرة أخرى.",
  unknown: "لم يصل رد وتعذّرت قراءة القاعدة، لذلك لا نعرف إن كانت قد حُفظت.",
  rateLimited: "طلبات كثيرة. حاول مرة أخرى بعد انتهاء الانتظار.",
  sessionExpired: "انتهت جلستك. سجّل الدخول من جديد لتغيّر هذا.",
  rejected: "لم يُقبل التغيير.",
  errors: {
    amountRequired: "أدخل مبلغًا.",
    amountInvalid: "استخدم أرقامًا، بحد أقصى 4 خانات عشرية.",
    amountZero: "للصفر، اختر «كل عملية شطب تحتاج موافقة».",
    reasonRequired: "اذكر سبب التغيير.",
    reasonTooLong: (max) => `استخدم ${max} حرف أو أقل.`,
  },
};

export function writeOffLimitCopyFor(locale: Locale): WriteOffLimitCopy {
  return { ...panelCopyFor(locale), ...(locale === "ar" ? ar : en) };
}

export function useWriteOffLimitCopy(): WriteOffLimitCopy {
  return writeOffLimitCopyFor(useLocale());
}
