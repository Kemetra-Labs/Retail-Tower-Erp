/**
 * Arabic copy for the tenant's VAT registration switch (RT-1694).
 *
 * Glossary (as `purchasing.ts`): «ضريبة القيمة المضافة»; the switch is
 * «التسجيل في ضريبة القيمة المضافة»: on → «مسجَّلة», off → «غير مسجَّلة».
 * The ERP site is «نظام المحاسبة (ERPNext)». Verbs (UX-12.7): تسجيل / إلغاء
 * التسجيل name the action; تأكيد crosses the consequence boundary. No fiscal
 * readiness claim: the copy states what changes and who confirmed it.
 */
export const vatSetting = {
  "vatSetting.title": "التسجيل في ضريبة القيمة المضافة",
  "vatSetting.sub.manage":
    "يحدد إن كانت المبيعات التي تُرحَّل إلى نظام المحاسبة تُحتسب عليها ضريبة القيمة المضافة. يغيّره مالك المؤسسة فقط بعد مراجعة المحاسب.",
  "vatSetting.sub.view": "للعرض فقط. يغيّره مالك المؤسسة.",
  "vatSetting.loadingNoun": "إعداد ضريبة القيمة المضافة",
  "vatSetting.loadFailed": "تعذّر تحميل إعداد ضريبة القيمة المضافة.",
  "vatSetting.sessionExpired": "انتهت جلستك. سجّل الدخول مرة أخرى.",
  "vatSetting.retry": "إعادة المحاولة",

  "vatSetting.field.state": "الحالة",
  "vatSetting.field.changed": "آخر تغيير",
  "vatSetting.field.apply": "في نظام المحاسبة",
  "vatSetting.state.on": "مسجَّلة",
  "vatSetting.state.off": "غير مسجَّلة",
  "vatSetting.changed.never": "لم يتغيّر منذ إنشاء المؤسسة (غير مسجَّلة افتراضيًا).",
  "vatSetting.changed.at": "{at}، بواسطة",
  "vatSetting.changed.reason": "السبب:",

  "vatSetting.apply.not_provisioned": "لم يُنشأ موقع المؤسسة في نظام المحاسبة بعد.",
  "vatSetting.apply.pending": "بانتظار تطبيقه في نظام المحاسبة.",
  "vatSetting.apply.applied": "طُبِّق في نظام المحاسبة في {at}.",
  "vatSetting.apply.failed": "لم يُطبَّق في نظام المحاسبة.",
  "vatSetting.apply.unknown": "حالة غير معروفة:",

  "vatSetting.turnOn": "تسجيل المؤسسة…",
  "vatSetting.turnOff": "إلغاء التسجيل…",

  "vatSetting.form.label": "تغيير التسجيل في ضريبة القيمة المضافة",
  "vatSetting.form.toOn": "ستصبح المؤسسة مسجَّلة في ضريبة القيمة المضافة.",
  "vatSetting.form.toOff": "ستصبح المؤسسة غير مسجَّلة في ضريبة القيمة المضافة.",
  "vatSetting.warning.title": "راجِع هذا التغيير مع محاسبك أولًا",
  "vatSetting.warning.body":
    "يغيّر هذا طريقة احتساب الضريبة على كل بيع يُرحَّل إلى نظام المحاسبة من الآن. المبيعات المرحَّلة سابقًا لا تتغيّر. لا تغيّره إلا بعد أن يراجعه محاسب المؤسسة.",
  "vatSetting.form.reason": "السبب",
  "vatSetting.form.reasonHint": "حتى {max} حرف، بلا بيانات شخصية. يظهر في سجل التغييرات.",
  "vatSetting.form.reasonRequired": "اكتب سببًا للتغيير.",
  "vatSetting.form.accountantConfirmed": "راجع محاسب المؤسسة هذا التغيير.",
  "vatSetting.form.confirmRequired": "أكّد أن المحاسب راجع التغيير قبل الإرسال.",
  "vatSetting.form.submitOn": "تأكيد التسجيل",
  "vatSetting.form.submitOff": "تأكيد إلغاء التسجيل",
  "vatSetting.form.cancel": "إلغاء",

  "vatSetting.saved.on": "سُجِّلت المؤسسة في ضريبة القيمة المضافة. يُطبَّق في نظام المحاسبة قريبًا.",
  "vatSetting.saved.off":
    "أُلغي تسجيل المؤسسة في ضريبة القيمة المضافة. يُطبَّق في نظام المحاسبة قريبًا.",
  "vatSetting.changed409":
    "غيّر شخص آخر هذا الإعداد للتو. لم يُسجَّل شيء، والحالة أدناه مقروءة من الخادم من جديد.",
  "vatSetting.unchanged": "الإعداد على هذه القيمة بالفعل. لم يُسجَّل شيء.",
  "vatSetting.ownerRequired": "مالك المؤسسة فقط يغيّر هذا الإعداد. لم يُسجَّل شيء.",
  "vatSetting.forbidden": "تغيير هذا الإعداد غير متاح لك. لم يُسجَّل شيء.",
  "vatSetting.unavailable": "إعداد ضريبة القيمة المضافة غير متاح الآن. لم يُسجَّل شيء.",
  "vatSetting.inProgress": "الطلب نفسه ما زال قيد المعالجة. انتظر قليلًا ثم أعد الإرسال.",
  "vatSetting.rateLimited": "طلبات كثيرة في وقت قصير. انتظر قليلًا ثم أعد المحاولة.",
  "vatSetting.rateLimitedFor": {
    zero: "طلبات كثيرة في وقت قصير. أعد المحاولة بعد {count} ثانية.",
    one: "طلبات كثيرة في وقت قصير. أعد المحاولة بعد ثانية واحدة.",
    two: "طلبات كثيرة في وقت قصير. أعد المحاولة بعد ثانيتين.",
    few: "طلبات كثيرة في وقت قصير. أعد المحاولة بعد {count} ثوانٍ.",
    many: "طلبات كثيرة في وقت قصير. أعد المحاولة بعد {count} ثانية.",
    other: "طلبات كثيرة في وقت قصير. أعد المحاولة بعد {count} ثانية.",
  },
  "vatSetting.rejected": "رفض الخادم الأمر (الحالة {status}). لم يُسجَّل شيء.",
  "vatSetting.code": "الرمز: {code}",
  "vatSetting.failed":
    "لم يصل أي رد، فلا يُعرف إن كان الإعداد قد تغيّر. إعادة الإرسال بالقيمة والسبب نفسيهما آمنة.",
};
