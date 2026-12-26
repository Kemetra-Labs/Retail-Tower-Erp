import type { ArabicPluralForms } from '../../../../shared/formatters/arabic-plural';

/**
 * RT-503 (VN-S10 S10-6) — frozen Arabic copy of the read-only diagnostics page,
 * owner-approved in G-6. Raw bridge states never reach the screen.
 */
export const SEARCH_RESULT_FORMS: ArabicPluralForms = {
  zero: 'لا توجد نتائج',
  one: 'نتيجة واحدة',
  two: 'نتيجتان',
  few: '{n} نتائج',
  many: '{n} نتيجة',
  other: '{n} نتيجة',
};

export const DIAGNOSTICS_COPY = {
  title: 'فحص الكتالوج',
  sub: 'للقراءة فقط. لا يغيّر شيئًا في الكتالوج.',
  unavailable: 'غير متاح',
  loading: '…',
  device: {
    heading: 'هذا الجهاز',
    tenant: 'المستأجر',
    branch: 'الفرع',
    terminal: 'الجهاز',
    label: 'اسم الجهاز',
    notPaired: 'الجهاز غير مقترن.',
  },
  sync: {
    heading: 'مزامنة الكتالوج',
    lastUpdated: 'آخر تحديث',
    refresh: 'تحديث الآن',
    neverSynced: 'لم يُحدَّث بعد',
    emptySynced: 'حُدِّث ولا توجد أصناف',
  },
  refresh: {
    started: 'بدأ التحديث.',
    already_running: 'التحديث جارٍ بالفعل.',
    refused: 'تعذّر بدء التحديث.',
  },
  support: {
    heading: 'ملف الدعم',
    note: 'ملف واحد يُحفظ على هذا الجهاز لإرساله إلى الدعم. لا يحتوي على كلمات سر ولا بيانات عملاء، ولا يُرسل تلقائيًا.',
    save: 'حفظ ملف الدعم',
    saving: 'جارٍ الحفظ…',
    saved: 'تم حفظ ملف الدعم.',
    not_allowed: 'حفظ ملف الدعم متاح للمدير فقط.',
    busy: 'نافذة الحفظ مفتوحة بالفعل.',
    disk_full: 'لا توجد مساحة كافية على القرص. اختر مكانًا آخر.',
    not_writable: 'لا يمكن الكتابة في هذا المكان. اختر مجلدًا آخر.',
    failed: 'تعذّر حفظ ملف الدعم.',
  },
  counts: {
    heading: 'البيانات المحلية',
    products: 'الأصناف',
    barcodes: 'الباركود والأسماء البديلة',
  },
  search: {
    heading: 'بحث في الكتالوج المحلي',
    label: 'ابحث بالاسم أو الباركود',
    none: 'لا توجد نتائج',
    // RT-860 (OD-6): both strings are the sale search's, reused as approved in the G6C addendum.
    listLabel: 'نتائج البحث',
    truncated: 'النتائج محدودة؛ عدّل البحث لتضييقها.',
  },
} as const;
