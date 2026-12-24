import { type Locale, useLocale } from "@/i18n";
import type { WriteOffRequest } from "@/lib/write-off-queries";
import { type WriteOffsCopy, writeOffsCopyFor } from "./writeOffsCopy";

/**
 * RTV-46 the words of the two requests that wait beside the write-offs: a return to a supplier and
 * a transfer closed short. What a screen says about one request comes from `useKindCopy`, which is
 * the write-off copy with that kind's own words over it. Native Arabic review by a person is RT-1727.
 */
type Kind = WriteOffRequest["kind"];

interface KindFactsWords {
  supplier: string;
  returnReason: string;
  returnDate: string;
  cost: string;
  goodsLeft: string;
  goodsLeftYes: string;
  goodsLeftNo: string;
  handOver: string;
  datedOnApproval: string;
  billed: string;
  openReturns: string;
  from: string;
  to: string;
  dispatchedBy: string;
  dispatchedAt: string;
  receivedBy: string;
  nobodyReceived: string;
  openTransfer: string;
}

const facts: Readonly<Record<Locale, KindFactsWords>> = {
  en: {
    supplier: "Supplier",
    returnReason: "Reason",
    returnDate: "Return date",
    cost: "Cost, excluding VAT",
    goodsLeft: "Goods when it was asked",
    goodsLeftYes: "Already with the supplier",
    goodsLeftNo: "Still in the store",
    handOver: "If the goods are still in the store, hand them to the supplier now.",
    datedOnApproval: "The return is dated on the day it is approved.",
    billed: "A supplier invoice already bills this goods receipt.",
    openReturns: "Open returns",
    from: "From store",
    to: "To store",
    dispatchedBy: "Dispatched by",
    dispatchedAt: "Dispatched",
    receivedBy: "Received by",
    nobodyReceived: "Nothing was received",
    openTransfer: "Open transfer",
  },
  ar: {
    supplier: "المورّد",
    returnReason: "السبب",
    returnDate: "تاريخ الإرجاع",
    cost: "التكلفة دون ضريبة القيمة المضافة",
    goodsLeft: "البضاعة وقت الطلب",
    goodsLeftYes: "عند المورّد بالفعل",
    goodsLeftNo: "ما زالت في المتجر",
    handOver: "إن كانت البضاعة ما زالت في المتجر، فسلّمها إلى المورّد الآن.",
    datedOnApproval: "يُؤرَّخ الإرجاع بيوم الموافقة عليه.",
    billed: "توجد فاتورة مورّد تشمل إيصال الاستلام هذا.",
    openReturns: "فتح المرتجعات",
    from: "من متجر",
    to: "إلى متجر",
    dispatchedBy: "شحنه",
    dispatchedAt: "وقت الشحن",
    receivedBy: "استلمه",
    nobodyReceived: "لم يُستلم شيء",
    openTransfer: "فتح التحويل",
  },
};

export function useKindFactsCopy(): KindFactsWords {
  return facts[useLocale()];
}

type Own = Pick<
  WriteOffsCopy,
  | "takenOff"
  | "approved"
  | "approveTitle"
  | "approveBody"
  | "rejectTitle"
  | "cancelTitle"
  | "doneApproved"
  | "cannotCopy"
  | "notReleased"
> & {
  always: string;
  /** Why an owner or admin must take part, when this kind has its own reason. */
  ownerOrAdmin?: string;
  tick?: string;
  overlaps?: string;
  overlapNote?: string;
  overlapKind?: WriteOffsCopy["overlapKind"];
  mayRepeat?: string;
};

const own: Readonly<Record<Locale, Readonly<Record<Exclude<Kind, "write_off">, Own>>>> = {
  en: {
    supplier_return: {
      takenOff: "Return recorded and taken off stock. No approval was needed.",
      approved: "Approved. The return is recorded and taken off stock.",
      approveTitle: "Approve this return to the supplier?",
      approveBody: "This takes the goods off stock now, and records the return.",
      rejectTitle: "Reject this return",
      cancelTitle: "Cancel this return",
      doneApproved: "Approved. The return was recorded.",
      cannotCopy: "To ask again, record the return again under Purchasing.",
      notReleased:
        "A new rule does not release this request: cancel it and record the return again.",
      always: "The shop's rule asks for approval every time.",
      overlaps: "Stock may already be without these goods",
      overlapNote:
        "Once it is approved, stock goes down again. Count the product after the approval.",
      overlapKind: {
        write_off: "A write-off",
        move: "A stock move",
        count: "A count",
        supplier_return: "Another return to a supplier",
      },
      mayRepeat: "May be the same goods as another selected request",
      tick: "I checked these. This return is separate.",
    },
    transfer_short_close: {
      takenOff: "The transfer was closed short. No approval was needed.",
      approved: "Approved. The transfer was closed short.",
      approveTitle: "Approve closing this transfer short?",
      approveBody: "What has not arrived is written off as a loss, and the transfer is closed now.",
      rejectTitle: "Reject closing this transfer short",
      cancelTitle: "Cancel this request",
      doneApproved: "Approved. The transfer was closed.",
      cannotCopy: "To ask again, open the transfer and close it short again.",
      notReleased:
        "A new rule does not release this request: cancel it and close the transfer short again.",
      always: "The shop's rule asks for approval every time.",
      ownerOrAdmin: "An owner or admin must take part in closing a transfer short.",
    },
  },
  ar: {
    supplier_return: {
      takenOff: "سُجّل الإرجاع وخُصمت الكمية من المخزون. لم تكن هناك حاجة إلى موافقة.",
      approved: "تمت الموافقة. سُجّل الإرجاع وخُصمت الكمية من المخزون.",
      approveTitle: "الموافقة على هذا الإرجاع إلى المورّد؟",
      approveBody: "ستُخصم البضاعة من المخزون الآن ويُسجَّل الإرجاع.",
      rejectTitle: "رفض طلب الإرجاع",
      cancelTitle: "إلغاء طلب الإرجاع",
      doneApproved: "تمت الموافقة وسُجّل الإرجاع.",
      cannotCopy: "لطلبه مرة أخرى، سجّل الإرجاع من جديد في المشتريات.",
      notReleased: "تغيير القاعدة لا يمرّر هذا الطلب: ألغِه وسجّل الإرجاع من جديد.",
      always: "قاعدة المتجر تطلب الموافقة في كل مرة.",
      overlaps: "قد تكون هذه البضاعة خُصمت من المخزون من قبل",
      overlapNote: "بعد الموافقة عليه ينقص المخزون مرة أخرى. اجرد الصنف بعد الموافقة.",
      overlapKind: {
        write_off: "طلب شطب",
        move: "حركة مخزون",
        count: "جرد",
        supplier_return: "إرجاع آخر إلى مورّد",
      },
      mayRepeat: "قد تكون البضاعة نفسها في طلب محدد آخر",
      tick: "راجعتُ هذه الحركات، وهذا إرجاع منفصل.",
    },
    transfer_short_close: {
      takenOff: "أُغلق التحويل مع الكمية الناقصة. لم تكن هناك حاجة إلى موافقة.",
      approved: "تمت الموافقة وأُغلق التحويل مع الكمية الناقصة.",
      approveTitle: "الموافقة على إغلاق هذا التحويل مع الكمية الناقصة؟",
      approveBody: "ما لم يصل يُشطب كخسارة ويُغلق التحويل الآن.",
      rejectTitle: "رفض إغلاق التحويل مع الكمية الناقصة",
      cancelTitle: "إلغاء هذا الطلب",
      doneApproved: "تمت الموافقة وأُغلق التحويل.",
      cannotCopy: "لطلبه مرة أخرى، افتح التحويل وأغلقه مع الكمية الناقصة من جديد.",
      notReleased: "تغيير القاعدة لا يمرّر هذا الطلب: ألغِه وأغلق التحويل مع الكمية الناقصة من جديد.",
      always: "قاعدة المتجر تطلب الموافقة في كل مرة.",
      ownerOrAdmin: "إغلاق تحويل مع كمية ناقصة يحتاج مشاركة المالك أو مدير المؤسسة.",
    },
  },
};

function kindCopyFor(locale: Locale, kind: Kind): WriteOffsCopy {
  const c = writeOffsCopyFor(locale);
  if (kind === "write_off") return c;
  const { always, ownerOrAdmin, ...words } = own[locale][kind];
  return {
    ...c,
    ...words,
    cause: { ...c.cause, always },
    refusal: { ...c.refusal, needs_owner_or_admin: ownerOrAdmin ?? c.refusal.needs_owner_or_admin },
  };
}

/** The words for one request, by what approving it does. */
export function useKindCopy(kind: Kind): WriteOffsCopy {
  return kindCopyFor(useLocale(), kind);
}
