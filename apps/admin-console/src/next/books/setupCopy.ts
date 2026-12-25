import { type Locale, useLocale } from "@/i18n";
import type {
  FoundItem,
  ItemSetupMode,
  ItemSetupStatus,
  NeedsDecisionReason,
} from "@/lib/item-setup-queries";
import { arForm } from "../arabicCount";
import { fmtInt } from "../today/format";

/**
 * RTV-147 the copy of Books › Item setup. "المنتج" is Retail Tower's product and "الصنف" is the
 * ERPNext Item, as in Books › Links. Each held reason says what is wrong and what a person does
 * about it. Native Arabic review is RT-1727 G1, with the rest of Books.
 */
interface ReasonCopy {
  title: string;
  fix: string;
}

type Ask = "check" | "off" | "approve";

export interface SetupCopy {
  settingTitle: string;
  settingNote: string;
  mode: Readonly<Record<ItemSetupMode, string>>;
  modeBody: Readonly<Record<ItemSetupMode, string>>;
  modeLabel: string;
  lastAnswer: string;
  noAnswer: string;
  notReady: string;
  readFailed: string;
  approvedAt: string;
  /** What a person who cannot approve reads while the setting only checks. */
  needsApproval: string;
  /** What a platform admin reads before ERPNext has answered. */
  approveAfterAnswer: string;
  startCheck: string;
  backToCheck: string;
  turnOff: string;
  approve: string;
  askTitle: Readonly<Record<Ask, string>>;
  askBody: Readonly<Record<Ask, string>>;
  done: Readonly<Record<Ask, string>>;
  /** Leaving `create`: a request the Connector already took may still finish. */
  mayFinish: string;
  countsTitle: string;
  status: Readonly<Record<ItemSetupStatus, string>>;
  statusBody: Readonly<Record<ItemSetupStatus, string>>;
  waitingOff: string;
  show: (status: string) => string;
  listTitle: string;
  listNote: string;
  statusFilter: string;
  allStatuses: string;
  reasonFilter: string;
  allReasons: string;
  counted: (label: string, n: number) => string;
  empty: string;
  colProduct: string;
  colStatus: string;
  colNeeds: string;
  colItems: string;
  colUnit: string;
  colChecked: string;
  confirmLink: string;
  nothingNeeded: string;
  matchedBy: Readonly<Record<FoundItem["matchedBy"][number], string>>;
  chosenHere: string;
  /** Between the parts of a short list. */
  listJoin: string;
  unknownValue: string;
  reasons: Readonly<Record<NeedsDecisionReason, ReasonCopy>>;
  selectShown: string;
  selectRow: (name: string) => string;
  selected: (n: number) => string;
  clearSelection: string;
  tooMany: (max: number) => string;
  askAgain: string;
  askAgainNote: string;
  askAgainDone: string;
  askAgainOff: string;
  chooseUnit: string;
  chooseUnitFor: (n: number) => string;
  chooseUnitBody: string;
  unitNotTaken: string;
  unitLabel: string;
  unitHint: string;
  unitError: (max: number) => string;
  unitDone: string;
}

const ar: SetupCopy = {
  settingTitle: "تجهيز أصناف ERPNext",
  settingNote:
    "يحتاج كل منتج إلى صنف في ERPNext حتى تُرحَّل حركته. لا يغيّر التجهيز أي صنف موجود في ERPNext.",
  mode: { off: "متوقف", check: "فحص فقط", create: "إنشاء الأصناف الناقصة" },
  modeBody: {
    off: "لا يُسأل ERPNext عن أي منتج.",
    check: "يُبحث في ERPNext عن صنف كل منتج وتظهر النتيجة هنا. لا يُنشأ أي صنف.",
    create: "يُنشأ صنف جديد في ERPNext لكل منتج جاهز ليس له صنف.",
  },
  modeLabel: "الوضع",
  lastAnswer: "آخر رد من ERPNext",
  noAnswer: "لا رد بعد",
  notReady:
    "موقع ERPNext غير جاهز: ينقصه حقل مرجع المنتج. يضيفه تحديث الموصل على الموقع، ثم يُستأنف التجهيز وحده.",
  readFailed: "تعذّرت قراءة ERPNext في آخر محاولة. يُعاد السؤال تلقائيًا.",
  approvedAt: "تاريخ الموافقة على الإنشاء",
  needsApproval: "إنشاء الأصناف يحتاج إلى موافقة مدير المنصة بعد مراجعة نتيجة الفحص.",
  approveAfterAnswer: "تُتاح الموافقة على الإنشاء بعد أن يرد ERPNext أول مرة.",
  startCheck: "بدء الفحص",
  backToCheck: "العودة إلى الفحص فقط",
  turnOff: "إيقاف التجهيز",
  approve: "الموافقة على إنشاء الأصناف",
  askTitle: {
    check: "فحص المنتجات في ERPNext",
    off: "إيقاف تجهيز الأصناف",
    approve: "الموافقة على إنشاء الأصناف",
  },
  askBody: {
    check: "يبحث الموصل عن صنف كل منتج في ERPNext. لا يُنشأ أي صنف ولا يُغيَّر.",
    off: "يتوقف سؤال ERPNext عن المنتجات. تبقى الروابط والأصناف الموجودة كما هي.",
    approve:
      "يُنشأ صنف جديد في ERPNext لكل منتج جاهز ليس له صنف، ويُربط به. لا يحذف Retail Tower الأصناف بعد إنشائها.",
  },
  done: {
    check: "التجهيز الآن على «فحص فقط».",
    off: "توقف تجهيز الأصناف.",
    approve: "سُجّلت الموافقة. يبدأ إنشاء الأصناف الناقصة مع السؤال التالي.",
  },
  mayFinish: "تُسحب الموافقة على الإنشاء. قد يكتمل طلب إنشاء بدأ بالفعل خلال 10 دقائق.",
  countsTitle: "أين تقف المنتجات",
  status: {
    waiting: "في انتظار الفحص",
    ready: "جاهز للإنشاء",
    suggested: "وُجد له صنف",
    linked: "مربوط",
    needs_decision: "يحتاج إلى قرار",
  },
  statusBody: {
    waiting: "لم يرد ERPNext عنها بعد.",
    ready: "لا صنف لها، ولا شيء يمنع إنشاءه.",
    suggested: "تحتاج إلى تأكيد الربط من شخص.",
    linked: "لها صنف مؤكد في ERPNext.",
    needs_decision: "لا يكتمل تجهيزها قبل حل السبب.",
  },
  waitingOff: "لن يُسأل عنها ما دام التجهيز متوقفًا.",
  show: (status) => `عرض منتجات «${status}»`,
  listTitle: "المنتجات",
  listNote: "المنتجات النشطة بترتيب الاسم. بعد حل سبب داخل ERPNext حدّد المنتج واسأل عنه مرة أخرى.",
  statusFilter: "الحالة",
  allStatuses: "كل الحالات",
  reasonFilter: "السبب",
  allReasons: "كل الأسباب",
  counted: (label, n) => `${label}: ${fmtInt(n)}`,
  empty: "لا توجد منتجات نشطة بعد.",
  colProduct: "المنتج",
  colStatus: "الحالة",
  colNeeds: "المطلوب",
  colItems: "أصناف ERPNext",
  colUnit: "الوحدة",
  colChecked: "آخر فحص",
  confirmLink: "راجع الربط وأكّده",
  nothingNeeded: "لا شيء",
  matchedBy: {
    reference: "مرجع المنتج",
    barcode: "الباركود",
    sku: "الرمز",
    name: "الاسم",
  },
  chosenHere: "اختيرت هنا",
  listJoin: "، ",
  unknownValue: "قيمة غير معروفة",
  reasons: {
    unit_unknown: {
      title: "الوحدة غير معروفة",
      fix: "لا يوجد سجل مخزون بوحدة لهذا المنتج. حدّد المنتج واختر وحدته.",
    },
    units_differ: {
      title: "الوحدة تختلف بين المتاجر",
      fix: "وحّد وحدة المنتج في سجلات المخزون، ثم اسأل مرة أخرى.",
    },
    too_many_codes: {
      title: "أكواد أكثر من الحد",
      fix: "للمنتج أكثر من 200 باركود ورمز. احذف ما لا يُستخدم منها.",
    },
    serial_tracked: {
      title: "منتج برقم تسلسلي",
      fix: "تجهيز المنتجات ذات الرقم التسلسلي غير مدعوم. اربطه بصنف من «الروابط».",
    },
    link_retired: {
      title: "أُوقف ربطه",
      fix: "أوقف شخص ربط هذا المنتج. اسأل مرة أخرى إن أردت تجهيزه من جديد.",
    },
    tracking_changed: {
      title: "تغيّر تتبع المنتج",
      fix: "تغيّر تتبع الدفعة أو الصلاحية بعد إنشاء الصنف. أعد التتبع كما كان، أو اربط المنتج بصنف آخر.",
    },
    several_matches: {
      title: "أكثر من صنف مطابق",
      fix: "أبقِ الباركود أو الرمز على صنف واحد في ERPNext ثم اسأل مرة أخرى، أو اربط المنتج بنفسك من «الروابط».",
    },
    name_match_only: {
      title: "الاسم وحده مطابق",
      fix: "إن كان هو الصنف نفسه فاربطه من «الروابط». وإلا فغيّر الاسم في أحد المكانين ثم اسأل مرة أخرى.",
    },
    barcode_other_unit: {
      title: "الباركود لوحدة أخرى",
      fix: "الباركود في ERPNext لوحدة أخرى من الصنف، مثل الكرتونة. صحّح الباركود ثم اسأل مرة أخرى.",
    },
    item_linked_elsewhere: {
      title: "الصنف مربوط بمنتج آخر",
      fix: "راجع المنتجين: قد يكونان مكررين، أو يحمل أحدهما باركود الآخر.",
    },
    item_not_usable: {
      title: "الصنف غير صالح للاستخدام",
      fix: "الصنف في ERPNext معطّل أو قالب أو أصل ثابت أو ليس صنف مخزون. صحّحه ثم اسأل مرة أخرى.",
    },
    tracking_differs: {
      title: "تتبع الصنف مختلف",
      fix: "تتبع الدفعة أو الصلاحية أو الرقم التسلسلي في ERPNext غير ما في المنتج. وحّدهما ثم اسأل مرة أخرى.",
    },
    unit_changed: {
      title: "تغيّرت وحدة المنتج",
      fix: "لم تعد وحدة المنتج هي التي أُنشئ بها صنفه. أعد الوحدة كما كانت، أو اربط المنتج بصنف آخر.",
    },
    unit_not_listed: {
      title: "الوحدة غير معرّفة في ERPNext",
      fix: "أضف وحدة المنتج إلى جدول الوحدات في إعدادات الموصل على ERPNext، ثم اسأل مرة أخرى.",
    },
    unit_ambiguous: {
      title: "للوحدة أكثر من مقابل",
      fix: "أبقِ مقابلًا واحدًا لوحدة المنتج في إعدادات الموصل على ERPNext، ثم اسأل مرة أخرى.",
    },
    no_item_group: {
      title: "لا توجد مجموعة أصناف",
      fix: "حدّد مجموعة الأصناف الافتراضية في إعدادات المخزون في ERPNext، ثم اسأل مرة أخرى.",
    },
    item_group_has_tax: {
      title: "على مجموعة الأصناف ضريبة",
      fix: "للمجموعة الافتراضية أو مجموعة أعلى منها قالب ضريبة. اختر مجموعة بلا ضريبة، ثم اسأل مرة أخرى.",
    },
    batches_not_enabled: {
      title: "الدفعات غير مفعّلة في ERPNext",
      fix: "فعّل تتبع الدفعات في إعدادات المخزون في ERPNext، ثم اسأل مرة أخرى.",
    },
    barcode_not_accepted: {
      title: "رفض ERPNext الباركود",
      fix: "صحّح باركود المنتج، ويُفحص المنتج من جديد بعد التصحيح.",
    },
    item_code_taken: {
      title: "كود الصنف مستخدم",
      fix: "يوجد صنف آخر بالكود نفسه في ERPNext. غيّر كوده أو اربط المنتج به من «الروابط»، ثم اسأل مرة أخرى.",
    },
    refused_by_erpnext: {
      title: "رفض ERPNext إنشاء الصنف",
      fix: "راجع سجل الأخطاء في ERPNext، وصحّح السبب ثم اسأل مرة أخرى.",
    },
  },
  selectShown: "تحديد كل المنتجات المعروضة",
  selectRow: (name) => `تحديد ⁨${name}⁩`,
  selected: (n) =>
    [
      "منتج واحد محدد",
      "منتجان محددان",
      `${n} منتجات محددة`,
      `${n} منتجًا محددًا`,
      n === 0 ? "لا منتجات محددة" : `${n} منتج محدد`,
    ][arForm(n)] as string,
  clearSelection: "إلغاء التحديد",
  tooMany: (max) => `يمكن إرسال ${max} منتج في المرة الواحدة. قلّل التحديد.`,
  askAgain: "اسأل ERPNext مرة أخرى",
  askAgainNote: "حدّد منتجات للسؤال عنها مرة أخرى أو لاختيار وحدتها.",
  askAgainDone: "سُجّل الطلب. يُسأل ERPNext عن المنتجات المحددة في المرة التالية.",
  askAgainOff: "سُجّل الطلب، لكن التجهيز متوقف: لن يُسأل ERPNext حتى يبدأ الفحص.",
  chooseUnit: "اختيار الوحدة",
  chooseUnitFor: (n) =>
    [
      "اختيار وحدة منتج واحد",
      "اختيار وحدة منتجين",
      `اختيار وحدة ${n} منتجات`,
      `اختيار وحدة ${n} منتجًا`,
      `اختيار وحدة ${n} منتج`,
    ][arForm(n)] as string,
  chooseUnitBody: "تُستخدم هذه الوحدة عند إنشاء الصنف. لا تُغيَّر وحدة صنف بعد أن تبدأ حركته.",
  unitNotTaken: "تُختار الوحدة فقط لمنتج ليست له وحدة في سجلات المخزون.",
  unitLabel: "الوحدة",
  unitHint: "اكتب اسم الوحدة كما تظهر في سجلات المخزون، مثل: قطعة.",
  unitError: (max) => `اكتب الوحدة، ولا تزد على ${max} حرفًا.`,
  unitDone: "حُفظت الوحدة. تُفحص المنتجات من جديد.",
};

const en: SetupCopy = {
  settingTitle: "ERPNext item setup",
  settingNote:
    "Each product needs an ERPNext Item before its activity can reach the books. Setup never changes an Item that already exists.",
  mode: { off: "Off", check: "Check only", create: "Create missing Items" },
  modeBody: {
    off: "ERPNext is not asked about any product.",
    check: "Each product is looked up in ERPNext and the result shows here. No Item is created.",
    create: "A new ERPNext Item is created for each ready product that has none.",
  },
  modeLabel: "Setting",
  lastAnswer: "Last answer from ERPNext",
  noAnswer: "No answer yet",
  notReady:
    "The ERPNext site is not ready: its product reference field is missing. Updating the connector on the site adds it, and setup then goes on by itself.",
  readFailed: "ERPNext could not be read at the last attempt. It is asked again automatically.",
  approvedAt: "Creation approved",
  needsApproval:
    "Creating Items needs a platform admin's approval, after the result of the check is reviewed.",
  approveAfterAnswer: "Creation can be approved once ERPNext has answered for the first time.",
  startCheck: "Start checking",
  backToCheck: "Go back to Check only",
  turnOff: "Turn setup off",
  approve: "Approve creating Items",
  askTitle: {
    check: "Check the products in ERPNext",
    off: "Turn item setup off",
    approve: "Approve creating Items",
  },
  askBody: {
    check: "The connector looks up each product's Item in ERPNext. No Item is created or changed.",
    off: "ERPNext is no longer asked about products. Existing links and Items stay as they are.",
    approve:
      "A new ERPNext Item is created for each ready product that has none, and linked to it. Retail Tower does not delete Items once they are created.",
  },
  done: {
    check: "Item setup is now on Check only.",
    off: "Item setup is off.",
    approve: "Approval recorded. Missing Items are created from the next request on.",
  },
  mayFinish:
    "The approval to create is withdrawn. A request that already started may still finish within 10 minutes.",
  countsTitle: "Where the products stand",
  status: {
    waiting: "Waiting for a check",
    ready: "Ready to create",
    suggested: "Item found",
    linked: "Linked",
    needs_decision: "Needs a decision",
  },
  statusBody: {
    waiting: "ERPNext has not answered about them yet.",
    ready: "They have no Item, and nothing stands in the way of creating one.",
    suggested: "A person must confirm the link.",
    linked: "They have a confirmed ERPNext Item.",
    needs_decision: "Setup cannot finish until the reason is settled.",
  },
  waitingOff: "They are not asked about while setup is off.",
  show: (status) => `Show “${status}” products`,
  listTitle: "Products",
  listNote:
    "Active products by name. After settling a reason in ERPNext, select the product and ask again.",
  statusFilter: "Status",
  allStatuses: "All statuses",
  reasonFilter: "Reason",
  allReasons: "All reasons",
  counted: (label, n) => `${label}: ${fmtInt(n)}`,
  empty: "There are no active products yet.",
  colProduct: "Product",
  colStatus: "Status",
  colNeeds: "What it needs",
  colItems: "ERPNext Items",
  colUnit: "Unit",
  colChecked: "Last checked",
  confirmLink: "Review and confirm the link",
  nothingNeeded: "Nothing",
  matchedBy: {
    reference: "product reference",
    barcode: "barcode",
    sku: "SKU",
    name: "name",
  },
  chosenHere: "chosen here",
  listJoin: ", ",
  unknownValue: "Unknown value",
  reasons: {
    unit_unknown: {
      title: "Unit unknown",
      fix: "No stock record has a unit for this product. Select it and choose its unit.",
    },
    units_differ: {
      title: "Stores use different units",
      fix: "Use one unit for the product in the stock records, then ask again.",
    },
    too_many_codes: {
      title: "Too many codes",
      fix: "The product has more than 200 barcodes and SKUs. Remove the ones not in use.",
    },
    serial_tracked: {
      title: "Tracked by serial number",
      fix: "Setup does not support products with serial numbers. Link it to an Item in Links.",
    },
    link_retired: {
      title: "Its link was retired",
      fix: "A person retired this product's link. Ask again to set it up afresh.",
    },
    tracking_changed: {
      title: "Product tracking changed",
      fix: "Batch or expiry tracking changed after its Item was created. Set it back, or link the product to another Item.",
    },
    several_matches: {
      title: "Several Items match",
      fix: "Keep the barcode or SKU on one Item in ERPNext and ask again, or link the product yourself in Links.",
    },
    name_match_only: {
      title: "Only the name matches",
      fix: "If it is the same Item, link it in Links. If not, change the name in one of the two places and ask again.",
    },
    barcode_other_unit: {
      title: "Barcode of another unit",
      fix: "In ERPNext the barcode belongs to another unit of the Item, such as a carton. Correct it, then ask again.",
    },
    item_linked_elsewhere: {
      title: "Item linked to another product",
      fix: "Review both products: they may be duplicates, or one may carry the other's barcode.",
    },
    item_not_usable: {
      title: "Item cannot be used",
      fix: "The ERPNext Item is disabled, a template, a fixed asset or not a stock Item. Correct it, then ask again.",
    },
    tracking_differs: {
      title: "Item tracked differently",
      fix: "Batch, expiry or serial tracking in ERPNext differs from the product's. Make them the same, then ask again.",
    },
    unit_changed: {
      title: "Product unit changed",
      fix: "The product's unit is no longer the one its Item was created with. Set it back, or link the product to another Item.",
    },
    unit_not_listed: {
      title: "Unit not set up in ERPNext",
      fix: "Add the product's unit to the units table in the connector settings on ERPNext, then ask again.",
    },
    unit_ambiguous: {
      title: "Unit has several matches",
      fix: "Keep one match for the product's unit in the connector settings on ERPNext, then ask again.",
    },
    no_item_group: {
      title: "No Item Group",
      fix: "Set the default Item Group in ERPNext's Stock Settings, then ask again.",
    },
    item_group_has_tax: {
      title: "Item Group has a tax",
      fix: "The default Item Group, or a group above it, has a tax template. Choose a group without one, then ask again.",
    },
    batches_not_enabled: {
      title: "Batches are off in ERPNext",
      fix: "Turn on batch tracking in ERPNext's Stock Settings, then ask again.",
    },
    barcode_not_accepted: {
      title: "ERPNext refused the barcode",
      fix: "Correct the product's barcode. It is checked again after the correction.",
    },
    item_code_taken: {
      title: "Item code already used",
      fix: "Another ERPNext Item has the same code. Change its code, or link the product to it in Links, then ask again.",
    },
    refused_by_erpnext: {
      title: "ERPNext refused to create it",
      fix: "Read ERPNext's Error Log, correct the cause, then ask again.",
    },
  },
  selectShown: "Select all products shown",
  selectRow: (name) => `Select ⁨${name}⁩`,
  selected: (n) => (n === 1 ? "1 product selected" : `${n} products selected`),
  clearSelection: "Clear selection",
  tooMany: (max) => `Up to ${max} products can be sent at a time. Select fewer.`,
  askAgain: "Ask ERPNext again",
  askAgainNote: "Select products to ask about them again or to choose their unit.",
  askAgainDone: "Request recorded. ERPNext is asked about the selected products next time.",
  askAgainOff:
    "Request recorded, but setup is off: ERPNext is not asked until checking is started.",
  chooseUnit: "Choose unit",
  chooseUnitFor: (n) =>
    n === 1 ? "Choose the unit of 1 product" : `Choose the unit of ${n} products`,
  chooseUnitBody:
    "This unit is used when the Item is created. An Item's unit cannot change once it has stock activity.",
  unitNotTaken: "A unit can be chosen only for a product with no unit in its stock records.",
  unitLabel: "Unit",
  unitHint: "Type the unit's name as stock records show it, for example: قطعة.",
  unitError: (max) => `Type the unit, in ${max} characters or fewer.`,
  unitDone: "Unit saved. The products are checked again.",
};

export function setupCopyFor(locale: Locale): SetupCopy {
  return locale === "ar" ? ar : en;
}

export function useSetupCopy(): SetupCopy {
  return setupCopyFor(useLocale());
}
