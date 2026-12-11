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
};

const ar: Omit<OrgWriteCopy, keyof PanelCopy> = {
  review: "راجع التغيير",
  publishTitle: "تطبيق الحد الافتراضي الجديد؟",
  publishBody: (org) => `يتغيّر الحد الافتراضي لفرق الوردية في ${org} الآن.`,
  from: "الحالي",
  to: "الجديد",
  publishScope: "يسري على كل متجر ليس له حد خاص به.",
  publishUndo: "يمكنك تغييره مرة أخرى في أي وقت. يبقى هذا التغيير في السجل مع سببه.",
  nowCurrent: "الحد الافتراضي الآن:",
  publishRateLimited: "طلبات كثيرة. أرسل مرة أخرى بعد انتهاء الانتظار: لن يُطبَّق التغيير نفسه مرتين.",
};

export function orgWriteCopyFor(locale: Locale): OrgWriteCopy {
  return { ...panelCopyFor(locale), ...(locale === "ar" ? ar : en) };
}

export function useOrgWriteCopy(): OrgWriteCopy {
  return orgWriteCopyFor(useLocale());
}
