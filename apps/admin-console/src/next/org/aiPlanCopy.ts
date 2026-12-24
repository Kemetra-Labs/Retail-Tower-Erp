import { type Locale, useLocale } from "@/i18n";

/**
 * RTV-69 the AI plan panel's own words (Organization > Features). The plan states, the statuses of
 * an Ask and its monthly allowance keep the shared catalog's words (`aiPlan.*`); the names of the
 * Asks are the titles of their panels, except Stock, whose panel is not on this screen yet.
 */
export interface AiPlanCopy {
  title: string;
  startsOn: string;
  endsOn: string;
  noEnd: string;
  ended: string;
  /** Under a plan that is running and has an end date. */
  endNote: string;
  /** Under a plan whose end date has passed. */
  endedNote: string;
  asksTitle: string;
  stockAsk: string;
  ownerSwitches: string;
  /** A name inside a sentence, set apart from the words around it. */
  turnOn: (ask: string) => string;
  turnOff: (ask: string) => string;
  onBody: (ask: string) => string;
  offBody: (ask: string) => string;
  reason: string;
  reasonError: string;
  savedOn: (ask: string) => string;
  savedOff: (ask: string) => string;
  notInPlan: string;
  forbidden: string;
  unavailable: string;
  inProgress: string;
  rejected: (status: number) => string;
}

const en: AiPlanCopy = {
  title: "AI plan",
  startsOn: "Started",
  endsOn: "Ends",
  noEnd: "No end date",
  ended: "Ended",
  endNote: "The questions stop being answered at that time.",
  endedNote: "The plan has ended, so these questions are no longer answered.",
  asksTitle: "What this plan includes",
  stockAsk: "Ask about stock",
  ownerSwitches: "Only the owner can switch these off or on.",
  turnOn: (ask) => `Switch on “${ask}”`,
  turnOff: (ask) => `Switch off “${ask}”`,
  onBody: (ask) =>
    `“${ask}” answers again for the people who could use it before, within the plan's monthly limit and end date.`,
  offBody: (ask) =>
    `“${ask}” stops answering everyone, from the next question. Every other page keeps working, and you can switch it on again.`,
  reason: "Reason",
  reasonError: "Write the reason for this change.",
  savedOn: (ask) => `“${ask}” is switched on.`,
  savedOff: (ask) => `“${ask}” is switched off.`,
  notInPlan: "This is not in the plan now, so it can't be switched on. Nothing changed.",
  forbidden: "You can't change this. Nothing changed.",
  unavailable: "This can't be changed now. Nothing changed.",
  inProgress: "The same change is still being saved. Wait a moment, then send it again.",
  rejected: (status) => `The change was refused (status ${status}). Nothing changed.`,
};

const ar: AiPlanCopy = {
  title: "خطة الذكاء الاصطناعي",
  startsOn: "بدأت في",
  endsOn: "تنتهي في",
  noEnd: "بلا تاريخ انتهاء",
  ended: "انتهت",
  endNote: "تتوقف الأسئلة وحدها في هذا الموعد.",
  endedNote: "انتهت الخطة، فلم تعد الأسئلة تُجاب.",
  asksTitle: "ما تتضمنه هذه الخطة",
  stockAsk: "اسأل عن المخزون",
  ownerSwitches: "المالك وحده يوقفها أو يشغّلها.",
  turnOn: (ask) => `شغّل «${ask}»`,
  turnOff: (ask) => `أوقف «${ask}»`,
  onBody: (ask) =>
    `يعود «${ask}» إلى الإجابة لمن كان يمكنهم استخدامه، ضمن الحد الشهري للخطة وتاريخ انتهائها.`,
  offBody: (ask) =>
    `يتوقف «${ask}» عن إجابة الجميع بدءًا من السؤال التالي. تبقى كل الصفحات الأخرى تعمل، ويمكنك تشغيله مرة أخرى.`,
  reason: "السبب",
  reasonError: "اكتب سبب هذا التغيير.",
  savedOn: (ask) => `«${ask}» يعمل الآن.`,
  savedOff: (ask) => `«${ask}» متوقف الآن.`,
  notInPlan: "هذا ليس في الخطة الآن، فلا يمكن تشغيله. لم يتغيّر شيء.",
  forbidden: "تغيير هذا غير متاح لك. لم يتغيّر شيء.",
  unavailable: "لا يمكن تغيير هذا الآن. لم يتغيّر شيء.",
  inProgress: "التغيير نفسه ما زال قيد الحفظ. انتظر قليلًا ثم أرسله مرة أخرى.",
  rejected: (status) => `رُفض التغيير (الحالة ${status}). لم يتغيّر شيء.`,
};

export function aiPlanCopyFor(locale: Locale): AiPlanCopy {
  return locale === "ar" ? ar : en;
}

export function useAiPlanCopy(): AiPlanCopy {
  return aiPlanCopyFor(useLocale());
}
