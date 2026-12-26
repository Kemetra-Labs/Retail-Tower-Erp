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
    "تدخل دفاتر المؤسسة السابقة إلى نظام المحاسبة في تاريخ واحد: المخزون المعدود بتكلفته، والفواتير المفتوحة، وميزان المراجعة الافتتاحي الذي وقّعه المحاسب. يرسلها المالك فقط.",
  "booksCutover.sub.view": "للعرض فقط. يرسل الأرصدة الافتتاحية المالك.",
  "booksCutover.unavailable": "الأرصدة الافتتاحية غير متاحة لهذه المؤسسة.",
  "booksCutover.sessionExpired": "انتهت جلستك. سجّل الدخول مرة أخرى.",
  "booksCutover.loadFailed": "تعذّر تحميل حالة الأرصدة الافتتاحية.",
  "booksCutover.retry": "إعادة المحاولة",
  "booksCutover.loadingNoun": "حالة الأرصدة الافتتاحية",
  "booksCutover.statusTitle": "الحالة",
  "booksCutover.corrections":
    "أُرسلت الأرصدة الافتتاحية. أي تصحيح بعد ذلك قيد تسوية يسجّله المحاسب في نظام المحاسبة، وليس دفعة ثانية.",
  "booksCutover.stillPosting":
    "أُرسلت الأرصدة الافتتاحية. انتظر ترحيل كل الأجزاء قبل أي تصحيح. وإذا رُفض جزء فمعالجته من هذه الصفحة.",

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
  "booksCutover.stores.heldForOpening": "مبيعات بانتظار دخول الأرصدة الافتتاحية",
  "booksCutover.stores.held": "مبيعات بانتظار مخزونه الافتتاحي",

  "booksCutover.form.label": "إرسال الأرصدة الافتتاحية",
  "booksCutover.form.warnTitle": "تُرسل مرة واحدة",
  "booksCutover.form.warnBody":
    "بعد الإرسال تُرحَّل الأرصدة إلى نظام المحاسبة بتاريخ البدء، ولا تُرسل دفعة ثانية إلا إذا رفض النظام هذه الدفعة. راجع الملفات مع المحاسب قبل الإرسال.",
  "booksCutover.form.cutoverDate": "تاريخ بدء الدفاتر",
  "booksCutover.form.cutoverDateHint": "اليوم الأول للدفاتر في نظام المحاسبة؛ اليوم أو قبله.",
  "booksCutover.form.startDateHint": "تاريخ بدء الدفاتر المسجّل لهذه المؤسسة. لا يتغيّر من هنا.",
  "booksCutover.form.currency": "عملة الشركة",
  "booksCutover.form.submit": "إرسال الأرصدة الافتتاحية",

  "booksCutover.form.replaceTitle": "أرسل الأرصدة المصحّحة كاملة",
  "booksCutover.form.replaceBody":
    "الأرصدة المصحّحة تحل محل المرفوضة. أرسل كل الملفات من جديد بتوقيع جديد من المحاسب، وليس الجزء المرفوض وحده. المخزون الذي رُحّل لا يُرحَّل مرتين.",
  "booksCutover.form.submitCorrected": "إرسال الأرصدة المصحّحة",

  "booksCutover.wait.title": "لا يصل شيء إلى ERPNext قبل دخول الأرصدة الافتتاحية",
  "booksCutover.wait.titleOver": "دخلت الأرصدة الافتتاحية",
  "booksCutover.wait.body":
    "تستمر المبيعات وباقي العمل كالمعتاد. تنتظر مستنداتها هنا، ثم تُرسل تلقائيًا بعد ترحيل الأرصدة الافتتاحية كلها. هذا انتظار مقصود، وليس عطلًا في الاتصال.",
  "booksCutover.wait.bodyOver":
    "تصل المستندات إلى ERPNext كالمعتاد منذ ترحيل الأرصدة الافتتاحية كلها.",
  "booksCutover.wait.startDate": "تاريخ بدء الدفاتر:",
  "booksCutover.wait.days": {
    zero: "اليوم",
    one: "مرّ يوم واحد",
    two: "مرّ يومان",
    few: "مرّت {count} أيام",
    many: "مرّ {count} يومًا",
    other: "مرّ {count} يوم",
  },
  "booksCutover.wait.since": "بدأ الانتظار: {at}",
  "booksCutover.wait.waiting": {
    zero: "لا توجد مستندات منتظرة.",
    one: "مستند واحد ينتظر.",
    two: "مستندان ينتظران.",
    few: "{count} مستندات تنتظر.",
    many: "{count} مستندًا تنتظر.",
    other: "{count} مستند تنتظر.",
  },
  "booksCutover.wait.olderNotSent":
    "ما كان منها من قبل تاريخ البدء لا يُرسل، بل يُقفل عند إرسال الأرصدة الافتتاحية.",
  "booksCutover.wait.closed": {
    zero: "لا توجد مستندات من قبل تاريخ البدء.",
    one: "مستند واحد من قبل تاريخ البدء لن يُرسل: الأرصدة الافتتاحية تشمله.",
    two: "مستندان من قبل تاريخ البدء لن يُرسلا: الأرصدة الافتتاحية تشملهما.",
    few: "{count} مستندات من قبل تاريخ البدء لن تُرسل: الأرصدة الافتتاحية تشملها.",
    many: "{count} مستندًا من قبل تاريخ البدء لن تُرسل: الأرصدة الافتتاحية تشملها.",
    other: "{count} مستند من قبل تاريخ البدء لن تُرسل: الأرصدة الافتتاحية تشملها.",
  },
  "booksCutover.wait.returns": {
    zero: "لا توجد مرتجعات أو إلغاءات لمبيعات أقدم.",
    one: "مرتجع أو إلغاء واحد تم بعد تاريخ البدء لعملية بيع أقدم لن يُرسل، ولا تشمله الأرصدة الافتتاحية. يسجّل المحاسب مبلغه في ERPNext يدويًا، ويصحّح الجرد كميته.",
    two: "مرتجعان أو إلغاءان تمّا بعد تاريخ البدء لمبيعات أقدم لن يُرسلا، ولا تشملهما الأرصدة الافتتاحية. يسجّل المحاسب مبلغيهما في ERPNext يدويًا، ويصحّح الجرد كمياتهما.",
    few: "{count} مرتجعات أو إلغاءات تمّت بعد تاريخ البدء لمبيعات أقدم لن تُرسل، ولا تشملها الأرصدة الافتتاحية. يسجّل المحاسب مبالغها في ERPNext يدويًا، ويصحّح الجرد كمياتها.",
    many: "{count} مرتجعًا أو إلغاءً تمّت بعد تاريخ البدء لمبيعات أقدم لن تُرسل، ولا تشملها الأرصدة الافتتاحية. يسجّل المحاسب مبالغها في ERPNext يدويًا، ويصحّح الجرد كمياتها.",
    other:
      "{count} مرتجع أو إلغاء تمّت بعد تاريخ البدء لمبيعات أقدم لن تُرسل، ولا تشملها الأرصدة الافتتاحية. يسجّل المحاسب مبالغها في ERPNext يدويًا، ويصحّح الجرد كمياتها.",
  },
  "booksCutover.wait.block":
    "الإرسال متوقف حتى تكتمل الشروط المذكورة أعلاه. تتحدّث هذه الصفحة وحدها، وتبقى ملفاتك هنا.",

  "booksCutover.unmet.title": "المطلوب قبل الإرسال",
  "booksCutover.unmet.startDayNotBegun":
    "لم يبدأ يوم بدء الدفاتر بعد في كل المتاجر. انتظر حتى يبدأ.",
  "booksCutover.unmet.storeUnmapped": "متجر ليس له مستودع في ERPNext. اربطه من صفحة الربط.",
  "booksCutover.unmet.storeTimeZoneDiffers":
    "المنطقة الزمنية لمتجر تختلف عن المنطقة الزمنية لموقع ERPNext، أو لم يُبلغ عنها حديثًا. طابق بينهما.",
  "booksCutover.unmet.connectorNotSingle":
    "لا يوجد اتصال نشط واحد بالضبط بنظام المحاسبة. أبقِ واحدًا فقط، ثم انتظر 15 دقيقة.",
  "booksCutover.unmet.openingKindsNotAccepted":
    "موصّل نظام المحاسبة غير متصل أو لا يقبل الأرصدة الافتتاحية. وصّله أو حدّثه.",
  "booksCutover.unmet.connectorUpdateNeeded":
    "موصّل نظام المحاسبة لا يستطيع التحقق من أن دفاتر ERPNext فارغة. حدّثه، ثم افحص ERPNext.",
  "booksCutover.unmet.erpHistoryUnknown":
    "لا يُعرف إن كانت دفاتر ERPNext فارغة. افحص ERPNext؛ يسري الفحص 15 دقيقة.",
  "booksCutover.unmet.erpHistoryExists":
    "دفاتر ERPNext ليست فارغة. ألغِ المستندات الموجودة فيها هناك، ومنها فواتير نقطة البيع غير المجمّعة، ثم أعد الفحص.",
  "booksCutover.unmet.fiscalYearUnknown":
    "لا يُعرف إن كانت السنوات المالية في ERPNext تشمل كل التواريخ. افحص ERPNext.",
  "booksCutover.unmet.fiscalYearMissing":
    "لا توجد سنة مالية في ERPNext لتاريخ البدء أو لتاريخ فاتورة قديمة. أنشئها هناك، ثم أعد الفحص.",
  "booksCutover.unmet.saleEffectsOn":
    "المبيعات تغيّر المخزون بالفعل، ويجب أن يبقى ذلك متوقفًا حتى دخول الأرصدة. تواصل مع الدعم.",
  "booksCutover.unmet.trackedSellingOn":
    "البيع بالدفعة مفعّل، ويجب أن يبقى متوقفًا حتى دخول الأرصدة. تواصل مع الدعم.",
  "booksCutover.unmet.purchasesBeforeStart":
    "عملية شراء من قبل تاريخ البدء موجّهة إلى ERPNext. تواصل مع الدعم.",
  "booksCutover.unmet.transfersOnTheWay":
    "بضاعة كانت في الطريق بين متجرين عند بدء الدفاتر لم تُؤكَّد كلها، أو أن كميتها في المخزون الافتتاحي للمتجر المستلم أقل مما كان في الطريق إليه.",
  "booksCutover.unmet.other": "شرط لا تعرفه هذه النسخة من الصفحة. أعد تحميل الصفحة.",
  "booksCutover.unmet.days": "تواريخ بلا سنة مالية:",

  "booksCutover.goods.title": "بضاعة كانت في الطريق عند بدء الدفاتر",
  "booksCutover.goods.body":
    "لم تكن هذه البضاعة على رف أي من المتجرين عند العدّ. يجب أن يشملها المخزون الافتتاحي للمتجر المستلم، حتى لو وصلت بعد ذلك.",
  "booksCutover.goods.route": "من {from} إلى {to}، شُحنت في {at}",
  "booksCutover.goods.unnamed": "تظهر هنا أسماء أول 30 صنفًا فقط، ويظهر الباقي برمزه.",
  "booksCutover.goods.confirm": "أؤكد أن هذه الكميات محسوبة في المخزون الافتتاحي للمتجر المستلم.",

  "booksCutover.short.caption": "المخزون الافتتاحي أقل مما كان في الطريق",
  "booksCutover.short.product": "الصنف",
  "booksCutover.short.onTheWay": "كان في الطريق",
  "booksCutover.short.opening": "في الملف المرسل",

  "booksCutover.old.caption": "مستندات في ERPNext من قبل تاريخ البدء",
  "booksCutover.old.advice":
    "الأرصدة الافتتاحية تشمل هذه المستندات، فبقاؤها يحسبها مرتين. ألغِها في ERPNext إن لم تكن ملغاة. تبقى مذكورة هنا بعد إلغائها.",

  "booksCutover.recovery.title": "معالجة الأرصدة المرفوضة",
  "booksCutover.recovery.nextLabel": "الخطوة التالية:",
  "booksCutover.recovery.next.partsWaiting":
    "انتظر. ما زال جزء بانتظار نظام المحاسبة. تتحدّث هذه الصفحة وحدها.",
  "booksCutover.recovery.next.connectorNotSingle":
    "أبقِ اتصالًا نشطًا واحدًا فقط بنظام المحاسبة، ثم انتظر 15 دقيقة. قبل ذلك لا يُعرف يقينًا أي موقع يجيب.",
  "booksCutover.recovery.next.lookNeeded":
    "افحص نظام المحاسبة (ERPNext). يسري الفحص 15 دقيقة، وبشرط أن يُطلب بعد آخر تغيير في أي جزء.",
  "booksCutover.recovery.next.documentsUnsettled":
    "عالج المستندات المذكورة أدناه في ERPNext، ثم أعد الفحص. لا يلغيها Retail Tower.",
  "booksCutover.recovery.next.ready": "لا يوجد ما يمنع. يمكن للمالك إرسال الأرصدة المصحّحة الآن.",
  "booksCutover.recovery.next.unknown":
    "لا يمكن استبدال الأرصدة بعد، لسبب لا تعرفه هذه النسخة. أعد تحميل الصفحة.",
  "booksCutover.recovery.block.partsWaiting":
    "الإرسال متوقف: ما زال جزء بانتظار نظام المحاسبة. تبقى ملفاتك هنا.",
  "booksCutover.recovery.block.connectorNotSingle":
    "الإرسال متوقف: لا يُعرف يقينًا أي موقع محاسبة يجيب. تبقى ملفاتك هنا.",
  "booksCutover.recovery.block.lookNeeded":
    "الإرسال متوقف حتى يُفحص نظام المحاسبة. تبقى ملفاتك هنا.",
  "booksCutover.recovery.block.documentsUnsettled":
    "الإرسال متوقف حتى تُعالَج المستندات أعلاه ويُعاد الفحص. تبقى ملفاتك هنا.",
  "booksCutover.recovery.ways":
    "إذا كانت كل الملفات صحيحة، فأصلح السبب في نظام المحاسبة ثم أعد إرسال الجزء المرفوض. وإذا كان ملف منها خاطئًا، أو أُلغي مستند من هذا الجزء، فأرسل الأرصدة المصحّحة كاملة بدلًا من ذلك.",
  "booksCutover.recovery.listed": "المعروض أول {listed} من {total}.",

  "booksCutover.look.ask": "فحص ERPNext",
  "booksCutover.look.awaited": "جارٍ الفحص. يصل الرد عادةً خلال دقيقة أو دقيقتين.",
  "booksCutover.look.awaitedTooEarly":
    "يوجد فحص جارٍ، لكنه طُلب قبل آخر تغيير فلن يُحتسب. انتظر انتهاءه (5 دقائق على الأكثر)، ثم أعد الفحص.",
  "booksCutover.look.missed":
    "انتهى آخر فحص بلا رد يُحتسب. أعد الفحص؛ وإن تكرر ذلك فراجع الاتصال بنظام المحاسبة.",
  "booksCutover.look.lost": "تعذّر معرفة هل انتهى الفحص. أعد الفحص.",
  "booksCutover.look.failed": "تعذّر طلب الفحص. حاول مرة أخرى.",
  "booksCutover.look.unknown": "لم يصل رد واضح، فلا يُعرف إن كان الفحص قد طُلب. إعادة الطلب آمنة.",
  "booksCutover.look.rateLimited": "طلبات كثيرة في وقت قصير. حاول مرة أخرى بعد قليل.",
  "booksCutover.look.lookedAt": "وقت الفحص: {at}",
  "booksCutover.look.keptWrong":
    "إن كان المخزون المُرحَّل نفسه خاطئًا، ولم يُسجَّل بعده في ERPNext أي بيع أو استلام أو نقل في ذلك المتجر، فألغِ مستنده هناك ثم أعد الفحص؛ عندها ترسله الأرصدة المصحّحة من جديد. وإلا فلا تلغِه: اترك أسطره كما هي واطلب من المحاسب تصحيحه.",
  "booksCutover.look.kept": {
    zero: "لا يبقى أي جزء مخزون مُرحَّل.",
    one: "يبقى جزء مخزون مُرحَّل واحد. اترك أسطره وتاريخ البدء والعملة كما هي في الملف المصحّح.",
    two: "يبقى جزءا مخزون مُرحَّلان. اترك أسطرهما وتاريخ البدء والعملة كما هي في الملف المصحّح.",
    few: "تبقى {count} أجزاء مخزون مُرحَّلة. اترك أسطرها وتاريخ البدء والعملة كما هي في الملف المصحّح.",
    many: "يبقى {count} جزء مخزون مُرحَّلًا. اترك أسطرها وتاريخ البدء والعملة كما هي في الملف المصحّح.",
    other: "يبقى {count} جزء مخزون مُرحَّل. اترك أسطرها وتاريخ البدء والعملة كما هي في الملف المصحّح.",
  },
  "booksCutover.look.gone": {
    zero: "لم يختفِ أي جزء مخزون مُرحَّل.",
    one: "جزء مخزون مُرحَّل واحد لم يعد في نظام المحاسبة. ترسل الأرصدة المصحّحة مخزونه من جديد.",
    two: "جزءا مخزون مُرحَّلان لم يعودا في نظام المحاسبة. ترسل الأرصدة المصحّحة مخزونهما من جديد.",
    few: "{count} أجزاء مخزون مُرحَّلة لم تعد في نظام المحاسبة. ترسل الأرصدة المصحّحة مخزونها من جديد.",
    many: "{count} جزء مخزون مُرحَّلًا لم تعد في نظام المحاسبة. ترسل الأرصدة المصحّحة مخزونها من جديد.",
    other: "{count} جزء مخزون مُرحَّل لم تعد في نظام المحاسبة. ترسل الأرصدة المصحّحة مخزونها من جديد.",
  },

  "booksCutover.part.caption": "الأجزاء المرفوضة",
  "booksCutover.part.part": "الجزء",
  "booksCutover.part.reason": "السبب",
  "booksCutover.part.action": "الإجراء",
  "booksCutover.part.stock": "المخزون الافتتاحي:",
  "booksCutover.part.ledger": "الفواتير وميزان المراجعة",
  "booksCutover.part.send": "إعادة إرسال هذا الجزء",
  "booksCutover.part.queued": "أُعيد إرسال الجزء، وهو بانتظار نظام المحاسبة.",
  "booksCutover.part.unchanged": "هذا الجزء مُرحَّل أو بانتظار الترحيل بالفعل. لم يُرسَل شيء من جديد.",
  "booksCutover.part.stillFailing": "لم يُرسَل الجزء: استُبدلت هذه الأرصدة. حُمّلت الحالة الحالية.",
  "booksCutover.part.unavailable": "لم تعد إعادة إرسال هذا الجزء متاحة. حُمّلت الحالة الحالية.",
  "booksCutover.part.rateLimited":
    "طلبات كثيرة في وقت قصير. لم يُرسَل الجزء. حاول مرة أخرى بعد قليل.",
  "booksCutover.part.rejected": "رفض الخادم إعادة إرسال هذا الجزء. لم يتغير شيء.",
  "booksCutover.part.earlierUnknown":
    "محاولة سابقة لإرسال هذا الجزء لم يصل لها رد واضح، فربما أُرسل. تابع الحالة.",
  "booksCutover.part.unknown":
    "لم يصل رد واضح، فلا يُعرف إن كان الجزء أُرسل من جديد. إعادة إرساله آمنة.",

  "booksCutover.parts.send": "إعادة إرسال كل الأجزاء المرفوضة",
  "booksCutover.parts.queued": "أُعيد إرسال الأجزاء المرفوضة، وهي بانتظار نظام المحاسبة.",
  "booksCutover.parts.unchanged": "لا يوجد جزء يمكن إعادة إرساله. لم يتغير شيء.",
  "booksCutover.parts.stillFailing": "لم تُرسَل الأجزاء: استُبدلت هذه الأرصدة. حُمّلت الحالة الحالية.",
  "booksCutover.parts.unavailable": "إعادة إرسال الأجزاء غير متاحة. حُمّلت الحالة الحالية.",
  "booksCutover.parts.rateLimited":
    "طلبات كثيرة في وقت قصير. لم تُرسَل الأجزاء. حاول مرة أخرى بعد قليل.",
  "booksCutover.parts.rejected": "رفض الخادم إعادة إرسال الأجزاء. لم يتغير شيء.",
  "booksCutover.parts.unknown":
    "لم يصل رد واضح، فلا يُعرف إن كانت الأجزاء أُرسلت من جديد. إعادة إرسالها آمنة.",

  "booksCutover.reason.accountNotAllowed":
    "حساب في ميزان المراجعة لا يقبل رصيدًا افتتاحيًا، أو أنه مجمّد.",
  "booksCutover.reason.billNumberRepeated": "رقم فاتورة مورد مكرر، ونظام المحاسبة لا يسمح بذلك.",
  "booksCutover.reason.booksNotEmpty":
    "في ERPNext قيد أو مستند ليس من هذه الأرصدة. ابحث عنه هناك في دفتر الأستاذ العام ودفتر المخزون وفي فواتير نقطة البيع غير المجمّعة وألغِه، ثم أعد إرسال الأجزاء المرفوضة.",
  "booksCutover.reason.closedPeriod": "التاريخ في فترة مغلقة أو خارج كل السنوات المالية.",
  "booksCutover.reason.controlAccount":
    "في ميزان المراجعة حساب ذمم مدينة أو دائنة أو مخزون؛ مكانها الملفات الأخرى.",
  "booksCutover.reason.costPrecision": "مبلغ كسوره العشرية أكثر مما يحفظه النظام.",
  "booksCutover.reason.currencyMismatch": "العملة ليست عملة الشركة.",
  "booksCutover.reason.invalidShape": "تعذّر على نظام المحاسبة قبول بيانات هذا الجزء.",
  "booksCutover.reason.notAStockItem": "صنف لا يُحفظ له مخزون.",
  "booksCutover.reason.notSubmitted": "لم يُكمل ERPNext تسجيل مستند في الحال.",
  "booksCutover.reason.stockNotFirst": "صنف له حركات مخزون سابقة في مستودع هذا المتجر.",
  "booksCutover.reason.partyConflict": "اسم عميل أو مورد مستخدم لطرف آخر.",
  "booksCutover.reason.partyNotAllowed": "عميل أو مورد موقوف.",
  "booksCutover.reason.quantityPrecision": "كمية كسورها العشرية أكثر مما يحفظه النظام.",
  "booksCutover.reason.reconciliationRequired":
    "قد يكون جزء منه موجودًا في نظام المحاسبة، أو أُلغي مستند منه هناك. راجعه أولًا.",
  "booksCutover.reason.retryBudgetExhausted": "تعذّر ترحيله بعد عدة محاولات. راجع ERPNext.",
  "booksCutover.reason.stockPartCancelled":
    "أُلغي مستند مخزون مُرحَّل من هذه الأرصدة. أرسل الأرصدة المصحّحة كاملة، حتى لو لم تتغير الملفات.",
  "booksCutover.reason.stockValueRounding": "يقرّب النظام قيمة المخزون بطريقة مختلفة.",
  "booksCutover.reason.temporaryOpeningNotZero": "حساب الافتتاح المؤقت لا ينتهي إلى صفر.",
  "booksCutover.reason.tooManyRows": "المستند فيه أكثر من 100 سطر.",
  "booksCutover.reason.trackedItem":
    "صنف متتبَّع بدفعات أو أرقام تسلسلية، ولا تدعمه الأرصدة الافتتاحية.",
  "booksCutover.reason.unmappedAccount": "حساب غير موجود أو معطّل أو حساب تجميعي.",
  "booksCutover.reason.unmappedWarehouse": "مستودع المتجر غير موجود أو لا يمكن استخدامه.",
  "booksCutover.reason.unmappedItem": "صنف غير موجود أو لا يقبل مخزونًا افتتاحيًا.",
  "booksCutover.reason.uomMismatch": "وحدة لا تطابق وحدة مخزون الصنف.",
  "booksCutover.reason.other": "رفضها نظام المحاسبة.",

  "booksCutover.document.caption": "مستندات تحتاج معالجة في ERPNext",
  "booksCutover.document.document": "المستند",
  "booksCutover.document.state": "الحالة",
  "booksCutover.document.todo": "المطلوب",
  "booksCutover.document.submitted": "مسجّل",
  "booksCutover.document.draft": "مسودة («مشروع» في ERPNext)",
  "booksCutover.document.inProgress": "قيد التنفيذ",
  "booksCutover.document.advice.wait": "انتظر حتى ينتهي منه ERPNext، ثم أعد الفحص.",
  "booksCutover.document.advice.draft":
    "إن كان صحيحًا فسجّله في ERPNext ثم أعد إرسال جزئه من هنا. وإن كان خاطئًا فاحذفه هناك.",
  "booksCutover.document.advice.draftLedger":
    "إذا كانت كل الملفات صحيحة فسجّله في ERPNext ثم أعد إرسال جزء الفواتير وميزان المراجعة من هنا. وإن كان في الملفات أي خطأ فاحذفه وألغِ كل المستندات الأخرى لهذا الجزء.",
  "booksCutover.document.advice.draftLeftover": "احذفه في ERPNext.",
  "booksCutover.document.advice.submitted":
    "إن كان صحيحًا فأعد إرسال جزئه من هنا. وإن كان خاطئًا فألغِه في ERPNext.",
  "booksCutover.document.advice.submittedLedger":
    "إذا كانت كل الملفات صحيحة فأعد إرسال جزء الفواتير وميزان المراجعة من هنا. وإن كان في الملفات أي خطأ فألغِ كل مستندات هذا الجزء في ERPNext، وليس هذا المستند وحده.",
  "booksCutover.document.advice.submittedLeftover": "ألغِه في ERPNext.",

  "booksCutover.changed.header": "يبقى المخزون المُرحَّل بالتاريخ والعملة اللذين رُحّل بهما:",
  "booksCutover.changed.caption": "الأسطر التي لم تعد مطابقة",
  "booksCutover.changed.item": "الصنف في ERPNext",
  "booksCutover.changed.posted": "المُرحَّل (الكمية × التكلفة)",
  "booksCutover.changed.sent": "في الملف المرسل",
  "booksCutover.changed.missing": "لا سطر لهذا الصنف",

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
  "booksCutover.csv.fromStart":
    "تاريخ الفاتورة في يوم بدء الدفاتر أو بعده. لا تدخل هنا إلا الفواتير الأقدم.",
  "booksCutover.csv.dueBeforePosting": "تاريخ الاستحقاق قبل تاريخ الفاتورة.",
  "booksCutover.csv.duplicateProduct": "الصنف مكرر في المتجر نفسه.",
  "booksCutover.csv.oneSide": "يجب أن يكون أحد الجانبين (مدين أو دائن) فقط أكبر من صفر.",
  "booksCutover.csv.tooManyStores": "عدد المتاجر أكثر من 200.",
  "booksCutover.csv.tooManyLines": "أحد المتاجر فيه أكثر من 5000 سطر.",
  "booksCutover.csv.tooManyRows": "عدد الأسطر أكثر من الحد المسموح.",
  "booksCutover.csv.tooManyJournalRows":
    "يحتاج ميزان المراجعة إلى أكثر من 100 سطر في نظام المحاسبة (يُضاف سطر إذا اختلف المدين عن الدائن). ادمج بعض الحسابات.",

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
  "booksCutover.block.transfers": "أكّد كل بضاعة كانت في الطريق عند بدء الدفاتر.",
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
    "دفعة هذه المؤسسة رُحّلت، أو ما زال جزء منها بانتظار الترحيل. انتظر الحالة أدناه. بعد ترحيل كل الأجزاء فقط يكون التصحيح قيد تسوية في نظام المحاسبة. لم يُسجَّل شيء.",
  "booksCutover.submit.unbalanced": "رفض الخادم الدفعة لأنها غير متوازنة. لم يُسجَّل شيء.",
  "booksCutover.submit.productUnmapped":
    "صنف في المخزون الافتتاحي ليس له صنف في نظام المحاسبة بعد. اربطه أولًا. لم يُسجَّل شيء.",
  "booksCutover.submit.storeUnmapped":
    "متجر في المخزون الافتتاحي ليس له مستودع في نظام المحاسبة بعد. اربطه أولًا. لم يُسجَّل شيء.",
  "booksCutover.submit.connectorNotReady":
    "موصّل نظام المحاسبة لا يقبل الأرصدة الافتتاحية بعد. حدّثه ثم أعد الإرسال. لم يُسجَّل شيء.",
  "booksCutover.submit.itemRepeated":
    "سطران يصلان إلى الصنف نفسه في المستودع نفسه في نظام المحاسبة: صنفان في متجر واحد، أو متجران يشتركان في مستودع. صحّح الربط أو ادمج السطرين. لم يُسجَّل شيء.",
  "booksCutover.submit.lookNeeded":
    "لم يعد آخر فحص لنظام المحاسبة ساريًا. أعد فحص ERPNext ثم أرسل. لم يُسجَّل شيء.",
  "booksCutover.submit.documentsUnsettled":
    "ما زالت في نظام المحاسبة مستندات تجب معالجتها أولًا. لم يُسجَّل شيء.",
  "booksCutover.submit.startMismatch":
    "تاريخ بدء الدفاتر ليس التاريخ المسجّل لهذه المؤسسة. استخدم التاريخ المسجّل. لم يُسجَّل شيء.",
  "booksCutover.submit.preconditionsUnmet":
    "لم تُقبل الأرصدة الافتتاحية لأن شروطًا لم تكتمل. المطلوب مذكور أدناه. أكمله ثم أرسل من جديد. لم يُسجَّل شيء.",
  "booksCutover.submit.postedPartChanged":
    "الملف المرسل لا يطابق مخزونًا رُحّل بالفعل. إما أن سطرًا تغيّر، أو أن صنفًا أو متجرًا رُبط بغير ما كان. أعد السطر أو الربط كما كان. وإن كان المخزون المُرحَّل نفسه خاطئًا، فألغِ مستنده في ERPNext ثم أعد الفحص، بشرط ألا يكون قد سُجّل بعده هناك أي بيع أو استلام أو نقل في ذلك المتجر؛ وإلا يصححه المحاسب. لم يُسجَّل شيء.",
  "booksCutover.submit.ownerRequired": "يرسل الأرصدة الافتتاحية المالك فقط. لم يُسجَّل شيء.",
  "booksCutover.submit.forbidden": "رُفض الطلب. لم يُسجَّل شيء.",
  "booksCutover.submit.inProgress":
    "الإرسال السابق ما زال قيد المعالجة. أعد المحاولة بعد لحظات؛ الإرسال نفسه آمن.",
  "booksCutover.submit.rateLimited":
    "طلبات كثيرة في وقت قصير. أعد المحاولة بعد قليل؛ الإرسال نفسه آمن.",
  "booksCutover.submit.rejected": "رفض الخادم الدفعة (الحالة {status}). لم يُسجَّل شيء.",
  "booksCutover.submit.earlierUnknown":
    "هذا عن المحاولة الأخيرة فقط. إرسال سابق لم يصل له رد، فربما سُجّلت ملفاته. راجع الحالة أدناه قبل الإرسال من جديد.",
  "booksCutover.submit.failed":
    "لم يصل رد، فلا يُعرف إن كانت الدفعة سُجّلت. إعادة الإرسال بالملفات نفسها آمنة.",
  "booksCutover.older.title": "المفتوح من قبل بدء الدفاتر",
  "booksCutover.older.body":
    "سجّل Retail Tower هذه المشتريات ولم يرسلها إلى ERPNext. تُضاف إلى الأرصدة الافتتاحية كما هي هنا، فلا تكررها في ملف الموردين.",
  "booksCutover.older.loading": "جارٍ قراءة المشتريات السابقة لبدء الدفاتر.",
  "booksCutover.older.loadFailed": "تعذّر تحميل المشتريات السابقة لبدء الدفاتر.",
  "booksCutover.older.supplier": "المورّد",
  "booksCutover.older.number": "رقم الفاتورة",
  "booksCutover.older.date": "تاريخ الفاتورة",
  "booksCutover.older.due": "تاريخ الاستحقاق",
  "booksCutover.older.left": "المتبقي للسداد",
  "booksCutover.older.unbilled": "بضاعة استُلمت قبل البدء ولم تُفوتر بعد:",
  "booksCutover.older.repeated": "ملف الموردين يكرر فواتير مضافة بالفعل. احذفها من الملف:",
  "booksCutover.older.confirm": "أؤكد أن أرقام المحاسب تشمل هذه المبالغ.",
  "booksCutover.older.unbilledNow": "البضاعة المستلمة غير المفوترة الآن:",
  "booksCutover.older.problem.missing": "غير موجودة فيما أُرسل. المتبقي للسداد:",
  "booksCutover.older.problem.different": "أُرسلت بمورّد أو تاريخ أو مبلغ مختلف. المتبقي للسداد:",
  "booksCutover.older.problem.notOpen": "لم تعد مفتوحة. أعد تحميل الصفحة.",
  "booksCutover.unmet.olderPurchasesDiffer":
    "تغيّرت المشتريات السابقة لبدء الدفاتر. راجع القائمة أدناه وأكّدها مرة أخرى، وراجع التوازن مع المحاسب.",
  "booksCutover.unmet.olderReturnWaiting":
    "بضاعة اشتُريت قبل البداية رُدّت للمورد وما زال المرتجع ينتظر الموافقة. وافق عليه أو ارفضه ثم أرسل من جديد.",
  "booksCutover.unmet.stockOnHand":
    "يوجد مخزون في أحد المتاجر، فهناك ما يُفتتح. أرسل المخزون الافتتاحي.",
  "booksCutover.nothing.confirm":
    "لا يوجد ما يُفتتح: لا مخزون ولا ديون لنا أو علينا ولا أرصدة. لن يُرسل شيء إلى ERPNext، ولا يمكن تغيير ذلك لاحقًا.",
  "booksCutover.totals.unbilled": "بضاعة مستلمة غير مفوترة",
  "booksCutover.block.older": "أكّد المبالغ المفتوحة من قبل بدء الدفاتر.",
  "booksCutover.block.olderRepeated": "احذف من ملف الموردين الفواتير المضافة بالفعل.",
  "booksCutover.block.olderUnread": "لم تُحمَّل بعد المشتريات السابقة لبدء الدفاتر.",
  "booksCutover.block.tooManyPayables": "أكثر من 1000 فاتورة مورّد، مع المضافة من قبل البدء.",
};
