/**
 * Arabic copy for the books cutover (opening balances) page (RT-1704).
 *
 * Glossary: «الأرصدة الافتتاحية» (opening balances); «تاريخ بدء الدفاتر»
 * (cutover date: the first day of the books in the accounting system);
 * «ميزان المراجعة الافتتاحي» (opening Trial Balance); «الذمم المدينة» /
 * «الذمم الدائنة» (receivables / payables); «تكلفة الوحدة» (unit cost); the
 * ERP site is «نظام المحاسبة (ERPNext)». Verbs (UX-12.7): «إرسال» sends the
 * batch; nothing here claims the books are correct, only what was sent and
 * what the accounting system answered.
 */
export const booksCutover = {
  "booksCutover.nav.label": "الأرصدة الافتتاحية",
  "booksCutover.title": "الأرصدة الافتتاحية وبدء الدفاتر",
  "booksCutover.sub.manage":
    "تدخل دفاتر المؤسسة السابقة إلى نظام المحاسبة في تاريخ واحد: المخزون المعدود بتكلفته، والفواتير المفتوحة، وميزان المراجعة الافتتاحي الذي وقّعه المحاسب. يرسلها مالك المؤسسة فقط.",
  "booksCutover.sub.view": "للعرض فقط. يرسل الأرصدة الافتتاحية مالك المؤسسة.",
  "booksCutover.unavailable": "الأرصدة الافتتاحية غير متاحة لهذه المؤسسة.",
  "booksCutover.sessionExpired": "انتهت جلستك. سجّل الدخول مرة أخرى.",
  "booksCutover.loadFailed": "تعذّر تحميل حالة الأرصدة الافتتاحية.",
  "booksCutover.retry": "إعادة المحاولة",
  "booksCutover.loadingNoun": "حالة الأرصدة الافتتاحية",
  "booksCutover.statusTitle": "الحالة",
  "booksCutover.corrections":
    "أُرسلت الأرصدة الافتتاحية. أي تصحيح بعد ذلك قيد تسوية يسجّله المحاسب في نظام المحاسبة، وليس دفعة ثانية.",

  "booksCutover.status.not_started": "لم تُرسل بعد",
  "booksCutover.status.submitted": "أُرسلت، بانتظار الترحيل",
  "booksCutover.status.posting": "قيد الترحيل",
  "booksCutover.status.posted": "رُحّلت بالكامل",
  "booksCutover.status.failed": "رفضها نظام المحاسبة",
  "booksCutover.store.waiting": "بانتظار الترحيل",
  "booksCutover.store.posting": "قيد الترحيل",
  "booksCutover.store.posted": "رُحّل",
  "booksCutover.store.failed": "رُفض",

  "booksCutover.field.status": "الحالة",
  "booksCutover.field.cutoverDate": "تاريخ بدء الدفاتر",
  "booksCutover.field.submitted": "الإرسال",
  "booksCutover.field.never": "لم تُرسل أي دفعة بعد.",
  "booksCutover.field.submittedAt": "{at}، بواسطة",
  "booksCutover.field.preCutoverSales": "مبيعات قبل تاريخ البدء",
  "booksCutover.field.preCutoverSalesValue": "{count} — لا تُرحَّل إلى نظام المحاسبة.",
  "booksCutover.field.statements": "القوائم المالية",
  "booksCutover.statements.closed": "لم تُفتح بعد. تُفتح بعد ترحيل الأرصدة الافتتاحية بالكامل.",
  "booksCutover.statements.open": "مفتوحة من",
  "booksCutover.stores.caption": "المخزون الافتتاحي لكل متجر",
  "booksCutover.stores.store": "المتجر",
  "booksCutover.stores.status": "الحالة",
  "booksCutover.stores.held": "مبيعات بانتظار مخزونه الافتتاحي",

  "booksCutover.form.label": "إرسال الأرصدة الافتتاحية",
  "booksCutover.form.warnTitle": "تُرسل مرة واحدة",
  "booksCutover.form.warnBody":
    "بعد الإرسال تُرحَّل الأرصدة إلى نظام المحاسبة بتاريخ البدء، ولا تُرسل دفعة ثانية إلا إذا رفض النظام هذه الدفعة. راجع الملفات مع المحاسب قبل الإرسال.",
  "booksCutover.form.cutoverDate": "تاريخ بدء الدفاتر",
  "booksCutover.form.cutoverDateHint": "اليوم الأول للدفاتر في نظام المحاسبة؛ اليوم أو قبله.",
  "booksCutover.form.currency": "عملة الشركة",
  "booksCutover.form.submit": "إرسال الأرصدة الافتتاحية",

  "booksCutover.file.stock": "المخزون الافتتاحي (CSV)",
  "booksCutover.file.receivables": "الذمم المدينة: فواتير العملاء المفتوحة (CSV)",
  "booksCutover.file.payables": "الذمم الدائنة: فواتير الموردين المفتوحة (CSV)",
  "booksCutover.file.journal": "ميزان المراجعة الافتتاحي (CSV)",
  "booksCutover.file.columns": "الأعمدة: {columns}",
  "booksCutover.file.readFailed": "تعذّرت قراءة الملف. اختره مرة أخرى.",
  "booksCutover.file.read": {
    zero: "لم يُقرأ أي سطر صالح.",
    one: "قُرئ سطر صالح واحد.",
    two: "قُرئ سطران صالحان.",
    few: "قُرئت {count} أسطر صالحة.",
    many: "قُرئ {count} سطرًا صالحًا.",
    other: "قُرئ {count} سطر صالح.",
  },

  "booksCutover.csv.at": "السطر {line}، العمود {column}:",
  "booksCutover.csv.atLine": "السطر {line}:",
  "booksCutover.csv.more": {
    zero: "ولا أخطاء أخرى.",
    one: "وخطأ آخر.",
    two: "وخطآن آخران.",
    few: "و{count} أخطاء أخرى.",
    many: "و{count} خطأً آخر.",
    other: "و{count} خطأ آخر.",
  },
  "booksCutover.csv.empty": "الملف لا يحتوي على أسطر.",
  "booksCutover.csv.duplicateColumn": "هذا العمود مكرر في سطر العناوين؛ اتركه مرة واحدة.",
  "booksCutover.csv.missingColumn": "هذا العمود غير موجود في سطر العناوين.",
  "booksCutover.csv.badId": "ليس معرّفًا صالحًا.",
  "booksCutover.csv.badQuantity": "الكمية يجب أن تكون أكبر من صفر.",
  "booksCutover.csv.badUnit": "الوحدة مطلوبة (حتى 32 حرفًا).",
  "booksCutover.csv.badAmount": "المبلغ يجب أن يكون رقمًا عشريًا غير سالب (حتى 4 أرقام بعد الفاصلة).",
  "booksCutover.csv.badPositive": "المبلغ يجب أن يكون أكبر من صفر.",
  "booksCutover.csv.badText": "القيمة مطلوبة (حتى 140 حرفًا).",
  "booksCutover.csv.badDate": "التاريخ يجب أن يُكتب سنة-شهر-يوم بالأرقام (مثل 2026-05-01).",
  "booksCutover.csv.afterCutover": "تاريخ الفاتورة بعد تاريخ بدء الدفاتر.",
  "booksCutover.csv.duplicateProduct": "الصنف مكرر في المتجر نفسه.",
  "booksCutover.csv.oneSide": "يجب أن يكون أحد الجانبين (مدين أو دائن) فقط أكبر من صفر.",
  "booksCutover.csv.tooManyStores": "عدد المتاجر أكثر من 200.",
  "booksCutover.csv.tooManyLines": "أحد المتاجر فيه أكثر من 5000 سطر.",
  "booksCutover.csv.tooManyRows": "عدد الأسطر أكثر من الحد المسموح.",

  "booksCutover.zeroCost.confirm": {
    zero: "لا أسطر بتكلفة صفرية.",
    one: "أؤكد أن سطرًا واحدًا تكلفته صفر عن قصد (صنف مجاني أو مشطوب).",
    two: "أؤكد أن سطرين تكلفتهما صفر عن قصد (أصناف مجانية أو مشطوبة).",
    few: "أؤكد أن {count} أسطر تكلفتها صفر عن قصد (أصناف مجانية أو مشطوبة).",
    many: "أؤكد أن {count} سطرًا تكلفتها صفر عن قصد (أصناف مجانية أو مشطوبة).",
    other: "أؤكد أن {count} سطر تكلفتها صفر عن قصد (أصناف مجانية أو مشطوبة).",
  },

  "booksCutover.totals.label": "توازن الدفعة",
  "booksCutover.totals.stock": "قيمة المخزون",
  "booksCutover.totals.receivables": "الذمم المدينة",
  "booksCutover.totals.payables": "الذمم الدائنة",
  "booksCutover.totals.journal": "صافي ميزان المراجعة (مدين ناقص دائن)",
  "booksCutover.totals.balanced": "الدفعة متوازنة.",
  "booksCutover.totals.unbalanced": "الدفعة غير متوازنة. الفرق:",

  "booksCutover.accountant.legend": "توقيع المحاسب",
  "booksCutover.accountant.name": "اسم المحاسب",
  "booksCutover.accountant.signedOn": "تاريخ التوقيع",
  "booksCutover.accountant.file": "الملف الموقّع",
  "booksCutover.accountant.fileHint":
    "تُحسب بصمة الملف (SHA-256) على هذا الجهاز وتُرسل وحدها؛ الملف نفسه لا يُرفع.",

  "booksCutover.block.date": "اختر تاريخ بدء الدفاتر: اليوم أو قبله.",
  "booksCutover.block.currency": "عملة الشركة ثلاثة أحرف لاتينية كبيرة (مثل EGP).",
  "booksCutover.block.rows": "صحّح الأسطر المذكورة في الملفات.",
  "booksCutover.block.empty": "أضف ملفًا واحدًا على الأقل فيه أسطر.",
  "booksCutover.block.zeroCost": "أكّد أسطر التكلفة الصفرية.",
  "booksCutover.block.unbalanced": "الدفعة غير متوازنة. راجع الملفات مع المحاسب.",
  "booksCutover.block.accountantName": "اكتب اسم المحاسب.",
  "booksCutover.block.signedOn": "اختر تاريخ توقيع المحاسب.",
  "booksCutover.block.reading": "انتظر حتى تكتمل قراءة الملفات المختارة، أو اخترها مرة أخرى.",
  "booksCutover.block.signedFile": "اختر الملف الذي وقّعه المحاسب.",

  "booksCutover.submit.saved":
    "أُرسلت الأرصدة الافتتاحية. يرحّلها نظام المحاسبة الآن، متجرًا بعد متجر.",
  "booksCutover.submit.changed":
    "تغيّرت الأرصدة الافتتاحية من جلسة أخرى. حُمّلت الحالة الحالية؛ لم يُسجَّل شيء.",
  "booksCutover.submit.alreadyPosted":
    "لهذه المؤسسة دفعة أُرسلت أو رُحّلت. التصحيح قيد تسوية في نظام المحاسبة. لم يُسجَّل شيء.",
  "booksCutover.submit.unbalanced": "رفض الخادم الدفعة لأنها غير متوازنة. لم يُسجَّل شيء.",
  "booksCutover.submit.productUnmapped":
    "صنف في المخزون الافتتاحي ليس له صنف في نظام المحاسبة بعد. اربطه أولًا. لم يُسجَّل شيء.",
  "booksCutover.submit.storeUnmapped":
    "متجر في المخزون الافتتاحي ليس له مستودع في نظام المحاسبة بعد. اربطه أولًا. لم يُسجَّل شيء.",
  "booksCutover.submit.connectorNotReady":
    "موصّل نظام المحاسبة لا يقبل الأرصدة الافتتاحية بعد. حدّثه ثم أعد الإرسال. لم يُسجَّل شيء.",
  "booksCutover.submit.ownerRequired": "يرسل الأرصدة الافتتاحية مالك المؤسسة فقط. لم يُسجَّل شيء.",
  "booksCutover.submit.forbidden": "رُفض الطلب. لم يُسجَّل شيء.",
  "booksCutover.submit.inProgress":
    "الإرسال السابق ما زال قيد المعالجة. أعد المحاولة بعد لحظات؛ الإرسال نفسه آمن.",
  "booksCutover.submit.rateLimited":
    "طلبات كثيرة في وقت قصير. أعد المحاولة بعد قليل؛ الإرسال نفسه آمن.",
  "booksCutover.submit.rejected": "رفض الخادم الدفعة (الحالة {status}). لم يُسجَّل شيء.",
  "booksCutover.submit.failed":
    "لم يصل رد، فلا يُعرف إن كانت الدفعة سُجّلت. إعادة الإرسال بالملفات نفسها آمنة.",
};
