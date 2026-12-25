import type { PricingNotice, PricingStatus } from '../../../shared/catalogue/pricing-status';

/** RTV-20 (spec 043 §4.2, §7.3) — proposed copy, pending owner approval. */
const PRICING_NOTICE_COPY: Readonly<Record<PricingNotice, string>> = {
  blocked:
    'لا يمكن إضافة أصناف: الأسعار على هذا الجهاز تحتاج إلى تحديث. تأكد من الاتصال بالإنترنت.',
  stale: 'الأسعار على هذا الجهاز قديمة. البيع مستمر بآخر أسعار وصلت.',
  paused: 'لم يتأكد الجهاز من الوقت بعد. تغييرات الأسعار المجدولة متوقفة حتى يعود الاتصال.',
  ageing: 'لم تُراجَع الأسعار منذ فترة. تأكد من الاتصال بالإنترنت.',
};

/** What the general sentence would get wrong: the cause is the clock, or the Store checks before each sale. */
const CLOCK_CHANGED =
  'تغيّرت ساعة الجهاز، فلا يمكن معرفة عمر الأسعار. البيع مستمر بآخر أسعار وصلت حتى يعود الاتصال.';
const CHECK_FIRST = 'يجب مراجعة الأسعار قبل إضافة أي صنف. تأكد من الاتصال بالإنترنت.';

export function pricingNoticeText(status: PricingStatus, notice: PricingNotice): string {
  if (notice === 'stale' && status.clock_state === 'suspect') return CLOCK_CHANGED;
  if (notice === 'blocked' && status.offline_mode === 'online_only') return CHECK_FIRST;
  return PRICING_NOTICE_COPY[notice];
}

export const PRICING_COPY = {
  heading: 'قائمة الأسعار',
  lastCheck: 'آخر مراجعة للأسعار',
  never: 'لم تُراجَع بعد',
  unknown: 'الوقت غير معروف',
  state: 'الحالة',
  current: 'الأسعار محدَّثة',
  applied: 'رقم القائمة',
  none: 'لا توجد قائمة',
  mode: 'البيع بدون اتصال',
  clock: 'ساعة الجهاز',
  failure: 'آخر قائمة لم تُحفَظ',
} as const;

export const OFFLINE_MODE_COPY: Readonly<Record<PricingStatus['offline_mode'], string>> = {
  allow_cached: 'مسموح بآخر أسعار وصلت',
  deny_if_stale: 'يتوقف عندما تصبح الأسعار قديمة',
  online_only: 'غير مسموح',
};

export const CLOCK_STATE_COPY: Readonly<Record<PricingStatus['clock_state'], string>> = {
  anchored: 'مؤكَّدة من الخادم',
  unverified: 'لم تُؤكَّد بعد',
  suspect: 'تغيّرت وتحتاج إلى تأكيد',
};
