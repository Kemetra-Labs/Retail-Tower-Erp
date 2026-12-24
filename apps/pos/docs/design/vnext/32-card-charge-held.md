# 32: A card charge the till could not record is kept until it is settled

**Status:** implemented by RTV-116 (design reviewed 2026-12-24). Replaces the resolution part of
[21-d-p1-card-outcome-unknown.md](21-d-p1-card-outcome-unknown.md) (§4.1, §4.2, §5.1 to §5.3, D-P1-1).
**Baseline:** `origin/main` `14277e40`. Card tender stays off (`POS_PULSE_FEATURE_CARD_TENDER`).

## 1. Problem

The card machine is standalone: it charges first and the cashier records the charge afterwards. RTV-84
made the till warn «لا تكرر الخصم» when recording fails, and close the other methods for that sale. The
warning lives in renderer memory. After an app restart, or for another operator, it is gone: the same
sale is offered for payment again and the customer can be charged twice.

## 2. Rules

| # | Rule |
|---|---|
| R1 | The cashier never declares a card outcome: no approved / declined / not sure choice. Rejected by the owner on 2026-11-03 (RT1044-OD-9, legacy RT-1044 c15252). |
| R2 | What the cashier may do is what RTV-84 already allows: record **the same charge, the same amount** again. |
| R3 | While the charge is held, that sale takes no other tender, no cashier cancel, no confirm, no Back. |
| R4 | Only a manager closes it without recording it, with the existing PIN approval and the existing confirmation that the charge was voided on the machine or never happened. |
| R5 | A restart, a lock or a session end never clears or reverses it. |
| R6 | It never blocks the till: with no manager in the shop, the cashier sets the sale aside and serves the next customer, and another cashier can sign in. |

## 3. Storage

**The held charge is a card tender line in state `applying`** (the reviewed choice of doc 21 §3.1, still
valid): `amount_applied_minor` = the amount sent, no `applied_at`. No new state and no new FSM edge
(`applying → applied | refused` are legal already). Every "live tender" predicate already includes
`applying`, so hold on session end, re-attach, Back and the force-fail restriction need no change.

**Setting aside needs one column.** `payment_attempts_one_started_per_terminal` allows one `started`
attempt per terminal, so an open uncertain sale stops the next one. Migration (next free number,
0081 today), no table rebuild:

```sql
ALTER TABLE payment_attempts ADD COLUMN set_aside_at TEXT NULL;
DROP INDEX payment_attempts_one_started_per_terminal;
CREATE UNIQUE INDEX payment_attempts_one_started_per_terminal
  ON payment_attempts (terminal_id) WHERE state = 'started' AND set_aside_at IS NULL;
```

The cart of a set-aside sale also gets `carts.parked_at`. Held carts, the lock screen, the update safe
point and the cart guards already skip a parked cart; the parked list and its limit read
`state = 'editing'` only, so a frozen parked cart does not appear there.

**No outbox rebuild.** `payment_action_outbox` has a closed `action_kind` CHECK. The hold is not a
completed action, so it writes no outbox row and the failed idempotency key stays free. Recording it later
writes the normal `tender.apply` row. A manager close writes the normal `payment.cancel` row, and the line
keeps its amount with `refusal_reason = 'card_charge_closed_by_manager'`.

## 4. Main-process behaviour

"Held line" = an `external_card_terminal` line in `applying`.

1. **Hold.** In `tender.apply`, after the session gate passed, a card apply that ends in a refusal or a
   throw writes the held line. One transaction re-reads first and writes nothing when this key is already
   recorded, nothing is left to pay, a held line exists, or the attempt is not `started`. No hold on
   `card_tender_disabled`. A caller refused by the session gate writes nothing: the RTV-84 screen warning
   still stands, and the cashier presses again after unlocking.
2. **Record again.** A card apply on an attempt with a held line and the same amount moves that line to
   `applied` and stores the reference. It is allowed even if the card flag was switched off meanwhile.
   Another amount is refused.
3. **Guards, inside the state machines** (`card_charge_unresolved`, a new refusal reason): with a held line,
   cash or voucher apply, reverse of another line, confirm and cancel are refused. The voucher and confirm
   handlers also check before they call the voucher server. A set-aside sale refuses "record again" too.
4. **Set aside** (`payments.setAside`): the owner's open attempt with a held line. Sets both columns in one
   transaction. The till is free and sign-out works.
5. **Open again** (`payments.resumeSetAside`): the operator who made the sale, in any later session, when no
   other sale is in progress. Clears both columns and binds attempt and cart to the session.
6. **Someone else signs in** (cashier or manager) while an uncertain sale is open: it is set aside
   automatically, whatever else was paid on it, so the till never locks and a manager is not forced into
   recovery mode. If that write fails, the ordinary stuck-payment rule decides, and a manager can still
   close the sale from there (it cannot be completed).
7. **No second payment.** `payments.start` refuses a cart that has a set-aside attempt, in the cart
   eligibility check. There is no second unique index for it: an index that failed to build on an old
   database would stop the till from starting.
8. **Manager close.** `recovery.cancelAttempt` on a set-aside sale spends the approval, closes the held line,
   cancels the attempt and voids the cart in **one** transaction. It never returns to the cashier for
   payment. As for any payment today, a manager cannot close their own: another manager does, or they
   record the charge.
9. **Audit.** New local-only categories `tender.charge_unrecorded`, `payment.set_aside`,
   `payment.set_aside_resumed`, `payment.set_aside_closed`. `payment.recovery_cancelled` keeps its exact
   payload, because the server refuses an unknown key.

Readers that must skip a set-aside attempt: `findStartedByTerminal`, `bindSessionHasLiveTender`,
`held-attempts` (`findStuck`, `startedFor`), session admission, the lock screen's tender sum, the
safe-point probe, `sessionInCheckout`, and the recovery `stuckRow`. The app-update safe point stays
conservative.

## 5. Screens

- **Checkout** after a restart reads the open attempt on arrival (through `getResumeState`), so the warning
  shows before any method is tapped. A held line drives the same notices as RTV-84 (M-P31 to M-P35).
  Renderer memory stays as the fallback for a charge main could not hold: the RTV-84 lines and «إلغاء»
  are unchanged then.
- **In the cancel slot, while the charge is held:** «تعليق البيع وخدمة العميل التالي» (M-P36). It sets the
  sale aside and opens a new sale. «إلغاء» is not offered, because main refuses it.
- **While a card answer is unread:** only the read is offered. A cancel would ask the cashier to void on the
  machine and then be refused. If a cancel is refused all the same (M-P38), the screen says not to record a
  voided charge and sends the cashier to the set-aside.
- **Parked sales:** a section above the parked list for this cashier's set-aside card sales (M-H2), counted
  in the badge, with «متابعة». It opens the sale on the Sale screen, whose «الدفع» leads back to the
  warning. It says a manager can close the sale.
- **Manager recovery:** lists each set-aside sale with its uncertain amount, never as paid card money, with
  a confirmation that the machine was checked: the charge was voided, or never happened. The manager's own
  sale is explained, with no button.
- **Copy:** while the charge is held, M-P31, M-P32 and M-P34 name the set-aside instead of «إلغاء».

## 6. Limits, stated

- No outcome selector, no decline button, no "unverifiable" close (D-P1-4), no manager completion (D-P1-5).
  An ordinary decline is unaffected: the cashier leaves the card entry before recording anything.
- **Power loss between the charge and the button press.** Nothing has reached the till yet, so nothing is
  held. Holding from the moment the entry opens would turn «رجوع» into "not charged", the rejected choice.
  A warning that blocks nothing is possible as separate work.
- **The same goods can be rung up again** after a set-aside. The screen warns and the audit row stays.
- **Cash on an uncertain sale keeps the shift open** (RTV-100, a prerequisite) until its cashier records the
  charge or a manager closes the sale. The next cashier can still sell on that shift.

## 7. Tests (written first)

Hold on refusal and on throw; no hold with the flag off, on a session refusal, on a recorded key or on a
paid sale; hold survives reopening the
database; record again; other amount refused; each guard of §4.3 and that the approval is not spent;
set aside, next sale paid in cash, open again, record, settle; set aside then sign out; another cashier's
sign-in, with and without cash; restart then owner sign-in; manager close and its rollback; a second start for
the same cart refused;
capture payload unchanged; migration keeps rows and still refuses a second open attempt; renderer: warning
after a restart, set aside, the list, no other method offered.
