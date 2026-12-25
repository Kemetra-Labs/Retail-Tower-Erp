import type { purchaseOrders as ar } from "../ar/purchaseOrders";
import type { MessagesOf } from "../types";

export const purchaseOrders: MessagesOf<typeof ar> = {
  "purchaseOrders.tab": "Orders",
  "purchaseOrders.add": "New order",
  "purchaseOrders.addTitle": "New purchase order",
  "purchaseOrders.submit": "Confirm the order",
  "purchaseOrders.added": "Purchase order recorded.",
  "purchaseOrders.off": "Purchase orders are not on for this organization.",
  "purchaseOrders.switchReadFailed":
    "Whether purchase orders are on could not be checked. Receiving goods works as usual.",
  "purchaseOrders.view": "Orders shown",
  "purchaseOrders.view.onTheWay": "On the way",
  "purchaseOrders.view.all": "All orders",
  "purchaseOrders.empty": "No purchase orders at this store yet.",
  "purchaseOrders.noneOnTheWay": "Nothing is on the way to this store.",
  "purchaseOrders.noExpected": "Not set",
  "purchaseOrders.overdue": "Overdue",
  "purchaseOrders.linesCaption": "Items of the purchase order",
  "purchaseOrders.showLines": "Items of the order from {supplier} on {date}",
  "purchaseOrders.openOf": "Open the order from {supplier} on {date}",
  "purchaseOrders.detailTitle": "Purchase order",
  "purchaseOrders.notAvailable":
    "This order is not available to you at this store, or it does not exist.",
  "purchaseOrders.readFailed": "The purchase order could not be read.",
  "purchaseOrders.prices": "Expected unit cost and line cost, excluding VAT",
  "purchaseOrders.expectedTotal": "Expected total excluding VAT (not a debt)",
  "purchaseOrders.noSuppliers": "No active suppliers yet. Add one in Suppliers first.",
  "purchaseOrders.col.ordered": "Ordered",
  "purchaseOrders.col.received": "Received",
  "purchaseOrders.col.onTheWay": "On the way",
  "purchaseOrders.field.orderDate": "Order date",
  "purchaseOrders.field.expectedDate": "Expected date",
  "purchaseOrders.field.expectedCost": "Expected unit cost excl. VAT",
  "purchaseOrders.status.open": "Open",
  "purchaseOrders.status.partly_received": "Partly received",
  "purchaseOrders.status.received": "Received",
  "purchaseOrders.status.closed": "Closed",
  "purchaseOrders.status.cancelled": "Cancelled",
  "purchaseOrders.status.unknown": "Unknown status",
  "purchaseOrders.erp": "ERPNext",
  "purchaseOrders.erp.notSent": "Not sent to ERPNext",
  "purchaseOrders.erp.unknown": "Sent to ERPNext, state unknown",
  "purchaseOrders.plain.notSent":
    "Purchase orders are kept in Retail Tower and are not sent to ERPNext.",
  "purchaseOrders.plain.noEffect":
    "An order does not change stock or what the supplier is owed. Those change when goods are received and invoiced.",
  "purchaseOrders.plain.directInvoice":
    "A direct supplier invoice (receive and bill together) cannot be matched to an order in this version. Close such an order with “Nothing more expected”.",
  "purchaseOrders.returnNote":
    "A return does not reopen a purchase order. Replacement goods need a new order.",
  "purchaseOrders.confirm.title": "Record this purchase order?",
  "purchaseOrders.confirm.effect":
    "The order is kept in Retail Tower. It is not sent to ERPNext or to the supplier, and changes no stock and nothing owed. It cannot be edited: cancel and order again, or close what is left.",
  "purchaseOrders.confirm.record": "Record the order",
  "purchaseOrders.close.action": "Nothing more expected",
  "purchaseOrders.close.title": "Close this order?",
  "purchaseOrders.close.body":
    "Nothing more will be expected on this order. What was received stays as it is. This can't be undone.",
  "purchaseOrders.close.done": "Purchase order closed.",
  "purchaseOrders.cancel.action": "Cancel order",
  "purchaseOrders.cancel.title": "Cancel this order?",
  "purchaseOrders.cancel.body":
    "The order is cancelled and nothing can be received against it. This can't be undone.",
  "purchaseOrders.cancel.done": "Purchase order cancelled.",
  "purchaseOrders.receive.action": "Receive",
  "purchaseOrders.receive.intro":
    "Receiving against a purchase order: the supplier comes from the order. Change quantities and costs to what arrived, and remove what did not. Other products may be added.",
  "purchaseOrders.receive.effect": "Ordered items count towards the purchase order.",
  "purchaseOrders.receive.withExtra": "It includes the extra you accepted.",
  "purchaseOrders.receive.resumed":
    "An earlier try to record this receipt got no clear answer; it is shown as you sent it. Send it again: it will not be recorded twice. Any change makes it a new receipt.",
  "purchaseOrders.receive.left": "Left on the order: {left}",
  "purchaseOrders.receive.over": "Left on the order {left}, extra {extra}.",
  "purchaseOrders.receive.nothingLeft":
    "Nothing is left on this order line, so all of it is extra.",
  "purchaseOrders.receive.notOrdered": "Not on this order.",
  "purchaseOrders.extra.title": "More than was ordered",
  "purchaseOrders.extra.lead":
    "Nothing is recorded yet. These items bring more than is left on the order:",
  "purchaseOrders.extra.twice":
    "The usual cause is one delivery recorded twice. Check the goods receipts before accepting.",
  "purchaseOrders.extra.accept": "Accept the extra and record",
  "purchaseOrders.errors.orderInFuture": "The order date cannot be in the future.",
  "purchaseOrders.errors.expectedBeforeOrder": "The expected date is before the order date.",
  "purchaseOrders.errors.receiptBeforeOrder": "The receipt date is before the order date.",
  "purchaseOrders.errors.noOrderedLine":
    "Keep at least one item from the order, or receive without the order under Receive goods.",
  "purchaseOrders.errors.alreadyAdded":
    "This product is already on the order. Change its line instead.",
  "purchaseOrders.errors.tooManyLines": "An order takes at most {max} items.",
  "purchaseOrders.errors.tracked": "A batch- or serial-tracked product cannot be ordered yet.",
  "purchaseOrders.errors.off":
    "Nothing was recorded. Purchase orders were switched off for this organization. You can receive without an order under Receive goods.",
  "purchaseOrders.errors.openOrders":
    "Nothing changed. Some purchase orders are open or partly received. Receive, close or cancel them first, in every store.",
  "purchaseOrders.errors.notOpen":
    "Nothing was recorded. This order is no longer open: it was received, closed or cancelled. Check the order.",
  "purchaseOrders.errors.hasReceipts":
    "Nothing changed. Goods were already received on this order, so it cannot be cancelled. Use “Nothing more expected”.",
  "purchaseOrders.errors.mismatch":
    "Nothing was recorded. The receipt does not match the order: another supplier, product or unit, or a date before the order.",
  "purchaseOrders.errors.exceeds":
    "Nothing was recorded. More arrived than is left on the order. Check the quantities, or accept the extra.",
  "purchaseOrders.switch.title": "Purchase orders",
  "purchaseOrders.switch.on": "On",
  "purchaseOrders.switch.off": "Off",
  "purchaseOrders.switch.turnOn": "Switch on purchase orders",
  "purchaseOrders.switch.turnOff": "Switch off purchase orders",
  "purchaseOrders.switch.onBody":
    "An Orders section appears in Purchasing. Orders are kept in Retail Tower, are not sent to ERPNext, and change no stock and nothing owed.",
  "purchaseOrders.switch.offBody":
    "The Orders section is hidden; receiving goods works as usual. It can't be switched off while an order is open or partly received.",
  "purchaseOrders.switch.savedOn": "Purchase orders are on.",
  "purchaseOrders.switch.savedOff": "Purchase orders are off.",
  "purchaseOrders.switch.readOnly":
    "Only an owner or organization admin with access to every store can change this switch.",
  "purchaseOrders.switch.notAllowed":
    "Nothing changed. This switch is not available for you to change.",
  "purchaseOrders.switch.refused": "The switch could not be changed. Nothing changed.",
  "purchaseOrders.expectedCount": {
    one: "1 order still expected",
    other: "{count} orders still expected",
  },
  "purchaseOrders.overdueCount": {
    one: "1 overdue",
    other: "{count} overdue",
  },
  "purchaseOrders.proposal.title": "Filled from a reorder suggestion",
  "purchaseOrders.proposal.check":
    "Check the quantity, then choose the supplier and the expected cost. Nothing is recorded until you save.",
};
