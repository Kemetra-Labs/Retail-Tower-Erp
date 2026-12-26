import type { Messages } from "../types";

/**
 * Arabic copy for the categories view (RTV-165).
 *
 * Glossary: Category → «الفئة» (pl. «الفئات»), as in the import messages; Item → «صنف». Verbs:
 * «إضافة» creates, «تغيير الاسم» renames, «إيقاف» retires.
 */
export const categories = {
  // --- List -----------------------------------------------------------------
  "categories.list.scopePrompt": "اختر مؤسسة لإدارة فئاتها.",
  "categories.list.create": "إضافة فئة",
  "categories.list.caption": "الفئات، مرتبة بالاسم",
  "categories.list.empty": "لا توجد فئات في هذه المؤسسة بعد.",
  "categories.list.loadFailed": "تعذّر تحميل الفئات.",
  "categories.list.col.name": "الاسم",
  "categories.list.col.updated": "آخر تحديث",
  "categories.list.col.actions": "الإجراءات",
  "categories.list.rename": "تغيير الاسم",
  "categories.list.renameLabel": "تغيير اسم الفئة {name}",
  "categories.list.retire": "إيقاف",
  "categories.list.retireLabel": "إيقاف الفئة {name}",

  // --- Form -----------------------------------------------------------------
  "categories.form.createTitle": "إضافة فئة",
  "categories.form.renameTitle": "تغيير اسم الفئة",
  "categories.form.name": "الاسم",
  "categories.form.nameHint": "حتى {max} حرفًا. لا يتكرر الاسم بين فئات المؤسسة.",
  "categories.form.nameRequired": "اكتب اسم الفئة.",
  "categories.form.nameTooLong": "اسم الفئة أطول من الحد المسموح.",
  "categories.form.nameTaken": "توجد فئة بهذا الاسم بالفعل.",
  "categories.form.saveCreate": "إضافة الفئة",
  "categories.form.saveRename": "حفظ الاسم",
  "categories.form.retireTitle": "إيقاف الفئة",
  "categories.form.retireBody":
    "تخرج الفئة الموقوفة من قوائم الفئات ولا يمكن استخدامها مرة أخرى. لا يمكن إيقاف فئة ما زالت أصناف أو عروض تستخدمها.",
  "categories.form.saveRetire": "إيقاف الفئة",
  "categories.form.inUse":
    "ما زالت أصناف أو عروض تستخدم هذه الفئة. انقل أصنافها إلى فئة أخرى وأنهِ عروضها أولًا.",
  "categories.form.inUseProducts": "عرض أصنافها",

  // --- Write outcomes ---------------------------------------------------------
  "categories.write.error.validation": "رفض الخادم الطلب. راجعه وحاول مرة أخرى.",
  "categories.write.error.session": "انتهت الجلسة. سجّل الدخول من جديد.",
  "categories.write.error.forbidden": "ليس لديك صلاحية تعديل الفئات.",
  "categories.write.error.rateLimited": "طلبات كثيرة. انتظر قليلًا ثم حاول مرة أخرى.",
  "categories.write.error.gone": "لم تعد هذه الفئة موجودة. أُعيد تحميل القائمة.",
  "categories.write.error.uncertain":
    "لم يصل رد واضح، وقد يكون الطلب قد نُفّذ. اضغط الزر مرة أخرى؛ لن يتكرر التنفيذ.",
  "categories.write.error.generic": "تعذّر حفظ الفئة. حاول مرة أخرى.",
} satisfies Messages;
