import { type Locale, useLocale } from "@/i18n";
import { type PanelCopy, panelCopyFor } from "../panel/copy";

/**
 * RT-1792 (O3) words of the Organization writes that the classic catalog does not have. The fields,
 * the field errors and the server refusals keep the classic `cashPolicy.*` words, so both consoles
 * say the same thing.
 */
export interface OrgWriteCopy extends PanelCopy {
  review: string;
  publishTitle: string;
  /** The confirm body: the organization, the change, and that it can be changed again. */
  publishBody: (org: string) => string;
  from: string;
  to: string;
  publishScope: string;
  publishUndo: string;
  nowCurrent: string;
  publishRateLimited: string;
  conflict: string;
  unknown: string;
  rereadFailed: string;
  retry: string;
  /** RT-1793 (O5) the feature switches. */
  switchRecorded: (org: string) => string;
  switchAlready: string;
  switchNoAnswer: string;
  switchUnmet: string;
  /** RT-1804: under a switch that cannot be turned on yet. */
  switchBlocked: string;
  reasonHint: (max: number) => string;
  selfOn: string;
  selfOff: string;
  /** What switching off does (the classic catalog words only the switching on). */
  transfersOffBody: string;
  countsOffBody: string;
  selfOffBody: string;
  /** RT-1795 (O4) the VAT registration change. */
  vatOnBody: string;
  vatOffBody: string;
}

const en: Omit<OrgWriteCopy, keyof PanelCopy> = {
  review: "Review the change",
  publishTitle: "Apply the new default?",
  publishBody: (org) => `The shift variance default for ${org} changes now.`,
  from: "Now",
  to: "New",
  publishScope: "It applies to every store without its own override.",
  publishUndo:
    "You can change it again at any time. This change stays in the history with its reason.",
  nowCurrent: "The default now:",
  publishRateLimited:
    "Too many requests. Send again when the wait ends: the same change is not applied twice.",
  conflict: "Someone else changed this setting. Check the current value, then try again.",
  unknown:
    "We couldn't confirm the change. Try again: the same request is sent and won't apply twice.",
  rereadFailed: "The current value could not be read. Read it again before sending.",
  retry: "Read again",
  switchRecorded: (org) =>
    `This applies to every store of ${org}. The change is recorded with who made it and when.`,
  switchAlready: "The switch is already in this state. Nothing needs to be sent.",
  switchNoAnswer:
    "No answer arrived, so whether the switch changed is unknown. Its state was read again: send again only if it is still needed.",
  switchUnmet: "The server will refuse to switch it on while these are not met.",
  switchBlocked: "It can be switched on once every condition above is met.",
  reasonHint: (max) => `Up to ${max} characters. It is kept in the audit log; no personal data.`,
  selfOn: "Allow self-approval",
  selfOff: "Stop allowing self-approval",
  transfersOffBody:
    "Switching off stops new stock transfers between stores. The server refuses while a transfer is still in progress.",
  countsOffBody:
    "Switching off ends the Count Sessions journey for this organization. The server refuses while a count is still open.",
  selfOffBody:
    "Once stopped, someone other than the counters and the submitter approves each count again.",
  vatOnBody:
    "The organization becomes VAT registered: once applied in the accounting system, the sales posted there carry VAT.",
  vatOffBody:
    "The organization's VAT registration is cancelled: once applied in the accounting system, the sales posted there carry no VAT.",
};

const ar: Omit<OrgWriteCopy, keyof PanelCopy> = {
  review: "راجع التغيير",
  publishTitle: "تطبيق الافتراضي الجديد؟",
  publishBody: (org) => `يتغيّر افتراضي فرق الوردية للمؤسسة ${org} الآن.`,
  from: "الحالي",
  to: "الجديد",
  publishScope: "يسري على كل متجر ليس له تجاوز خاص به.",
  publishUndo: "يمكنك تغييره مرة أخرى في أي وقت. يبقى هذا التغيير في السجل مع سببه.",
  nowCurrent: "الافتراضي الآن:",
  publishRateLimited: "طلبات كثيرة. أرسل مرة أخرى بعد انتهاء الانتظار: لن يُطبَّق التغيير نفسه مرتين.",
  conflict: "غيّر شخص آخر هذا الإعداد. راجع القيمة الحالية ثم أعد المحاولة.",
  unknown: "لم نتأكد من حفظ التغيير. أعد المحاولة بالطلب نفسه، ولن يُطبَّق مرتين.",
  rereadFailed: "تعذّرت قراءة القيمة الحالية. اقرأها مرة أخرى قبل الإرسال.",
  retry: "اقرأ مرة أخرى",
  switchRecorded: (org) =>
    `ينطبق هذا على كل متجر في المؤسسة ${org}. يُسجَّل التغيير مع من أجراه ومتى.`,
  switchAlready: "المفتاح على هذه الحالة بالفعل. لا حاجة إلى إرسال شيء.",
  switchNoAnswer:
    "لم يصل رد، فلا نعرف إن تغيّر المفتاح. قُرئت حالته مرة أخرى: أرسل مرة أخرى فقط إن كان ما زال لازمًا.",
  switchUnmet: "سيرفض الخادم التشغيل ما دامت هذه الشروط غير مستوفاة.",
  switchBlocked: "يمكن تشغيله بعد استيفاء كل الشروط أعلاه.",
  reasonHint: (max) => `بحد أقصى ${max} حرف. يُحفظ في سجل التدقيق؛ بلا بيانات شخصية.`,
  selfOn: "اسمح بالاعتماد الذاتي",
  selfOff: "أوقف السماح بالاعتماد الذاتي",
  transfersOffBody:
    "الإيقاف يمنع تحويلات مخزون جديدة بين المتاجر. يرفض الخادم ما دام تحويل قيد التنفيذ.",
  countsOffBody:
    "الإيقاف ينهي مسار جلسات الجرد لهذه المؤسسة. يرفض الخادم ما دامت عملية جرد مفتوحة.",
  selfOffBody: "بعد الإيقاف، يعتمد كل جرد شخص غير من عدّوا ومن أرسل الجرد.",
  vatOnBody:
    "تصبح المؤسسة مسجلة في ضريبة القيمة المضافة: بعد التطبيق في نظام المحاسبة، تحمل المبيعات المُرحَّلة إليه الضريبة.",
  vatOffBody:
    "يُلغى تسجيل المؤسسة في ضريبة القيمة المضافة: بعد التطبيق في نظام المحاسبة، لا تحمل المبيعات المُرحَّلة إليه الضريبة.",
};

export function orgWriteCopyFor(locale: Locale): OrgWriteCopy {
  return { ...panelCopyFor(locale), ...(locale === "ar" ? ar : en) };
}

export function useOrgWriteCopy(): OrgWriteCopy {
  return orgWriteCopyFor(useLocale());
}
