import type { Messages } from "../types";

/**
 * Arabic copy for the inventory read views (RT-728): the store picker, a
 * store's stock locations and movement ledger, and one product's on-hand and
 * tracking identities. Reads only.
 *
 * Glossary: movement → «حركة مخزون»; on-hand → «الرصيد الفعلي»; sellable →
 * «القابل للبيع»; stock location → «موقع التخزين»; ad-hoc movement → «حركة بلا
 * منتج». Traps: Unknown is «غير معروف», never «٠»; this on-hand is Retail
 * Tower's derived balance, never «رصيد ERPNext الدفتري».
 */
export const inventory = {
  // --- Navigation (under the Inventory section) ----------------------------------
  "inventory.nav.label": "حركات المخزون",
  "inventory.counts.link": "جرد المخزون في هذا المتجر",

  // --- Shared states ----------------------------------------------------------
  "inventory.scopePrompt": "اختر مستأجرًا من شريط النطاق لعرض المخزون.",
  "inventory.retry": "إعادة المحاولة",
  "inventory.inlineError": "تعذّر تحديث هذا القسم. المعروض من آخر قراءة ناجحة.",
  "inventory.error.session": "انتهت جلستك. سجّل الدخول مرة أخرى.",
  "inventory.error.forbidden": "هذا القسم غير متاح لدورك.",
  "inventory.error.rejected": "رفض الخادم هذا الطلب.",
  "inventory.error.rateLimited": "طلبات كثيرة في وقت قصير. انتظر قليلًا ثم أعد المحاولة.",
  "inventory.error.keyConflict":
    "استُخدم مفتاح هذه المحاولة لأمر آخر، فلم يُسجَّل شيء. راجع البيانات ثم اضغط الزر مرة أخرى.",
  "inventory.error.rateLimitedFor": {
    zero: "طلبات كثيرة في وقت قصير. أعد المحاولة بعد صفر ثانية.",
    one: "طلبات كثيرة في وقت قصير. أعد المحاولة بعد ثانية واحدة.",
    two: "طلبات كثيرة في وقت قصير. أعد المحاولة بعد ثانيتين.",
    few: "طلبات كثيرة في وقت قصير. أعد المحاولة بعد {count} ثوانٍ.",
    many: "طلبات كثيرة في وقت قصير. أعد المحاولة بعد {count} ثانية.",
    other: "طلبات كثيرة في وقت قصير. أعد المحاولة بعد {count} ثانية.",
  },
  "inventory.value.unknown": "غير معروف",
  "inventory.value.notRecorded": "غير مسجّل",
  "inventory.value.none": "—",
  "inventory.note.readOnly": "عرض للقراءة فقط. لا تُسجَّل هنا أي حركة أو تحويل أو جرد.",
  "inventory.note.erpBook":
    "الأرصدة هنا محسوبة من حركات Retail Tower. رصيد ERPNext الدفتري يظهر في فروقات المخزون.",

  // --- RT-1016: header band facts (each from a served read) ---------------------
  "inventory.band.store.label": "ملخص المتجر",
  "inventory.band.locations": "مواقع تخزين",
  "inventory.band.activeLocations": "نشطة",
  "inventory.band.onHand.label": "ملخص الرصيد",

  // --- Store picker -------------------------------------------------------------
  "inventory.stores.subTenant": "متاجر {tenant}. اختر متجرًا لعرض مواقع التخزين وسجل حركات المخزون.",
  "inventory.stores.caption": "المتاجر المتاحة لك",
  "inventory.stores.col.store": "المتجر",
  "inventory.stores.loadingNoun": "المتاجر",
  "inventory.stores.loadFailed": "تعذّر تحميل المتاجر.",
  "inventory.stores.empty": "لا توجد متاجر متاحة لك في هذا المستأجر.",

  // --- One store ------------------------------------------------------------------
  "inventory.store.back": "كل المتاجر",
  "inventory.store.title": "مخزون المتجر",
  "inventory.store.sub": "مواقع التخزين وكل حركات المخزون في هذا المتجر، الأحدث أولًا.",
  "inventory.store.notFound": "هذا المتجر غير متاح.",

  "inventory.locations.title": "مواقع التخزين",
  "inventory.locations.caption": "مواقع التخزين في المتجر، الموقع الرئيسي أولًا",
  "inventory.locations.col.name": "الاسم",
  "inventory.locations.col.code": "الرمز",
  "inventory.locations.col.kind": "النوع",
  "inventory.locations.col.active": "الحالة",
  "inventory.locations.kind.primary": "رئيسي",
  "inventory.locations.kind.storage": "تخزين",
  "inventory.locations.active": "نشط",
  "inventory.locations.inactive": "غير نشط",
  "inventory.locations.loadingNoun": "مواقع التخزين",
  "inventory.locations.loadFailed": "تعذّر تحميل مواقع التخزين.",
  "inventory.locations.empty": "لا توجد مواقع تخزين لهذا المتجر.",

  "inventory.movements.title": "سجل حركات المخزون",
  "inventory.movements.sub":
    "كل حركة في المتجر، لكل المنتجات والحركات بلا منتج. افتح منتجًا لرؤية رصيده.",
  "inventory.movements.caption": "حركات المخزون، الأحدث أولًا",
  "inventory.movements.col.occurredAt": "وقت الحركة",
  "inventory.movements.col.type": "النوع",
  "inventory.movements.col.product": "المنتج",
  "inventory.movements.col.quantity": "الكمية",
  "inventory.movements.col.position": "الموقع والحالة",
  "inventory.movements.col.reason": "السبب",
  "inventory.movements.col.erp": "حالة ERPNext",
  "inventory.movements.adhoc": "حركة بلا منتج",
  "inventory.movements.openProduct": "افتح رصيد المنتج {ref}",
  "inventory.movements.loadingNoun": "حركات المخزون",
  "inventory.movements.loadFailed": "تعذّر تحميل حركات المخزون.",
  "inventory.movements.empty": "لا توجد حركات مخزون في هذا المتجر بعد.",
  "inventory.movements.loadMore": "تحميل حركات أقدم",

  // --- Modern concept 2/6: the ledger's details toggle (rule 1) ---------------
  "inventory.movements.showMore": "عرض المزيد من التفاصيل",
  "inventory.movements.showLess": "عرض تفاصيل أقل",

  "inventory.movementType.inbound": "وارد",
  "inventory.movementType.outbound": "صادر",
  "inventory.movementType.adjustment": "تسوية",
  "inventory.movementType.transfer_out": "تحويل صادر",
  "inventory.movementType.transfer_in": "تحويل وارد",
  "inventory.movementType.count_correction": "تصحيح جرد",

  "inventory.status.sellable": "قابل للبيع",
  "inventory.status.return_inspection": "فحص مرتجع",
  "inventory.status.quality_hold": "حجز جودة",
  "inventory.status.damaged": "تالف",
  "inventory.status.expired": "منتهي الصلاحية",
  "inventory.status.recall_hold": "حجز استدعاء",

  "inventory.integration.not_posted": "لا ترحيل مطلوب",
  "inventory.integration.pending": "قيد الترحيل",
  "inventory.integration.confirmed": "أكّده ERPNext",
  "inventory.integration.rejected": "رفضه ERPNext",
  "inventory.integration.reconciliation_required": "تحتاج إلى مطابقة",
  "inventory.integration.external": "مصدره ERPNext",
  "inventory.integration.erp_absorbed": "مشمول في جرد ERPNext",
  "inventory.integration.erp_neutral": "لا يُرسل إلى ERPNext",

  // --- One product at one store --------------------------------------------------
  "inventory.product.back": "سجل حركات المتجر",
  "inventory.product.title": "رصيد المنتج في المتجر",
  "inventory.product.sub": "المنتج {ref}",
  "inventory.product.notFound": "هذا المنتج غير متاح في هذا المتجر.",

  "inventory.onHand.title": "الرصيد الفعلي",
  "inventory.onHand.physical": "الرصيد الفعلي",
  "inventory.onHand.sellable": "القابل للبيع في كل المواقع",
  "inventory.onHand.byStatus": "الرصيد حسب حالة المخزون",
  "inventory.onHand.col.status": "الحالة",
  "inventory.onHand.col.quantity": "الكمية",
  "inventory.onHand.negative": "الرصيد أقل من صفر. يُسجَّل ويُنبَّه إليه، ولا يُرفض.",
  "inventory.onHand.note":
    "محسوب عند القراءة من حركات هذا المنتج في المتجر، لكل المواقع. ليس رصيد ERPNext الدفتري.",
  "inventory.onHand.loadingNoun": "الرصيد",
  "inventory.onHand.loadFailed": "تعذّر تحميل الرصيد. الرصيد غير معروف.",

  // --- Modern concept 2/6: the product page's smart insight (rule 4) -----------
  "inventory.insight.title": "ماذا يعني هذا الرصيد",
  "inventory.insight.allSellable": "كل الرصيد الموجود قابل للبيع.",
  "inventory.insight.otherStatuses":
    "يوجد مخزون أيضًا في حالات أخرى — جدول الرصيد حسب الحالة أدناه يوضّح أين.",

  // --- RT-1579: لوحة كميات المخزون (المتاح للبيع وما يتكوّن منه) ---
  "inventory.availability.title": "كميات المخزون",
  "inventory.availability.note":
    "كل رقم هنا كمية مختلفة. «المتاح للبيع» يُحسب على الخادم عند الموقع الرئيسي للمتجر، وليس رصيد ERPNext الدفتري.",
  "inventory.availability.asOf": "اعتبارًا من {time}",
  "inventory.availability.loadingNoun": "كميات المخزون",
  "inventory.availability.group.store": "المتجر كله",
  "inventory.availability.group.ats": "المتاح للبيع عند الموقع الرئيسي",
  "inventory.availability.group.outside": "خارج المتاح للبيع",
  "inventory.availability.sellableAll": "القابل للبيع في كل المواقع",
  "inventory.availability.primarySellable": "القابل للبيع في الموقع الرئيسي",
  "inventory.availability.expired": "يُخصم: دفعات منتهية الصلاحية",
  "inventory.availability.reserved": "يُخصم: الحجوزات السارية",
  "inventory.availability.safety": "يُخصم: مخزون الأمان المحمي",
  "inventory.availability.ats": "المتاح للبيع",
  "inventory.availability.inTransitInbound": "في الطريق، وارد",
  "inventory.availability.inTransitOutbound": "في الطريق، صادر",
  "inventory.availability.onOrder": "قيد الطلب",
  "inventory.availability.onOrderNone": "غير متاح بعد",
  "inventory.availability.hint.physical": "كل المواقع وكل الحالات",
  "inventory.availability.hint.sellableAll": "حالة «قابل للبيع» فقط",
  "inventory.availability.hint.primarySellable": "الموقع الوحيد الذي يُباع منه",
  "inventory.availability.hint.expired": "مخزون قابل للبيع تجاوز تاريخ صلاحيته",
  "inventory.availability.hint.reserved": "محجوز ولم ينتهِ أجله",
  "inventory.availability.hint.safety": "مخزون محجوز احتياطيًا بسياسة مخزون الأمان",
  "inventory.availability.hint.inTransitInbound": "في طريقه إلى هنا، ولا يُحتسب إلا عند الاستلام",
  "inventory.availability.hint.inTransitOutbound": "غادر هذا المتجر بالفعل",
  "inventory.availability.hint.onOrder": "مطلوب من الموردين ولم يصل بعد",
  "inventory.availability.negative": "المتاح للبيع أقل من صفر. يُعرض كما حُسب ولا يُرفع إلى صفر.",

  "inventory.tracking.title": "الدفعات والأرقام التسلسلية",
  "inventory.tracking.caption": "هويات التتبع لهذا المنتج",
  "inventory.tracking.col.kind": "النوع",
  "inventory.tracking.col.code": "الرمز",
  "inventory.tracking.col.expiry": "تاريخ الانتهاء",
  "inventory.tracking.col.manufactured": "تاريخ التصنيع",
  "inventory.tracking.kind.batch": "دفعة",
  "inventory.tracking.kind.serial": "رقم تسلسلي",
  "inventory.tracking.loadingNoun": "هويات التتبع",
  "inventory.tracking.loadFailed": "تعذّر تحميل هويات التتبع.",
  "inventory.tracking.empty": "لا توجد دفعات أو أرقام تسلسلية مسجّلة لهذا المنتج.",
  "inventory.tracking.loadMore": "تحميل المزيد",

  // --- RT-436: ERP Book label and the status-disposition action ---------------
  "inventory.onHand.erpBook": "الرصيد الدفتري (لقطة ERPNext)",
  "inventory.onHand.erpBookLink": "اعرض لقطة ERPNext لهذا المتجر",
  "inventory.onHand.erpBookNone": "غير معروض لدورك",
  "inventory.onHand.erpBookNote":
    "الرصيد الدفتري هو الكمية المسجّلة في ERPNext. لا تُقرأ لكل منتج هنا، فلا يظهر رقم؛ تجدها في شاشة لقطة ERPNext.",
  "inventory.move.title": "نقل المخزون بين الحالات",
  "inventory.move.sub":
    "أعد تصنيف مخزون موجود في هذا المتجر، مثل من «قابل للبيع» إلى «تالف». الرصيد الفعلي لا يتغيّر.",
  "inventory.move.unitUnknown": "وحدة التخزين غير معروفة، فلا يمكن تسجيل النقل:",
  "inventory.move.from": "النقل من",
  "inventory.move.to": "النقل إلى",
  "inventory.move.reason": "السبب",
  "inventory.move.quantity": "الكمية",
  "inventory.move.location": "الموقع",
  "inventory.move.location.primary": "الموقع الرئيسي",
  "inventory.move.note": "ملاحظة",
  "inventory.move.optional": "(اختيارية)",
  "inventory.move.submit": "سجّل نقل الحالة",
  "inventory.move.recorded": "سُجّل نقل الحالة. تُعاد قراءة الكميات أعلاه من الخادم.",
  "inventory.move.note.physical":
    "الخادم هو الذي يقرّر من يحق له نقل المخزون وبين أي حالات؛ ويظهر هنا سبب أي رفض.",
  "inventory.move.failed":
    "لم يصل تأكيد، فلا يُعرف إن كان النقل قد سُجّل. اضغط الزر نفسه مرة أخرى قبل أن تغيّر أي شيء أو تغادر: لن يُسجَّل مرتين.",
  "inventory.move.failedChanged":
    "البيانات على الشاشة ليست التي أرسلتها. ربما سُجّل النقل الذي أرسلته بالفعل، فابحث عنه في «حركات المخزون» قبل إرسال هذا.",
  "inventory.move.attemptRefused": "رُفضت هذه المحاولة",
  "inventory.move.earlier":
    "ربما سُجّل نقل سابق من هذا النموذج: لم يصل تأكيد له. ابحث عنه في «حركات المخزون».",
  "inventory.move.rejected.title": "لم يُسجَّل نقل الحالة",
  "inventory.move.rejected.noBody": "رفض الخادم الطلب (الحالة {status}) دون ذكر سبب.",
  "inventory.move.refusal.tracked":
    "هذا الصنف متتبَّع بالدفعة أو الرقم التسلسلي، ولا يدعم هذا النموذج نقله بعد.",
  "inventory.move.refusal.erpTransfer":
    "تنفيذ هذا الطلب ينقل المخزون بين مستودعات ERPNext، وهو غير مدعوم بعد.",
  "inventory.move.refusal.sensitive": "إخراج المخزون من هذه الحالة متاح للمالك ومدير المؤسسة فقط.",
  "inventory.move.refusal.forbidden": "هذا النقل غير متاح لدورك.",
  "inventory.move.refusal.notFound": "المتجر أو الصنف أو الموقع غير موجود، أو غير متاح لك.",
  "inventory.move.rejected.code": "الرمز: {code}",
  "inventory.move.reason.damage": "تلف",
  "inventory.move.reason.expiry": "انتهاء الصلاحية",
  "inventory.move.reason.inspection_restock": "الفحص: عودة إلى القابل للبيع",
  "inventory.move.reason.inspection_damage": "الفحص: تالف",
  "inventory.move.reason.correction": "تصحيح (الملاحظة مطلوبة)",
  "inventory.move.error.quantity": "أدخل كمية أكبر من صفر، بحد أقصى 4 منازل عشرية.",
  "inventory.move.error.reason": "اختر سببًا يناسب هاتين الحالتين.",
  "inventory.move.error.note": "أضف ملاحظة حتى 500 حرف؛ التصحيح يتطلب ملاحظة.",
  "inventory.move.error.unit": "وحدة تخزين المنتج غير معروفة، فلا يمكن تسجيل النقل.",
} satisfies Messages;
