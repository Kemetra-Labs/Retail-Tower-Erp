# 33: Voucher payments that cannot lose the voucher or the cash (RTV-102)

Status: built; the plan and the code each had an independent review. Vouchers stay off: `payments.confirm`
gets no voucher client in production, before and after this change. Builds on doc 32 (RTV-116). Main-process design, plus one renderer line.

## 1. The faults

1. **Cancelled during the redeem.** The server uses the voucher, the settle is refused, and nothing
   gives the voucher back.
2. **Redeem answer lost.** The till treats the voucher as never used and does nothing more.
3. **60.00 cash and a 40.00 voucher that fails.** The attempt ends `failed` with the cash still on
   it. The cart reads as unpaid and no list shows the cash.

Same family, found by reading: `payments.cancel` reverses a used voucher on the till only.

## 2. What the server does (voucher contract V-A, read in `vouchers-pos.service.ts`)

- The redeem answer is stored for 72 h under the `Idempotency-Key` and the exact body, which
  includes `operatorUserId`. The same key and body get the same 200 again. Refusals are not stored.
- A token lives 240 s and is used once. Checks run in this order: unknown or used, 404
  `intent_token_not_found` (a wrong attempt is refused between the two); 400 `intent_token_expired`;
  then the voucher's state, 409.
- So on a repeated ask, `intent_token_expired`, `voucher_already_redeemed`, `voucher_cancelled`,
  `voucher_expired` and `voucher_branch_mismatch` prove this token used nothing. Every other refusal
  leaves it open.
- A stored 200 is served to the paired till alone. Any other ask needs the cashier still signed in, or
  it gets a 403 before the token is looked at.
- `reverse` needs the `redemption_id`, is idempotent, and refuses a redemption a synced sale uses.

## 3. Design: a voucher never ends a payment

**Rule A.** `payments.confirm` never fails an attempt because of a voucher. It either settles or
leaves the attempt `started`. The cash and the card are then where every existing rule already looks:
the payment screen, recovery, the terminal's one open payment, and the shift hold of RTV-100. When
the voucher is refused, the cashier finishes with other money or cancels. When it is unanswered, the
cashier asks again or cancels.

**Rule B.** A voucher line whose redeem may have been sent leaves `applied` only towards
`reversal_pending`, unless the server proved the voucher was not used (§3.2), in the same transaction as the event that decides it. Only the deferred resolver
talks to the server after that.

### 3.1 Before the redeem is sent

A new nullable column, `payment_tender_lines.voucher_redeem_operator_user_id` (migration 0083),
is written before the request leaves. Not null means "may have been used". It also holds the exact `operatorUserId`, so the same body can be sent after a restart. A till with no
device token also writes it, though nothing leaves: the next ask then counts as a repeated one, which is
the safe side. The key is
`<tender_line_id>:redeem`, one per line for ever.

### 3.2 One place asks: the voucher redeemer

`voucher-redeemer.ts` is the only code that sends a redeem. Confirm and the resolver both use it. It
keeps one ask in flight per line: a second caller waits for the same answer. Just before it sends, with
no await in between, it reads the line again and writes the marker. A line never sent goes only while it
is `applied` on a `started` payment, so a voucher the cancel has closed is never used. A line already
marked goes while it is `applied` or `reversal_pending`. The answer is applied once, to the line as it
is by then:

| Answer | Result |
|---|---|
| The line already has a redemption id | Nothing is sent. Used by this payment. |
| Redeemed | The id is stored, whatever the line's state is by now. `last_action_id` is not touched. |
| Refused, and this was the first ask, or the reason is one of the five in §2 | Never used. The line goes to `reversed` and `tender.reversed` is written. |
| No answer, or any other refusal on a repeated ask | Unknown. Nothing changes. |

HTTP 408 and a 4xx without an error code count as no answer: they may come from something between the
till and the server.

Confirm redeems its `applied` voucher lines in order and stops at the first that is not redeemed, with
the refusal reason used today, or when the session is lost. The attempt stays `started`. A cashier is needed only for a line never
sent; a repeated ask uses the stored `operatorUserId`.

After every answer the session must be the same and not conflict-locked, else
`no_session`. The rest is in `PaymentAttemptFsm.confirm`, so no caller can miss it: it refuses
`dependency_unavailable` while an `applied` voucher line has no redemption id, or any line is
`reversal_pending` (sale finalization would refuse that sale). A settle that is refused or throws
changes nothing on the lines, and a second confirm settles without redeeming again.

This replaces `failAttemptWithCompensation`. The confirm handler no longer needs a reverse client.

### 3.3 Cancel

In `PaymentAttemptFsm.cancel`, so every caller gets it: a voucher line with a marker or a
redemption id goes to `reversal_pending`; a voucher never sent goes to `reversed`, as today. Pending
lines are audited `tender.reversal_pending`, also when a manager closes an uncertain card sale. The
cancel answer already has `reversal_pending_tender_line_ids`. A replay is rebuilt from the outbox rows
`<key>:rev:<line>`, which nothing rewrites, so it stays the same after the resolver has run.
After the commit the handler starts the resolver.

Fault 1 is then: cancel moves the line to `reversal_pending`; the late redeem answer stores the id on
it; the settle is refused; the resolver reverses it.

### 3.4 `tender.reverse` on a voucher line

Today it asks the server first and moves the line after. A crash between the two would leave an
`applied` line whose voucher was given back, and a confirm would settle on it. The line now moves to
`reversal_pending`, the answer is `reversal_pending`, and the resolver asks the server. The payment cannot settle until the voucher is
given back (§3.2). No screen calls this today.

### 3.5 The resolver

- A pending line with no redemption id but a marker goes through the redeemer (§3.2), then is reversed
  if it was used. If the answer is unknown it stays pending and is logged.
- It asks at once, not after the token's 240 s. That can use a voucher only to give it back, but a
  later ask may find the cashier signed out.
- Lines are re-read before each step; one that is no longer pending is skipped.
- It runs at app start, after a confirm or cancel that left something pending, and every 5 minutes. A
  run asked for during a run is repeated, not dropped.
- An `applied` line is never touched, so a settled sale's voucher is never given back.

The redeemer is not built in production, because wiring is out of scope. Whoever wires it gives the
same object to both confirm handlers (cashier and manager recovery) and to the resolver.

### 3.6 Manager recovery and updates

- A manager may complete a payment whose vouchers are all redeemed. The two guards of §3.2 are also
  checked first, before the approval is used and before cash is collected. A pending voucher no longer counts
  as paid in the amount shown.
- A pending line with no redemption id does not hold back an app update. Everything needed to ask again
  is on disk, and such a line may stay for days (§5).

### 3.7 The payment screen

After a refused settle that leaves money due, the screen goes back to the method list with the
recorded amounts and the rest due. `dependency_unavailable` with money due says the voucher could not
be used. With nothing due it names both ways on: confirm again, or cancel and hand the money back.

## 4. Acceptance criteria

1. Faults 1 and 2: the voucher is usable again after cancel, also after a restart. Before the cashier
   decides, it stays held by the open payment on purpose.
2. Fault 3: the attempt stays `started`. `payments.start` for the cart returns that same attempt, never
   a new one, and the screen shows the 60.00.
3. Only `reversal_pending` lines are reversed, and no settle counts one.

## 5. Not solved here

- **A used voucher whose id is lost for good.** The server fails between its commit and storing the
  answer, the till is off for more than 72 h, or it is paired again as a new device. The line stays pending and logged.
- **A request that never arrived, and the cashier has signed out.** The voucher was never used, so the
  customer can still spend it, but every ask gets a 403 until that cashier signs in on this till. The
  line stays pending until then.
- Both need a server-side release, by the line's own token, that asks for no cashier. RTV-141 holds its
  design. It is a contract change with its own gate, and must land before vouchers are switched on.
- **The till waits for its cashier.** A payment left open with only a voucher on it needs its cashier or
  a manager, like any payment with an applied voucher today.
- Wiring the voucher clients and switching the flag on.

## 6. Rejected

- **Keep failing the attempt and add a "failed with cash" list.** It needs a new recovery screen, new
  eligibility and shift rules, and a second way to hand cash back.
- **Reverse the voucher at once when a settle is refused.** The payment is still open; the next
  confirm would then need a new token, and a crash between the two loses the state.
- **Move an unanswered voucher to `reversal_pending` on the open attempt.** The payment could not settle
  until the server answers, so the cashier would gain nothing over cancel.
- **Leave lost answers to the server-side release alone.** The ticket asks for the same-key retry, and
  it closes the common case, a dropped answer, with no contract change.

## 7. Tests

Real SQLite, scripted server: the three faults; cancel before, during and after the redeem; lost
answer then confirm, cancel or restart; two confirms at once; confirm and resolver at once; request never
arrived with the cashier signed out; a second confirm after a refused or failed settle; two
vouchers with the second refused; cancel during the first of two vouchers; session lost during the redeem; `tender.reverse` offline and then a
confirm; cancel replay after the resolver ran; manager completion with and without a redeemed voucher; a
settled sale's voucher untouched by the resolver; migration 0083; the screen after fault 3.
Existing tests that expect `failed` plus compensation change with §3.2 and are listed in the PR.
