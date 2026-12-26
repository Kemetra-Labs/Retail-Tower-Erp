# Unsent sales: the copy on the till, and how to read it — Support Runbook

Use this when a till's database is damaged (the till refuses to start and names a
database error), or was lost or replaced while it still held sales it had not sent.

## What exists

While a till has unsent sales it keeps up to two copies of its database in
`<userData>\backups\`, next to the pre-upgrade snapshots. On Windows `<userData>`
is the app's folder under `%APPDATA%` of the till's Windows user; the startup
error dialog shows the exact path.

- `pos-pulse-unsent-<number>-<time>.db`: written at start and at most once a
  minute, only when a sale or void is not in the previous copy. The higher number
  is the newer copy; `<time>` is the till's clock in UTC.
- `pos-pulse-unsent-...-damaged.db`: the live database already had damage when
  this was copied. It may still hold the newest sales; read it with the others.
- `pos-pulse-pre-migration-*.db`: from before an upgrade; older, but readable the
  same way.

A copy holding sales that the live database no longer has is kept until someone
removes it by hand. Otherwise copies are removed once every sale is sent.

Logs: `db:unsent-copy:written`, `db:unsent-copy:low_disk`,
`db:unsent-copy:failed:<code>`, `db:unsent-copy:unchecked`,
`db:unsent-copy:damaged` (treat it as a damaged database: act before more is lost).

**Limits.** The copies are on the same disk as the database: they do not help if
the disk dies or the machine is stolen. A sale made after the last copy (under a
minute, longer if copying was failing) is only on its printed receipt. So is a
payment that was taken but never became a finished sale: it is not in the list.

## Rules

1. **Never restore a copy** over the database, and never start a till on one. An
   old copy reuses sale numbers and can send a sale twice.
2. **Never delete or edit** `pos-pulse.db`, `pos-pulse.db-wal` or a copy while
   sales are still being recovered.
3. The files hold sales data and the till's sealed secrets. Keep them as
   carefully as the till, move them only over an approved channel, and delete the
   support PC's copy when the case is closed.

## Read them

1. Close POS-Pulse on the till.
2. Retire the damaged database: move `pos-pulse.db`, `pos-pulse.db-wal` and
   `pos-pulse.db-shm` together into a new dated folder. From now on this till can
   no longer send those sales itself, which is what makes entering them safe. Do
   this only once you have decided to recover by hand: if the database can still
   be opened by the till, leave it, because the till sends its own sales.
   If the till is paired again the same day, give it a new label, so new sale
   numbers cannot repeat the old ones.
3. Copy that folder and `backups\` to a support PC with Node 24.
4. From a checkout of the repository:

   ```
   node apps/pos/scripts/read-unsent-sales.mjs <folder>\pos-pulse.db <backups>\pos-pulse-unsent-*.db
   ```

   List every file you have; the newest copy alone is not enough if the damaged
   file holds later sales. `--json` gives the same list for a spreadsheet. The
   script writes nothing to the files. It does not expand `*` on Windows `cmd`, so
   name the files one by one there.

Exit code 0: every file was read in full. 1: something was unreadable, and the
warnings say what; the list may be short, so compare it with the printed
receipts. 2: nothing could be read. In that case try SQLite's own `.recover` on a
**copy** of the damaged file (`sqlite3 damaged-copy.db .recover | sqlite3
recovered.db`) and run the script on `recovered.db`. A recovered file can have
lost its send records without saying so: treat every sale from it as "may
already be sent", whatever the status and exit code say.

## Enter the missing sales without doubling them

The list shows what the till had **not recorded as sent** when the file was
written. A sale may have been sent after the copy was made, so for every sale:

1. Search the sale number in the Admin Console sales list, and look in its refused
   (quarantined) sales. A match counts only if the **time, total and items** also
   match: a re-paired till can give a new sale the same number on the same day.
2. Finding nothing by number is **not** proof. Some sales reach the server without
   their number. Also look through the store's sales of that day for the same
   time and total. Enter the sale only if neither search finds it.
3. `VOID CONFIRMED`: the sale was cancelled, do not enter it. `VOID REQUESTED,
   NOT CONFIRMED`: the server never accepted the cancel. Find out whether the
   money was given back (receipts, the shift count) before deciding.
4. A sale marked `refused by the server` was refused for a reason; read that
   reason before entering it.
5. Keep **one** list per till of the sale numbers you have dealt with, who did it
   and when, so a second person does not repeat the work.

There is no screen that records a past sale with its original number and time.
The store owner or accountant decides how each missing sale is booked (rung again
on a working till, which gives it a new number, today's date and today's price,
or booked in the accounts). If it is rung again on a till, the cash was already
taken on the old till: record that in the shift so the drawer count stays right.
