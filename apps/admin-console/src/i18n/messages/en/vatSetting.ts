import type { vatSetting as ar } from "../ar/vatSetting";
import type { MessagesOf } from "../types";

/** English copy for the tenant's VAT registration switch (RT-1694). */
export const vatSetting: MessagesOf<typeof ar> = {
  "vatSetting.title": "VAT registration",
  "vatSetting.sub.manage":
    "Whether sales posted to the accounting system carry VAT. Only the tenant owner changes it, after the accountant has reviewed the change.",
  "vatSetting.sub.view": "View only. The tenant owner changes it.",
  "vatSetting.loadingNoun": "VAT setting",
  "vatSetting.loadFailed": "The VAT setting could not be loaded.",
  "vatSetting.sessionExpired": "Your session has ended. Sign in again.",
  "vatSetting.retry": "Try again",

  "vatSetting.field.state": "State",
  "vatSetting.field.changed": "Last change",
  "vatSetting.field.apply": "In the accounting system",
  "vatSetting.state.on": "Registered",
  "vatSetting.state.off": "Not registered",
  "vatSetting.changed.never":
    "Not changed since the tenant was created (not registered by default).",
  "vatSetting.changed.at": "{at}, by",
  "vatSetting.changed.reason": "Reason:",

  "vatSetting.apply.not_provisioned":
    "The tenant's site in the accounting system is not created yet.",
  "vatSetting.apply.pending": "Waiting to be applied in the accounting system.",
  "vatSetting.apply.applied": "Applied in the accounting system on {at}.",
  "vatSetting.apply.failed": "Not applied in the accounting system.",
  "vatSetting.apply.unknown": "Unknown status:",

  "vatSetting.turnOn": "Register the tenant…",
  "vatSetting.turnOff": "Cancel the registration…",

  "vatSetting.form.label": "Change VAT registration",
  "vatSetting.form.toOn": "The tenant will be VAT registered.",
  "vatSetting.form.toOff": "The tenant will not be VAT registered.",
  "vatSetting.warning.title": "Review this change with your accountant first",
  "vatSetting.warning.body":
    "This changes how tax is worked out on every sale posted to the accounting system from now on. Sales already posted do not change. Change it only after the tenant's accountant has reviewed it.",
  "vatSetting.form.reason": "Reason",
  "vatSetting.form.reasonHint":
    "Up to {max} characters, no personal data. Shown in the change history.",
  "vatSetting.form.reasonRequired": "Write a reason for the change.",
  "vatSetting.form.accountantConfirmed": "The tenant's accountant has reviewed this change.",
  "vatSetting.form.confirmRequired":
    "Confirm that the accountant reviewed the change before sending.",
  "vatSetting.form.submitOn": "Confirm registration",
  "vatSetting.form.submitOff": "Confirm cancelling the registration",
  "vatSetting.form.cancel": "Cancel",

  "vatSetting.saved.on":
    "The tenant is now VAT registered. It is applied in the accounting system shortly.",
  "vatSetting.saved.off":
    "The tenant's VAT registration is cancelled. It is applied in the accounting system shortly.",
  "vatSetting.changed409":
    "Someone else changed this setting just now. Nothing was recorded, and the state below was read again from the server.",
  "vatSetting.unchanged": "The setting already has this value. Nothing was recorded.",
  "vatSetting.ownerRequired": "Only the tenant owner changes this setting. Nothing was recorded.",
  "vatSetting.forbidden": "You cannot change this setting. Nothing was recorded.",
  "vatSetting.unavailable": "The VAT setting is not available now. Nothing was recorded.",
  "vatSetting.inProgress":
    "The same request is still being processed. Wait a moment, then send again.",
  "vatSetting.rateLimited": "Too many requests in a short time. Wait a moment, then try again.",
  "vatSetting.rateLimitedFor": {
    one: "Too many requests in a short time. Try again in {count} second.",
    other: "Too many requests in a short time. Try again in {count} seconds.",
  },
  "vatSetting.productsOpen":
    "VAT can't be turned on yet: some products have no VAT category that can be posted. Nothing was recorded.",
  "vatSetting.lines.products": "Product VAT categories",
  "vatSetting.lines.productsReady": "Every active product has a VAT category that can be posted.",
  "vatSetting.lines.undecided": {
    one: "{count} product has no VAT category chosen",
    other: "{count} products have no VAT category chosen",
  },
  "vatSetting.lines.otherRate": {
    one: "{count} product is at another rate, which can't be posted yet",
    other: "{count} products are at another rate, which can't be posted yet",
  },
  "vatSetting.lines.storeNote":
    "A store's own category counts too: if a product is not in the list, check its store values.",
  "vatSetting.lines.turnOnNote":
    "VAT can be turned on once each of them has a category that can be posted: 14%, zero-rated or exempt.",
  "vatSetting.lines.sales": "Sales waiting to post",
  "vatSetting.lines.waitingNone": "No sale is waiting.",
  "vatSetting.lines.waiting": {
    one: "{count} sale is waiting. It does not stop the change.",
    other: "{count} sales are waiting. They do not stop the change.",
  },
  "vatSetting.lines.waitNeedCategory": {
    one: "{count} has a product without a usable VAT category",
    other: "{count} have a product without a usable VAT category",
  },
  "vatSetting.lines.waitBeforeBooks": {
    one: "{count} is dated before the books start",
    other: "{count} are dated before the books start",
  },
  "vatSetting.lines.waitCreditHeld": {
    one: "{count} is a credit sale on hold",
    other: "{count} are credit sales on hold",
  },
  "vatSetting.rejected": "The server refused the command (status {status}). Nothing was recorded.",
  "vatSetting.code": "Code: {code}",
  "vatSetting.failed":
    "No answer arrived, so whether the setting changed is unknown. Sending again with the same value and reason is safe.",
};
