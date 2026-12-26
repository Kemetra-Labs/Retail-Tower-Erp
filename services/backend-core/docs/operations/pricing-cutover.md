# Pricing cutover and rollback (RTV-21)

`pricing-cutover` moves one tenant's price authority (spec 044 §6.3, §8.2). **Running it on a real tenant
needs the owner's approval.** Start with the rehearsal tenant.

## Before

- `DATABASE_URL` is the **migration owner**, a member of `pricing_projection_writer`.
- Every API and worker process runs this release or later, and every till build reads the pricing stream.
- The tenant has been imported (`pricing-legacy-import`) and its Book is EGP, tax-inclusive.
- Run the import shortly before the cutover, so the cutover's delta is small.
- A long transaction delays catalogue updates for **every** tenant. Time the rehearsal with a data set the
  size of the tenant before using it on the tenant; `--max-seconds` (default 600) stops a run that exceeds it.

## Evidence file

```json
{ "level": "rehearsal", "items": { "census": { "ref": "<ticket comment or link>", "at": "2026-12-26T10:00:00Z" } } }
```

- `rehearsal` items: `census`, `exceptionCensusZero`, `importAndDelta`, `releaseWithC1`, `b6InForce`.
  Accepted only for the tenant in `PRICING_REHEARSAL_TENANT_ID`.
- `activation` items: `census`, `exceptionCensusZero`, `shadowWindow7Days`, `releaseWithC1`, `b6InForce`,
  `rt9Rehearsal`, `rollbackTestedOnRt9`, `prV2`.
- `census`, `exceptionCensusZero`, `importAndDelta` and `shadowWindow7Days` must be dated after the tenant's
  last cutover or rollback.

The command records the file in `pricing_cutover_runs`. It does not check what the links point to.

## Commands

```
node dist/cli/pricing-cutover.js status   --tenant <uuid>
node dist/cli/pricing-cutover.js cutover  --tenant <uuid> --actor <user> --evidence <file> --runtime-roles <api,worker> --dry-run
node dist/cli/pricing-cutover.js cutover  --tenant <uuid> --actor <user> --evidence <file> --runtime-roles <api,worker>
node dist/cli/pricing-cutover.js rollback --tenant <uuid> --actor <user> [--dry-run]
```

`--runtime-roles` are the database roles the API and the worker connect as. A process with no open
connection at that moment is not seen, so a role with none refuses the cutover; `--allow-idle-roles`
overrides that when you have checked the release another way. Its next start is covered by the release itself.

Above 500,000 sweep rows add `--two-phase`. If such a run dies after its first step, `status` shows
`cutover_in_progress`: run `resume` (the arguments of `cutover`, without `--two-phase`) or `abort`.

## Results

One JSON line. Exit 0 done or dry run, 1 failed, 2 usage, 3 refused (the reason is in `reason`; no price
and no authority changed, though a two-phase run that was reset makes every till reload its catalogue), 4 the answer to COMMIT was lost: run `status` before repeating anything.

After a rollback, `report.overridesWritten` lists the Store prices it wrote and `report.cancelledEventIds`
the future prices it cancelled. Legacy has no future prices: re-enter the ones still wanted by hand.

## Time limits are lost on rollback

Legacy prices have no end date. A price or Zone membership that is running and has an end stays for good
after a rollback. `rollback` refuses (`time_limits_would_be_lost`) and lists them; `--dry-run` lists them in
`report.becomesPermanent`. Change them first, or pass `--accept-open-ended` and end them by hand afterwards.

A rollback also refuses if a price starts or ends while it runs: run it again.

A rollback locks every product and override price of the tenant until it ends, so price edits wait. A dry
run takes the same locks: do not time it during trading hours.

## If an older release cannot start

The startup guard of an older release refuses while any tenant is not on `legacy`. Start this release or a
newer one; to go back, first use this release's image to run `abort` for every tenant in
`cutover_in_progress` and `rollback` for every tenant on `pricing`.
