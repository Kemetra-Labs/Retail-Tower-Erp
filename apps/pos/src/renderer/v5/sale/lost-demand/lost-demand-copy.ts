import type { LostDemandDescriptionRule } from '../../../../shared/lost-demand/pii-screen';
import type { LostDemandReason } from '../../../../shared/lost-demand/types';

/**
 * RT-1836 — the cashier copy of «طلبه عميل ولم يتوفر». Arabic only (UX-12: the POS has no English UI).
 * Proposed copy, pending owner approval (no catalogue row exists for this action). A refusal of the typed
 * description names what to change and never repeats the value (record RT-1646 §4).
 */
export const LOST_DEMAND_COPY = {
  action: 'طلبه عميل ولم يتوفر',
  heading: 'تسجيل صنف طلبه عميل ولم يتوفر',
  subjectLegend: 'الصنف المطلوب',
  reasonLegend: 'السبب',
  quantityLabel: 'الكمية المطلوبة',
  decrease: 'إنقاص الكمية',
  increase: 'زيادة الكمية',
  textOption: 'وصف قصير',
  productUnavailable: ' · غير متوفر',
  descriptionLabel: 'وصف الصنف',
  descriptionHint: 'من حرفين إلى 60 حرفًا. اكتب اسم الصنف فقط، دون اسم العميل أو رقم هاتفه.',
  record: 'تسجيل',
  cancel: 'إلغاء',
  recorded: 'تم التسجيل',
  recording: 'جارٍ التسجيل…',
  failed: 'تعذّر التسجيل. حاول مرة أخرى.',
  piiRefused: 'لا يُقبل هذا الوصف. اكتب اسم الصنف فقط، دون اسم شخص أو رقم هاتف أو رابط.',
  noSubject: 'اختر الصنف المطلوب أو اكتب وصفًا قصيرًا.',
} as const;

/** «الباركود ⁨code⁩»: the code reads left to right inside Arabic copy (first-strong isolate). */
export function barcodeOptionLabel(code: string): string {
  return `الباركود الممسوح ⁨${code}⁩`;
}

export const REASON_LABEL: Readonly<Record<LostDemandReason, string>> = {
  out_of_stock: 'نفد من المخزون',
  not_carried: 'لا نبيعه',
};

/** Why the typed description cannot be recorded; the value is never repeated. */
export const DESCRIPTION_REFUSAL: Readonly<Record<LostDemandDescriptionRule, string>> = {
  too_short: 'اكتب وصفًا من حرفين على الأقل.',
  too_long: 'الوصف أطول من 60 حرفًا. اختصره.',
  digit_run: 'لا يُقبل هذا الوصف: يحتوي رقمًا طويلًا. اكتب اسم الصنف فقط، دون أرقام هواتف.',
  contact_marker: 'لا يُقبل هذا الوصف: يحتوي بريدًا أو رابطًا أو رقم هاتف. اكتب اسم الصنف فقط.',
  honorific_name: 'لا يُقبل هذا الوصف: يبدو أنه يحتوي اسم شخص. اكتب اسم الصنف فقط.',
  control_char: 'لا يُقبل هذا الوصف: يحتوي رموزًا غير مسموحة. اكتبه من جديد.',
};
