import type { Locale } from "@/i18n";

/**
 * RT-1752 the words every VNext panel shares: the close button, a form's Cancel, and the one
 * question asked before unsaved changes are dropped. A workspace's copy extends this, so a panel
 * takes the workspace copy it already has. Native Arabic review by a person is RT-1727.
 */
export interface PanelCopy {
  close: string;
  cancel: string;
  discardTitle: string;
  discardBody: string;
  discard: string;
  keepEditing: string;
}

const en: PanelCopy = {
  close: "Close",
  cancel: "Cancel",
  discardTitle: "Discard your changes?",
  discardBody: "What you typed in this form will be lost.",
  discard: "Discard",
  keepEditing: "Keep editing",
};

const ar: PanelCopy = {
  close: "إغلاق",
  cancel: "إلغاء",
  discardTitle: "تجاهل التغييرات؟",
  discardBody: "سيُفقد ما كتبته في هذا النموذج.",
  discard: "تجاهل",
  keepEditing: "متابعة التعديل",
};

const COPY: Record<Locale, PanelCopy> = { ar, en };

export function panelCopyFor(locale: Locale): PanelCopy {
  return COPY[locale];
}
