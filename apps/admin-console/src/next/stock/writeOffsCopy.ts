import { type Locale, useLocale } from "@/i18n";
import type { WriteOffRequest, WriteOffRequestState } from "@/lib/write-off-queries";
import { arForm } from "../arabicCount";
import { type PanelCopy, panelCopyFor } from "../panel/copy";

/** RTV-30 the words of Stock > Write-offs. Native Arabic review by a person is RT-1727. */
type Unknown = "no_product" | "no_price" | "zero_price" | "currency" | "unit";
type Cause = "always" | "unknown_value" | "over_limit" | "held_stock" | "needs_owner_or_admin";
type Block =
  | "counted"
  | "count_in_progress"
  | "moved"
  | "transfer_changed"
  | "return_no_longer_possible";
type Refusal = "own_request" | "not_an_approver" | "needs_owner_or_admin" | "dispatched_transfer";

interface Words {
  tab: string;
  record: string;
  caption: string;
  /** RTV-46 what a request is: the list also holds returns and transfers closed short. */
  requestKind: Record<WriteOffRequest["kind"], string>;
  request: string;
  state: string;
  states: Record<WriteOffRequestState, string>;
  mine: string;
  clear: string;
  waiting: (n: number) => string;
  oldest: (days: number) => string;
  blockedCount: (n: number) => string;
  ownExpired: (n: number) => string;
  emptyWaiting: string;
  emptyFiltered: string;
  loadFailed: string;
  loadMore: string;
  retry: string;
  nameUnknown: string;
  you: string;
  staff: string;
  open: string;
  moreProducts: (n: number) => string;
  noProduct: string;
  value: string;
  valueUnknown: string;
  unknownValue: Record<Unknown, string>;
  status: string;
  batch: string;
  batchRecorded: string;
  batchShort: string;
  location: string;
  primaryLocation: string;
  quantity: string;
  unit: string;
  reason: string;
  lostAt: string;
  recordedAt: string;
  recordedBy: string;
  decidedBy: string;
  decidedAt: string;
  decisionReason: string;
  note: string;
  cause: Record<Cause, string>;
  causeLabel: string;
  overLimitHint: string;
  expiresIn: (days: number) => string;
  notChanged: string;
  takenOff: string;
  approved: string;
  expired: string;
  rejected: string;
  cancelled: string;
  blocked: string;
  block: Record<Block, string>;
  refusal: Record<Refusal, string>;
  nobodyElse: string;
  addPerson: string;
  addApprover: string;
  changeLimit: string;
  higherOrNone: string;
  onlyNone: string;
  notReleased: string;
  storeDeleted: string;
  overlaps: string;
  overlapKind: Record<"write_off" | "move" | "count" | "supplier_return", string>;
  overlapWaiting: string;
  tick: string;
  /** What approving over an overlap does to stock, when it has to be said (RTV-46). */
  overlapNote?: string;
  onHand: string;
  onHandAtStore: string;
  onHandFailed: string;
  notAvailableTitle: string;
  notAvailable: string;
  back: string;
  approve: string;
  reject: string;
  cancelRequest: string;
  closeRequest: string;
  sendAgain: string;
  recordAgain: string;
  approveTitle: string;
  approveBody: string;
  rejectTitle: string;
  cancelTitle: string;
  rejectReason: string;
  cancelReason: string;
  maxHint: (max: number) => string;
  optional: string;
  doneApproved: string;
  doneRejected: string;
  doneCancelled: string;
  notKnown: string;
  wait: (seconds: number | undefined) => string;
  codes: Record<string, string>;
  refused: string;
  // The record form
  formTitle: string;
  store: string;
  chooseStore: string;
  storeChanged: string;
  commonReason: string;
  commonTime: string;
  timeHint: string;
  now: string;
  addProduct: string;
  addLine: (name: string) => string;
  remove: (name: string) => string;
  noLines: string;
  ownReason: string;
  ownTime: string;
  kind: string;
  kinds: Record<"event" | "counted_shortage", string>;
  noUnit: string;
  stockLoading: string;
  chooseStoreFirst: string;
  moreThanOnHand: string;
  serialRefused: string;
  trackingUnknown: string;
  batchNote: string;
  noBatchFound: string;
  batchExpires: string;
  batchNoneHere: string;
  batchMoreThanHere: string;
  batchUse: (status: string) => string;
  batchKept: string;
  batchesFailed: string;
  otherLocation: string;
  submit: string;
  frozen: string;
  checkList: string;
  discardHeld: string;
  discardHeldBody: string;
  heldBanner: (store: string) => string;
  cannotCopy: string;
  batchCopied: string;
  tooOld: string;
  selectRow: (store: string, products: string) => string;
  notTickable: Record<"refused" | "blocked" | "deleted" | "partial", string>;
  selectAll: (n: number) => string;
  clearSelection: string;
  approveSelected: (n: number) => string;
  severalTitle: (n: number) => string;
  severalBody: string;
  total: string;
  unknownCount: (n: number) => string;
  mayRepeat: string;
  resultsTitle: string;
  outcome: Record<
    | "approved"
    | "already"
    | "blocked"
    | "overlap"
    | "notAllowed"
    | "notFound"
    | "notKnown"
    | "refused",
    string
  >;
  notSent: string;
  sending: string;
  stopAfter: string;
  paused: (seconds: number) => string;
  resume: string;
  summary: (approved: number, of: number) => string;
  closeResults: string;
  otherStore: (store: string) => string;
  locationGone: string;
  countLink: string;
  errors: {
    store: string;
    lines: string;
    tooMany: string;
    quantity: string;
    quantityInvalid: string;
    unit: string;
    batch: string;
    reason: string;
    tooLong: (max: number) => string;
    time: string;
    future: string;
    tooOld: string;
    duplicate: string;
    rejectReason: string;
  };
}

export type WriteOffsCopy = PanelCopy & Words;

const en: Words = {
  tab: "Write-offs",
  record: "Record a write-off",
  caption: "Write-offs",
  requestKind: {
    write_off: "Write-off",
    supplier_return: "Return to a supplier",
    transfer_short_close: "Transfer closed short",
  },
  request: "Request",
  state: "Show",
  states: {
    pending: "Waiting for approval",
    expired: "Expired",
    recorded: "Recorded without approval",
    approved: "Approved",
    rejected: "Rejected",
    cancelled: "Cancelled",
  },
  mine: "Only what I can approve",
  clear: "Clear filters",
  waiting: (n) => (n === 1 ? "1 request waiting" : `${n} requests waiting`),
  oldest: (days) =>
    days === 0 ? "the oldest since today" : `the oldest for ${days} ${days === 1 ? "day" : "days"}`,
  blockedCount: (n) => `${n} cannot be approved`,
  ownExpired: (n) => (n === 1 ? "1 of yours has expired" : `${n} of yours have expired`),
  emptyWaiting: "Nothing is waiting.",
  emptyFiltered: "No request matches.",
  loadFailed: "Write-offs could not be read.",
  loadMore: "Load more",
  retry: "Read again",
  nameUnknown: "Name not available",
  you: "You",
  staff: "Retail Tower staff can record and read. The business approves.",
  open: "Open",
  moreProducts: (n) => (n === 1 ? "+1 product" : `+${n} products`),
  noProduct: "Goods with no product",
  value: "Value at selling price",
  valueUnknown: "Value not known",
  unknownValue: {
    no_product: "no product",
    no_price: "no selling price",
    zero_price: "the price is zero",
    currency: "the price is in another currency",
    unit: "the unit is not one piece",
  },
  status: "Stock status",
  batch: "Batch",
  batchRecorded: "Recorded for this batch here",
  batchShort:
    "This takes out more of this batch than is recorded here. Approving leaves it below zero.",
  location: "Location",
  primaryLocation: "Primary location",
  quantity: "Quantity",
  unit: "Unit",
  reason: "Reason",
  lostAt: "Time of loss",
  recordedAt: "Recorded",
  recordedBy: "Recorded by",
  decidedBy: "Decided by",
  decidedAt: "Decided",
  decisionReason: "Decision reason",
  note: "Note",
  causeLabel: "Why it waits",
  cause: {
    always: "Every write-off needs approval.",
    unknown_value: "The value is not known.",
    over_limit: "It is above the shop's limit.",
    held_stock: "The goods are on hold.",
    needs_owner_or_admin: "An owner or admin must approve it.",
  },
  overLimitHint:
    "The limit also counts what the same person wrote off, returned to a supplier or closed short without approval in this store in the last 24 hours.",
  expiresIn: (days) =>
    days === 0 ? "Expires today" : `Expires in ${days} ${days === 1 ? "day" : "days"}`,
  notChanged: "Waiting for approval. Stock has not changed yet.",
  takenOff: "Taken off stock. No approval was needed.",
  approved: "Approved and taken off stock.",
  expired: "Expired. Stock has not changed.",
  rejected: "Rejected. Stock has not changed.",
  cancelled: "Cancelled. Stock has not changed.",
  blocked: "Cannot be approved",
  block: {
    counted:
      "These goods were counted after the request. Record it again only if the count did not include the loss.",
    count_in_progress: "These goods are being counted. Wait for the count to finish.",
    moved: "These goods were moved. Record it again, naming where they are now.",
    transfer_changed:
      "Goods arrived after the request, or the transfer was closed. Cancel or reject this request, then close the transfer short again if something is still missing.",
    return_no_longer_possible:
      "This return is not possible now: the supplier is inactive, the goods receipt is not in ERPNext yet, sending purchases to ERPNext was switched off, or not enough of the goods received is left to return.",
  },
  refusal: {
    own_request: "You recorded this, so someone else must approve it.",
    not_an_approver: "Your role can record but not approve.",
    needs_owner_or_admin: "For damaged, expired or held goods, an owner or admin must take part.",
    dispatched_transfer:
      "You dispatched this transfer, so someone else must approve it. You can still reject it.",
  },
  nobodyElse: "No one else in this store can approve it.",
  addPerson: "Add a person who can approve.",
  addApprover: "Open team",
  changeLimit: "Change the write-off rule",
  higherOrNone: "Or the owner raises the limit, or chooses no approval.",
  onlyNone: "A higher limit does not help, because the value is not known. Only no approval does.",
  notReleased: "A new rule does not release this request: cancel it and record it again.",
  storeDeleted: "This store was deleted.",
  overlaps: "This may already be counted",
  overlapKind: {
    write_off: "Another write-off",
    move: "A stock move",
    count: "A count",
    supplier_return: "A return to a supplier",
  },
  overlapWaiting: "still waiting",
  tick: "I checked these. This is a separate loss.",
  onHand: "On hand",
  onHandAtStore: "On hand at this store",
  onHandFailed: "On hand could not be read.",
  notAvailableTitle: "This write-off is not available",
  notAvailable: "It is not available to you, or it is no longer open.",
  back: "Back to write-offs",
  approve: "Approve",
  reject: "Reject",
  cancelRequest: "Cancel request",
  closeRequest: "Close",
  sendAgain: "Send again",
  recordAgain: "Record again",
  approveTitle: "Approve this write-off?",
  approveBody: "This takes the stock off now.",
  rejectTitle: "Reject this write-off",
  cancelTitle: "Cancel this write-off",
  rejectReason: "Why you reject it",
  cancelReason: "Why you cancel it",
  maxHint: (max) => `Up to ${max} characters. No personal data.`,
  optional: "Optional",
  doneApproved: "Approved. The stock was taken off.",
  doneRejected: "Rejected.",
  doneCancelled: "Cancelled.",
  notKnown: "We do not know if this was saved. Sending again is safe.",
  wait: (s) => (s ? `Too many requests. Try again in ${s} seconds.` : "Try again in a moment."),
  codes: {
    write_off_request_not_pending: "This request is no longer waiting.",
    time_in_future:
      "That time is in the future. If this device's clock is ahead, enter an earlier time.",
    write_off_request_not_expired: "That request has not expired. Open it to see its state.",
    adjustment_superseded:
      "These goods were counted or moved, or are being counted, so the loss could be taken off twice. Record it only if the loss happened afterwards.",
    adjustment_overlap_unconfirmed: "There is something new to check before approving.",
    counted_shortage_needs_count_session: "Record this shortage with a stock count instead.",
    tracking_identity_held: "This batch is on hold. Choose its hold status.",
    write_off_approval_forbidden: "You cannot approve this request.",
    transfer_changed: "Goods arrived after the request, or the transfer was closed.",
    return_no_longer_possible: "This return is not possible any more.",
    write_off_cancel_forbidden: "You cannot cancel this request.",
  },
  refused: "The request was not accepted.",
  formTitle: "Record a write-off",
  store: "Store",
  chooseStore: "Choose a store",
  storeChanged: "Changing the store clears the chosen locations and batches.",
  commonReason: "Reason",
  commonTime: "Time of loss",
  timeHint: "In this device's time. If you do not know, enter the last time you saw the goods.",
  now: "Now",
  addProduct: "Add a product",
  addLine: (name) => `Add ${name}`,
  remove: (name) => `Remove ${name}`,
  noLines: "No products yet.",
  ownReason: "A different reason for this product",
  ownTime: "A different time for this product",
  kind: "What happened",
  kinds: { event: "Lost, damaged or expired", counted_shortage: "Missing on the shelf" },
  noUnit: "This product never had stock at this store. Receive or count it first.",
  stockLoading: "Reading on hand…",
  chooseStoreFirst: "Choose a store to see what is on hand.",
  moreThanOnHand: "This is more than what is on hand.",
  serialRefused: "Products tracked by serial number cannot be written off here.",
  trackingUnknown: "This product's tracking is not known, so it cannot be written off here.",
  batchNote:
    "Batch figures show what was recorded and can be incomplete. If your batch is not listed, ask an owner or admin.",
  noBatchFound: "No batch of this product has a record at this store.",
  batchExpires: "Expires",
  batchNoneHere: "None recorded in this status and location",
  batchMoreThanHere: "This is more than this batch has in this status and location.",
  batchUse: (status) => `Use ${status}`,
  batchKept: "The batch chosen before",
  batchesFailed: "The batches could not be read.",
  otherLocation: "another location",
  submit: "Record",
  frozen: "This request was sent and we do not know if it was saved. It cannot be changed.",
  checkList: "Check the list",
  discardHeld: "Discard it",
  discardHeldBody:
    "First check Waiting for approval and Recorded without approval. If it is there, it was saved.",
  heldBanner: (store) => `A write-off for ${store} was sent and we do not know if it was saved.`,
  cannotCopy: "This request has goods with no product, which this form cannot record.",
  batchCopied: "The batch chosen before, not in this list",
  tooOld: "This was sent too long ago to send again. Check the list, then discard it.",
  selectRow: (store, products) => `Select ${store}: ${products}`,
  notTickable: {
    refused: "You cannot approve this one.",
    blocked: "Cannot be approved.",
    deleted: "This store was deleted.",
    partial: "Show all its products to select it.",
  },
  selectAll: (n) => `Select all shown (${n})`,
  clearSelection: "Clear selection",
  approveSelected: (n) => `Approve selected (${n})`,
  severalTitle: (n) => (n === 1 ? "Approve 1 request?" : `Approve ${n} requests?`),
  severalBody: "Each takes effect as soon as it is approved.",
  total: "Total value at selling price",
  unknownCount: (n) => `${n} with unknown value`,
  mayRepeat: "May be the same loss as another selected request",
  resultsTitle: "Approval results",
  outcome: {
    approved: "Approved",
    already: "No longer waiting",
    blocked: "Cannot be approved",
    overlap: "Something new to check",
    notAllowed: "You cannot approve it",
    notFound: "Not available",
    notKnown: "Not known",
    refused: "Not approved",
  },
  notSent: "Not sent",
  sending: "Sending…",
  stopAfter: "Stop after this one",
  paused: (s) => `Too many requests. Continue in ${s} seconds.`,
  resume: "Continue",
  summary: (approved, of) => `${approved} of ${of} approved.`,
  closeResults: "Close results",
  otherStore: (store) => `Switch to ${store} to record this again.`,
  locationGone: "This location is no longer used. Choose another.",
  countLink: "Open counts",
  errors: {
    store: "Choose a store.",
    lines: "Add at least one product.",
    tooMany: "One request holds up to 100 products.",
    quantity: "Enter a quantity.",
    quantityInvalid: "Use digits above zero, with up to 4 decimals.",
    unit: "This product has no unit at this store.",
    batch: "Choose the batch.",
    reason: "Say what happened.",
    tooLong: (max) => `Use ${max} characters or fewer.`,
    time: "Enter when the goods were lost.",
    future: "That time is in the future. If this device's clock is ahead, enter an earlier time.",
    tooOld: "That is more than 365 days ago.",
    duplicate: "This product is already listed for the same stock.",
    rejectReason: "Say why.",
  },
};

/** يوم، يومين (بعد منذ/بعد)، أيام، يومًا، يوم. */
function arDays(n: number): string {
  return ["يوم", "يومين", `${n} أيام`, `${n} يومًا`, `${n} يوم`][arForm(n)] as string;
}

/** طلب، طلبان (طلبين after a preposition or in a construct), طلبات، طلبًا، طلب. */
function arRequests(n: number, dual = "طلبان"): string {
  return ["طلب واحد", dual, `${n} طلبات`, `${n} طلبًا`, `${n} طلب`][arForm(n)] as string;
}

/** بعد ثانية، ثانيتين، ثوانٍ، ثانيةً، ثانية. */
function arSeconds(n: number): string {
  return ["ثانية واحدة", "ثانيتين", `${n} ثوانٍ`, `${n} ثانية`, `${n} ثانية`][arForm(n)] as string;
}

function arProducts(n: number): string {
  return ["منتج آخر", "منتجان آخران", `${n} منتجات أخرى`, `${n} منتجًا آخر`, `${n} منتج آخر`][
    arForm(n)
  ] as string;
}

const ar: Words = {
  tab: "الشطب",
  record: "تسجيل شطب",
  caption: "طلبات الشطب",
  requestKind: {
    write_off: "شطب",
    supplier_return: "إرجاع إلى مورّد",
    transfer_short_close: "إغلاق تحويل مع كمية ناقصة",
  },
  request: "الطلب",
  state: "عرض",
  states: {
    pending: "بانتظار الموافقة",
    expired: "منتهية المدة",
    recorded: "سُجّل دون موافقة",
    approved: "تمت الموافقة",
    rejected: "مرفوضة",
    cancelled: "ملغاة",
  },
  mine: "ما أستطيع الموافقة عليه فقط",
  clear: "مسح الفلاتر",
  waiting: (n) => `بانتظار الموافقة: ${arRequests(n)}`,
  oldest: (days) => (days === 0 ? "أقدمها اليوم" : `أقدمها منذ ${arDays(days)}`),
  blockedCount: (n) => `لا يمكن الموافقة على ${arRequests(n, "طلبين")}`,
  ownExpired: (n) => `انتهت مدة ${arRequests(n, "طلبين")} من طلباتك`,
  emptyWaiting: "لا شيء بانتظار الموافقة.",
  emptyFiltered: "لا يوجد طلب مطابق.",
  loadFailed: "تعذّرت قراءة طلبات الشطب.",
  loadMore: "تحميل المزيد",
  retry: "إعادة القراءة",
  nameUnknown: "الاسم غير متاح",
  you: "أنت",
  staff: "يستطيع فريق Retail Tower التسجيل والاطلاع، والموافقة لصاحب النشاط وفريقه.",
  open: "فتح",
  moreProducts: (n) => `+ ${arProducts(n)}`,
  noProduct: "بضاعة بلا منتج",
  value: "القيمة بسعر البيع",
  valueUnknown: "القيمة غير معروفة",
  unknownValue: {
    no_product: "بلا منتج",
    no_price: "لا يوجد سعر بيع",
    zero_price: "السعر صفر",
    currency: "السعر بعملة أخرى",
    unit: "الوحدة ليست قطعة واحدة",
  },
  status: "حالة المخزون",
  batch: "التشغيلة",
  batchRecorded: "المسجَّل من هذه التشغيلة هنا",
  batchShort:
    "المطلوب إخراجه من هذه التشغيلة أكبر من المسجَّل منها هنا. الموافقة تجعل رصيدها أقل من صفر.",
  location: "الموقع",
  primaryLocation: "الموقع الأساسي",
  quantity: "الكمية",
  unit: "الوحدة",
  reason: "السبب",
  lostAt: "وقت الفقد",
  recordedAt: "وقت التسجيل",
  recordedBy: "سجّله",
  decidedBy: "قرّر فيه",
  decidedAt: "وقت القرار",
  decisionReason: "سبب القرار",
  note: "ملاحظة",
  causeLabel: "سبب الانتظار",
  cause: {
    always: "كل عملية شطب تحتاج موافقة.",
    unknown_value: "القيمة غير معروفة.",
    over_limit: "القيمة فوق الحد المحدد للمتجر.",
    held_stock: "البضاعة محجوزة.",
    needs_owner_or_admin: "يجب أن يوافق عليه المالك أو مدير المؤسسة.",
  },
  overLimitHint:
    "يُحتسب في الحد أيضًا ما شطبه الشخص نفسه أو أرجعه إلى مورّد أو أغلقه كنقص في تحويل دون موافقة في هذا المتجر خلال آخر 24 ساعة.",
  expiresIn: (days) => (days === 0 ? "تنتهي مدته اليوم" : `تنتهي مدته بعد ${arDays(days)}`),
  notChanged: "بانتظار الموافقة. لم يتغيّر المخزون بعد.",
  takenOff: "خُصمت الكمية من المخزون. لم تكن هناك حاجة إلى موافقة.",
  approved: "تمت الموافقة وخُصمت الكمية من المخزون.",
  expired: "انتهت مدة الطلب، ولم يتغيّر المخزون.",
  rejected: "رُفض الطلب، ولم يتغيّر المخزون.",
  cancelled: "أُلغي الطلب، ولم يتغيّر المخزون.",
  blocked: "لا يمكن الموافقة عليه",
  block: {
    counted: "جُردت هذه البضاعة بعد الطلب. سجّله من جديد فقط إن لم يشمل الجرد هذا الفقد.",
    count_in_progress: "تُجرد هذه البضاعة الآن. انتظر انتهاء الجرد.",
    moved: "نُقلت هذه البضاعة. سجّل الطلب من جديد مع تحديد مكانها الحالي.",
    transfer_changed:
      "وصلت بضاعة بعد الطلب أو أُغلق التحويل. ألغِ الطلب أو ارفضه، ثم أغلق التحويل مع الكمية الناقصة من جديد إن بقي نقص.",
    return_no_longer_possible:
      "هذا الإرجاع غير ممكن الآن: المورّد غير نشط، أو إيصال الاستلام لم يصل إلى ERPNext بعد، أو أُوقف إرسال المشتريات إلى ERPNext، أو لم يبقَ من الكمية المستلمة ما يكفي لهذا الإرجاع.",
  },
  refusal: {
    own_request: "أنت من سجّل هذا الطلب، لذلك يجب أن يوافق عليه شخص آخر.",
    not_an_approver: "دورك يسمح بالتسجيل لا بالموافقة.",
    needs_owner_or_admin:
      "البضاعة التالفة أو المنتهية أو المحجوزة تحتاج مشاركة المالك أو مدير المؤسسة.",
    dispatched_transfer: "أنت من شحن هذا التحويل، لذلك يجب أن يوافق عليه شخص آخر. يمكنك رفضه.",
  },
  nobodyElse: "لا يوجد شخص آخر يمكنه الموافقة في هذا المتجر.",
  addPerson: "أضف شخصًا يستطيع الموافقة.",
  addApprover: "فتح الفريق",
  changeLimit: "تغيير قاعدة الشطب",
  higherOrNone: "أو يرفع المالك الحد، أو يختار عدم اشتراط الموافقة.",
  onlyNone: "رفع الحد لا يفيد لأن القيمة غير معروفة. يفيد فقط عدم اشتراط الموافقة.",
  notReleased: "تغيير القاعدة لا يمرّر هذا الطلب: ألغِه وسجّله من جديد.",
  storeDeleted: "حُذف هذا المتجر.",
  overlaps: "قد يكون هذا الفقد محسوبًا من قبل",
  overlapKind: {
    write_off: "طلب شطب آخر",
    move: "حركة مخزون",
    count: "جرد",
    supplier_return: "إرجاع إلى مورّد",
  },
  overlapWaiting: "ما زال منتظرًا",
  tick: "راجعتُ هذه الحركات، وهذا فقد منفصل.",
  onHand: "الرصيد",
  onHandAtStore: "الرصيد في هذا المتجر",
  onHandFailed: "تعذّرت قراءة الرصيد.",
  notAvailableTitle: "طلب الشطب غير متاح",
  notAvailable: "إما أنه غير متاح لك، أو لم يعد مفتوحًا.",
  back: "العودة إلى طلبات الشطب",
  approve: "موافقة",
  reject: "رفض",
  cancelRequest: "إلغاء الطلب",
  closeRequest: "إغلاق",
  sendAgain: "إرسال من جديد",
  recordAgain: "تسجيل من جديد",
  approveTitle: "الموافقة على هذا الشطب؟",
  approveBody: "سيُخصم من المخزون الآن.",
  rejectTitle: "رفض طلب الشطب",
  cancelTitle: "إلغاء طلب الشطب",
  rejectReason: "سبب الرفض",
  cancelReason: "سبب الإلغاء",
  maxHint: (max) => `حتى ${max} حرف. لا تكتب بيانات شخصية.`,
  optional: "اختياري",
  doneApproved: "تمت الموافقة وخُصمت الكمية.",
  doneRejected: "تم الرفض.",
  doneCancelled: "تم الإلغاء.",
  notKnown: "لا نعرف إن كان الطلب قد حُفظ. إعادة الإرسال آمنة.",
  wait: (s) => (s ? `طلبات كثيرة. أعد المحاولة بعد ${arSeconds(s)}.` : "أعد المحاولة بعد قليل."),
  codes: {
    write_off_request_not_pending: "هذا الطلب لم يعد بانتظار الموافقة.",
    time_in_future: "هذا الوقت في المستقبل. إن كانت ساعة الجهاز متقدمة، فأدخل وقتًا أسبق.",
    write_off_request_not_expired: "لم تنتهِ مدة ذلك الطلب. افتحه لمعرفة حالته.",
    adjustment_superseded:
      "جُردت هذه البضاعة أو نُقلت، أو تُجرد الآن، فقد يُخصم الفقد مرتين. سجّله فقط إن حدث الفقد بعد ذلك.",
    adjustment_overlap_unconfirmed: "هناك ما يجب مراجعته قبل الموافقة.",
    counted_shortage_needs_count_session: "سجّل هذا النقص بجرد للمخزون.",
    tracking_identity_held: "هذه التشغيلة محجوزة. اختر حالة الحجز المناسبة.",
    write_off_approval_forbidden: "لا يمكنك الموافقة على هذا الطلب.",
    transfer_changed: "وصلت بضاعة بعد الطلب أو أُغلق التحويل.",
    return_no_longer_possible: "لم يعد هذا الإرجاع ممكنًا.",
    write_off_cancel_forbidden: "لا يمكنك إلغاء هذا الطلب.",
  },
  refused: "لم يُقبل الطلب.",
  formTitle: "تسجيل شطب",
  store: "المتجر",
  chooseStore: "اختر متجرًا",
  storeChanged: "تغيير المتجر يمسح المواقع والتشغيلات المختارة.",
  commonReason: "السبب",
  commonTime: "وقت الفقد",
  timeHint: "بتوقيت هذا الجهاز. إن لم تكن تعرف، فأدخل آخر وقت رأيت فيه البضاعة.",
  now: "الآن",
  addProduct: "إضافة منتج",
  addLine: (name) => `إضافة ${name}`,
  remove: (name) => `إزالة ${name}`,
  noLines: "لا توجد منتجات بعد.",
  ownReason: "سبب مختلف لهذا المنتج",
  ownTime: "وقت مختلف لهذا المنتج",
  kind: "ما الذي حدث",
  kinds: { event: "فقد أو تلف أو انتهاء صلاحية", counted_shortage: "ناقص من الرف" },
  noUnit: "لم يكن لهذا المنتج رصيد في هذا المتجر من قبل. استلمه أو اجرده أولًا.",
  stockLoading: "تُقرأ الأرصدة…",
  chooseStoreFirst: "اختر متجرًا لمعرفة الرصيد.",
  moreThanOnHand: "هذه الكمية أكبر من الرصيد.",
  serialRefused: "لا يمكن هنا شطب المنتجات المتتبعة برقم مسلسل.",
  trackingUnknown: "طريقة تتبع هذا المنتج غير معروفة، لذلك لا يمكن شطبه هنا.",
  batchNote:
    "أرقام التشغيلات هي المسجَّلة فقط وقد تكون ناقصة. إن لم تجد تشغيلتك فاطلب من المالك أو مدير المؤسسة.",
  noBatchFound: "لا توجد تشغيلة لهذا المنتج مسجَّلة في هذا المتجر.",
  batchExpires: "تنتهي في",
  batchNoneHere: "لا رصيد مسجَّل منها في هذه الحالة وهذا الموقع",
  batchMoreThanHere: "هذه الكمية أكبر من رصيد التشغيلة في هذه الحالة وهذا الموقع.",
  batchUse: (status) => `اختيار ${status}`,
  batchKept: "التشغيلة المختارة من قبل",
  batchesFailed: "تعذّرت قراءة التشغيلات.",
  otherLocation: "موقع آخر",
  submit: "تسجيل",
  frozen: "أُرسل هذا الطلب ولا نعرف إن كان قد حُفظ. لا يمكن تعديله.",
  checkList: "مراجعة القائمة",
  discardHeld: "تجاهله",
  discardHeldBody: "راجع أولًا «بانتظار الموافقة» و«سُجّل دون موافقة». إن وجدته هناك فقد حُفظ.",
  heldBanner: (store) => `أُرسل طلب شطب لمتجر ${store} ولا نعرف هل حُفظ.`,
  cannotCopy: "في هذا الطلب بضاعة بلا منتج، ولا يمكن تسجيلها من هذا النموذج.",
  batchCopied: "التشغيلة المختارة من قبل، وليست في هذه القائمة",
  tooOld: "مضى وقت طويل على الإرسال فلا يمكن إعادته. راجع القائمة ثم تجاهله.",
  selectRow: (store, products) => `تحديد ${store}: ${products}`,
  notTickable: {
    refused: "لا يمكنك الموافقة على هذا الطلب.",
    blocked: "لا يمكن الموافقة عليه.",
    deleted: "حُذف هذا المتجر.",
    partial: "اعرض كل منتجاته لتحديده.",
  },
  selectAll: (n) => `تحديد كل المعروض (${n})`,
  clearSelection: "إلغاء التحديد",
  approveSelected: (n) => `الموافقة على المحدد (${n})`,
  severalTitle: (n) => `الموافقة على ${arRequests(n, "طلبين")}؟`,
  severalBody: "يُنفَّذ كل طلب فور الموافقة عليه.",
  total: "إجمالي القيمة بسعر البيع",
  unknownCount: (n) => `طلبات قيمتها غير معروفة: ${n}`,
  mayRepeat: "قد يكون الفقد نفسه في طلب محدد آخر",
  resultsTitle: "نتائج الموافقة",
  outcome: {
    approved: "تمت الموافقة",
    already: "لم يعد بانتظار الموافقة",
    blocked: "لا يمكن الموافقة عليه",
    overlap: "يوجد جديد يلزم مراجعته",
    notAllowed: "لا يمكنك الموافقة عليه",
    notFound: "غير متاح",
    notKnown: "غير معروف",
    refused: "لم تتم الموافقة",
  },
  notSent: "لم يُرسل",
  sending: "جارٍ الإرسال…",
  stopAfter: "التوقف بعد هذا الطلب",
  paused: (s) => `طلبات كثيرة. تابع بعد ${arSeconds(s)}.`,
  resume: "متابعة",
  summary: (approved, of) => `تمت الموافقة على ${approved} من ${of}.`,
  closeResults: "إغلاق النتائج",
  otherStore: (store) => `انتقل إلى متجر ${store} لتسجيله من جديد.`,
  locationGone: "لم يعد هذا الموقع مستخدمًا. اختر موقعًا آخر.",
  countLink: "فتح الجرد",
  errors: {
    store: "اختر متجرًا.",
    lines: "أضف منتجًا واحدًا على الأقل.",
    tooMany: "يتسع الطلب الواحد لـ 100 منتج.",
    quantity: "أدخل الكمية.",
    quantityInvalid: "استخدم أرقامًا أكبر من صفر، بحد أقصى 4 خانات عشرية.",
    unit: "لا توجد وحدة لهذا المنتج في هذا المتجر.",
    batch: "اختر التشغيلة.",
    reason: "اذكر ما حدث.",
    tooLong: (max) => `استخدم ${max} حرف أو أقل.`,
    time: "أدخل وقت فقد البضاعة.",
    future: "هذا الوقت في المستقبل. إن كانت ساعة الجهاز متقدمة، فأدخل وقتًا أسبق.",
    tooOld: "مضى على هذا الوقت أكثر من 365 يومًا.",
    duplicate: "هذا المنتج مضاف بالفعل للمخزون نفسه.",
    rejectReason: "اذكر السبب.",
  },
};

export function writeOffsCopyFor(locale: Locale): WriteOffsCopy {
  return { ...panelCopyFor(locale), ...(locale === "ar" ? ar : en) };
}

export function useWriteOffsCopy(): WriteOffsCopy {
  return writeOffsCopyFor(useLocale());
}
