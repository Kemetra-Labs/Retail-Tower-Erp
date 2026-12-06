import type { Messages } from "../types";

/** Shell chrome and shared components (topbar, nav, scope, dialogs, banners). */
export const shell = {
  "shell.nav.label": "التنقل الرئيسي",
  // RT-969: the sidebar landmark (brand, scope switcher, navigation).
  "shell.sidebar.label": "النطاق والتنقل",
  "shell.status.title": "حالة النظام",
  "shell.status.refresh": "إعادة الفحص",
  "shell.status.loading": "جارٍ الفحص…",
  "shell.status.readFailed": "تعذّرت قراءة الحالة. لا شيء مؤكَّد.",
  "shell.status.asOf": "حتى {time}",
  "shell.status.stale": "اللقطة عمرها {age}. أعد الفحص للتحديث.",
  "shell.status.component.server": "الخادم",
  "shell.status.component.saleSync": "مزامنة المبيعات",
  "shell.status.component.erpConnector": "موصّل ERPNext",
  // RT-1552: the optional shipment-Transfer component (RT-1516).
  "shell.status.component.shipmentTransfers": "تحويلات المخزون",
  "shell.status.state.ok": "سليم",
  "shell.status.state.degraded": "متدهور",
  "shell.status.state.down": "متوقف",
  "shell.status.state.unknown": "غير معروف",
  "shell.status.reason.answered": "يستجيب",
  "shell.status.reason.keeping_up": "يواكب",
  "shell.status.reason.queue_behind": "الطابور متأخر",
  "shell.status.reason.needs_repair": "مبيعات تحتاج إصلاحًا",
  "shell.status.reason.queue_stalled": "الطابور متوقف",
  "shell.status.reason.check_timed_out": "انتهت مهلة الفحص",
  "shell.status.reason.heartbeat_fresh": "نبضة حديثة",
  "shell.status.reason.erp_unreachable_reported": "الموصّل يبلّغ بتعذّر الوصول إلى ERPNext",
  "shell.status.reason.some_instances_stale": "بعض النسخ صامتة",
  "shell.status.reason.heartbeat_stale": "النبضة قديمة",
  "shell.status.reason.not_configured": "غير مهيّأ",
  "shell.status.reason.all_disabled": "كل النسخ معطّلة",
  "shell.status.reason.never_seen": "لا نبضة بعد",
  // RT-1552: `keeping_up` and `check_timed_out` above are shared with the sale-sync reasons.
  "shell.status.reason.transfers_delayed": "تحويلات متأخرة",
  "shell.status.reason.postings_stuck": "ترحيلات التحويلات عالقة",
  "shell.status.reason.postings_need_attention": "ترحيلات التحويلات تحتاج إلى متابعة",
  // RT-1552: the one count line of a degraded transfers row. The threshold is the tenant's, in days.
  "shell.status.fact.days": {
    zero: "{count} يوم",
    one: "يوم واحد",
    // The only use is after «أكثر من», so the dual is genitive (يومين), not nominative.
    two: "يومين",
    few: "{count} أيام",
    many: "{count} يومًا",
    other: "{count} يوم",
  },
  "shell.status.fact.transfers_delayed": "قيد النقل أكثر من {threshold}: {count}",
  "shell.status.fact.postings_stuck": "ترحيلات تنتظر طويلًا: {count}",
  "shell.status.fact.postings_need_attention": "للمراجعة: {count}",
  "shell.nav.overview": "نظرة عامة",
  // RT-1291: the labels of the first two nav groups (they replace the one unheaded group of
  // RT-995 D-V9), shown in the sidebar and in the list band of each page.
  "shell.nav.section.daily": "اليومية",
  "shell.nav.section.stock": "المخزون والأصناف",
  "shell.nav.section.management": "الإدارة",
  "shell.nav.section.platform": "المنصة",
  // RT-1708 phase 1: the seven areas of DESIGN.md §13.5 (sidebar headings). The page bands keep the
  // older `shell.nav.section.*` names until their screens migrate (phases 2 to 5). UX-12 review pending.
  "shell.nav.area.home": "الرئيسية",
  "shell.nav.area.sales": "المبيعات",
  "shell.nav.area.items": "الأصناف",
  "shell.nav.area.stock": "المخزون",
  "shell.nav.area.reports": "التقارير",
  "shell.nav.area.accounting": "المحاسبة",
  "shell.nav.area.settings": "الإعدادات",
  "shell.nav.tenants": "المؤسسات",
  "shell.nav.stores": "المتاجر",
  "shell.nav.operators": "المستخدمون",
  "shell.nav.audit": "سجل التدقيق",
  "shell.nav.stockDiscrepancies": "فروقات المخزون",
  "shell.nav.shiftCloses": "إقفالات الورديات",
  "shell.nav.unknownItems": "أصناف غير معروفة",
  "shell.skipToContent": "تخطَّ إلى المحتوى",
  "shell.signOut": "تسجيل الخروج",
  // RT-825: the compact-shell menu button and the navigation drawer it opens.
  "shell.menu": "القائمة",

  "shell.overview.title": "نظرة عامة",
  "shell.overview.scope": "{tenant} · {store}",

  "shell.scope.menuGroup": "المتجر · {tenant}",
  "shell.scope.allStores": "كل المتاجر",
  // RT-1726: a store-limited member with no active store is looking at their granted stores only.
  "shell.scope.myStores": "متاجري",
  "shell.scope.myStoresCount": "متاجري · {n}",
  "shell.scope.loading": "جارٍ تحميل المتاجر…",
  "shell.scope.loadFailed": "تعذّر تحميل المتاجر.",
  "shell.scope.noStores": "لا توجد متاجر يمكنك فتحها في هذه المؤسسة.",
  "shell.scope.announce": "تعمل الآن في {tenant}، {store}.",
  // RT-969: read between the store and its tenant in the switcher's name.
  "shell.scope.in": " في ",

  // RT-969: the Ctrl K navigator (pages and the stores in scope, client-side).
  "shell.navigator.open": "انتقل إلى صفحة أو متجر",
  "shell.navigator.title": "انتقل إلى",
  "shell.navigator.input": "اسم الصفحة أو المتجر",
  "shell.navigator.pages": "الصفحات",
  "shell.navigator.stores": "المتاجر",
  "shell.navigator.current": "(الحالي)",
  "shell.navigator.empty": "لا توجد صفحة أو متجر يطابق «{query}».",
  // RT-969: the user menu holds the language and theme switches.
  "shell.userMenu.prefs": "التفضيلات",
  "shell.userMenu.account": "حسابي",

  "shell.gate.title": "اختر نطاق العمل",
  "shell.gate.sub": "اختر مؤسسة للمتابعة.",
  "shell.gate.searchPlaceholder": "ابحث في المؤسسات…",
  "shell.gate.searchLabel": "ابحث في المؤسسات",
  "shell.gate.listLabel": "المؤسسات المتاحة",

  "shell.mismatch.label": "النطاق",
  "shell.mismatch.message": "هذا الرابط لمتجر آخر. أنت تعمل في {store}، ولم يتغيّر نطاقك.",
  "shell.mismatch.switch": "الانتقال إلى هذا المتجر",
  "shell.mismatch.stay": "البقاء في {store}",
  "shell.access.limited.title": "حسابك محدود",
  "shell.access.limited.message":
    "مساحة العمل هذه محدودة حتى يتم تفعيلها. يمكنك الآن إعداد الأصناف والمتاجر والفريق؛ أما ربط نقطة البيع وترحيل المبيعات إلى ERPNext فيبدآن بعد التفعيل.",
  "shell.access.limited.requested":
    "تم طلب التفعيل وهو قيد التنفيذ. يمكنك متابعة إعداد الأصناف والمتاجر والفريق؛ وربط نقطة البيع وترحيل المبيعات إلى ERPNext يبدآن عند اكتمال التفعيل.",

  "shell.leave.title": "المغادرة دون حفظ؟",
  "shell.leave.desc": "في هذه الصفحة تغييرات غير محفوظة. إذا غادرت فستفقدها.",
  "shell.leave.stay": "البقاء في هذه الصفحة",
  "shell.leave.discard": "تجاهل التغييرات",

  "components.banner.requestRef": "المرجع: {id}",
  "components.readingNote.summary": "كيف تُقرأ هذه الصفحة",
  "components.list.loading": "جارٍ تحميل {label}…",
  "components.list.loadingDefault": "العناصر",
  "components.confirmDelete.label": "تأكيد: {action}",
  "components.confirmDelete.prompt": "{action} {name}؟ يمكن لمسؤول التراجع عن ذلك لاحقًا.",
  "components.errorSummary.title": {
    zero: "لا توجد أخطاء",
    one: "خطأ واحد يحتاج إلى إصلاح",
    two: "خطآن يحتاجان إلى إصلاح",
    few: "{count} أخطاء تحتاج إلى إصلاح",
    many: "{count} خطأً يحتاج إلى إصلاح",
    other: "{count} خطأ يحتاج إلى إصلاح",
  },

  "platform.label": "المنصة",
  "platform.nav.label": "المنصة",
  "platform.nav.tenants": "المؤسسات",
  // RT-1329: the POS pilot release activation and tenant allowlist page.
  "platform.nav.posPilot": "تجربة نقطة البيع",
  "platform.tenants.emptyTitle": "لا توجد مؤسسات",
  "platform.tenants.emptyBody": "لا توجد مؤسسات على المنصة لعرضها حاليًا.",
  "platform.noAccess.title": "غير متاح",
  "platform.noAccess.body": "هذه الصفحة غير متاحة لحسابك.",
  "platform.noAccess.home": "العودة إلى الرئيسية",

  // RT-1612 (D10): shared no-access state for system-plumbing routes (/audit, /stock-discrepancies).
  "shell.systemNoAccess.title": "لا يمكنك فتح هذه الصفحة",
  "shell.systemNoAccess.body": "يستطيع فتح هذه الصفحة المالك أو مسؤول المؤسسة فقط.",
} satisfies Messages;
