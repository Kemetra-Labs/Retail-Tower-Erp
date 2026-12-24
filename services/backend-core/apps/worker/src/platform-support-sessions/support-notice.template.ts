/**
 * RTV-58 — the support access emails, Arabic first then English. Pure; no I/O.
 *
 * Content is allowlisted: the shop's name, the staff member's display name and the kind of access.
 * Never the reason, the contact attempts, an address or, for an owner recovery, who the new owner is. No link: a mail about access to a shop must
 * not teach people to follow links in one. `tags` carry only a stable template id and the subject.
 */
import type { SupportNoticeSubject } from "@data-pulse-2/db";

import { escapeHtml } from "../email";
import type { RecoveryFacts } from "./support-notice.repository";

export interface SupportNoticeEmail {
  readonly to: string;
  readonly subject: string;
  readonly textBody: string;
  readonly htmlBody: string;
  readonly tags: Readonly<Record<string, string>>;
}

export interface SupportNoticeContent {
  readonly to: string;
  readonly subject: SupportNoticeSubject;
  readonly shopName: string;
  /** Null when the staff member has no name fit to show. */
  readonly staffName: string | null;
  /** Only for a `request`. */
  readonly repair: boolean;
  /** False for someone who can't open the shop's support page. */
  readonly canAct: boolean;
  /** Only for an owner recovery. */
  readonly recovery: RecoveryFacts | null;
}

interface Wording {
  readonly subject: string;
  readonly lines: readonly string[];
}

const NAME_MAX_LENGTH = 80;

/** One line without control or direction characters: a name can't add a header, a line or reorder the text. */
function oneLine(name: string): string {
  const clean = name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim();
  const chars = [...clean];
  return chars.length > NAME_MAX_LENGTH ? `${chars.slice(0, NAME_MAX_LENGTH).join("")}…` : clean;
}

function arabic(c: SupportNoticeContent, shop: string, staff: string | null): Wording {
  const who = staff === null ? "أحد موظفي دعم Retail Tower" : `${staff} من دعم Retail Tower`;
  if (c.subject === "request") {
    const what = c.repair ? "إجراء إصلاحات فنية في" : "الاطلاع على";
    return {
      subject: `طلب دعم لمتجر ${shop}`,
      lines: [
        `يطلب ${who} إذنك من أجل ${what} حساب متجر ${shop}.`,
        "لن يبدأ هذا الدخول قبل موافقتك. يمكنك الموافقة أو الرفض من لوحة تحكم Retail Tower.",
      ],
    };
  }
  if (c.subject === "emergency") {
    return {
      subject: `دخول طارئ للدعم إلى متجر ${shop}`,
      lines: [
        `دخل ${who} إلى حساب متجر ${shop} دخولًا طارئًا، لمدة ساعة واحدة على الأكثر.`,
        c.canAct
          ? "يمكن لمالك المتجر إيقاف الدخول ومراجعته من لوحة تحكم Retail Tower."
          : "وصلتك هذه الرسالة لأننا لم نجد مالكًا أو مديرًا للمتجر يمكن إبلاغه. إذا لم تكن مالك المتجر، فمن فضلك أبلغه.",
      ],
    };
  }
  if (c.subject !== "suspension") return arabicRecovery(c, shop, who);
  return {
    subject: `تم إيقاف حساب متجر ${shop}`,
    lines: [`أوقف فريق Retail Tower حساب متجر ${shop}.`, "إذا لم تكن تتوقع ذلك، تواصل مع دعم Retail Tower."],
  };
}

function english(c: SupportNoticeContent, shop: string, staff: string | null): Wording {
  const who = staff === null ? "A Retail Tower support staff member" : `${staff} from Retail Tower support`;
  if (c.subject === "request") {
    const what = c.repair ? "make technical repairs in" : "view";
    return {
      subject: `Support request for ${shop}`,
      lines: [
        `${who} asks for your permission to ${what} the account of ${shop}.`,
        "This access does not start before you approve it. You can approve or decline it in the Retail Tower Console.",
      ],
    };
  }
  if (c.subject === "emergency") {
    return {
      subject: `Emergency support entry to ${shop}`,
      lines: [
        `${who} entered the account of ${shop} in an emergency, for one hour at most.`,
        c.canAct
          ? "The shop's owner can stop and review it in the Retail Tower Console."
          : "You get this email because we found no owner or admin of the shop to tell. If you are not the shop's owner, please tell them.",
      ],
    };
  }
  if (c.subject !== "suspension") return englishRecovery(c, shop, who);
  return {
    subject: `${shop} was suspended`,
    lines: [`Retail Tower suspended the account of ${shop}.`, "If you did not expect this, contact Retail Tower support."],
  };
}

function arabicRecovery(c: SupportNoticeContent, shop: string, who: string): Wording {
  if (c.subject === "recovery_accepted") {
    return {
      subject: `مالك جديد لمتجر ${shop}`,
      lines: [`انضم مالك جديد إلى متجر ${shop}.`, "إذا لم تكن تتوقع ذلك، تواصل مع دعم Retail Tower."],
    };
  }
  const stop = c.recovery?.toldAsOwner
    ? "إذا لم يكن هذا صحيحًا، سجّل الدخول إلى لوحة تحكم Retail Tower. أي دخول منك إليها يوقف هذه العملية، حتى لو كنت موافقًا عليها."
    : "إذا لم يكن هذا صحيحًا، ألغِ هذه العملية من لوحة تحكم Retail Tower.";
  if (c.subject === "recovery_completed") {
    return {
      subject: `دعوة مالك جديد لمتجر ${shop}`,
      lines: [`أرسل ${who} دعوة إلى مالك جديد لمتجر ${shop}. الدعوة صالحة لمدة 7 أيام.`, stop],
    };
  }
  return {
    subject: `طلب إضافة مالك جديد لمتجر ${shop}`,
    lines: [
      `بدأ ${who} إضافة مالك جديد لمتجر ${shop}، لأن أحد مالكيه أبلغنا بأنه فقد الدخول إلى حسابه.`,
      `لن تُرسل الدعوة قبل مرور ${c.recovery?.waitHours ?? 24} ساعة على الأقل من أول محاولة لإبلاغ الجميع.`,
      stop,
    ],
  };
}

function englishRecovery(c: SupportNoticeContent, shop: string, who: string): Wording {
  if (c.subject === "recovery_accepted") {
    return {
      subject: `${shop} has a new owner`,
      lines: [`A new owner joined ${shop}.`, "If you did not expect this, contact Retail Tower support."],
    };
  }
  const stop = c.recovery?.toldAsOwner
    ? "If this is not right, sign in to the Retail Tower Console. Any visit to it by you stops this, even if you agree with it."
    : "If this is not right, cancel it in the Retail Tower Console.";
  if (c.subject === "recovery_completed") {
    return {
      subject: `New owner invited to ${shop}`,
      lines: [`${who} invited a new owner to ${shop}. The invitation is valid for 7 days.`, stop],
    };
  }
  return {
    subject: `New owner requested for ${shop}`,
    lines: [
      `${who} started adding a new owner to ${shop}, because one of its owners told us they lost access to their account.`,
      `The invitation is not sent before at least ${c.recovery?.waitHours ?? 24} hours after we first tried to tell everyone.`,
      stop,
    ],
  };
}

export function renderSupportNoticeEmail(content: SupportNoticeContent): SupportNoticeEmail {
  const shop = oneLine(content.shopName);
  const staff = content.staffName === null ? null : oneLine(content.staffName);
  const ar = arabic(content, shop, staff);
  const en = english(content, shop, staff);
  const html = (w: Wording): string => w.lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
  return {
    to: content.to,
    subject: `${en.subject} | ${ar.subject}`,
    textBody: `${ar.lines.join("\n")}\n\n----\n\n${en.lines.join("\n")}`,
    htmlBody: `<div dir="rtl" lang="ar">${html(ar)}</div><hr><div dir="ltr" lang="en">${html(en)}</div>`,
    tags: { template_id: "support-access.notice", subject: content.subject },
  };
}
