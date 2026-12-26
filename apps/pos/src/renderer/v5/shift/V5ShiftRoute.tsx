import { useRef, useState, type JSX } from 'react';
import { Link } from 'react-router-dom';

import type { Role } from '../../../shared/operator/role';
import { isShiftAmountWithinBound } from '../../../shared/shift-cashup/amount-bound';
import type {
  ShiftCashupBridgeAPI,
  ShiftCashupRefusal,
  ShiftOpenShiftView,
  ShiftStatusView,
} from '../../../shared/shift-cashup/types';
import { CashMovementDialog, type MovementKind, type RecordedMovement } from './CashMovementDialog';
import { CloseShiftPanel, type ShiftClosed } from './CloseShiftPanel';
import { callShift, useShiftStatus, useSingleFlight } from './shift-bridge';
import {
  SHIFT_COPY,
  UNRESOLVED_RETURNS_UNAVAILABLE,
  shiftRefusalMessage,
  unresolvedReturnsWarning,
} from './shift-copy';
import { parseShiftAmount } from './shift-format';
import {
  amountOutOfRange,
  invalidEntry,
  refusalEntry,
  ShiftAmountField,
  ShiftCard,
  ShiftMoney,
  ShiftTime,
  type FieldError,
} from './ShiftParts';
import { ReprintShiftSlip, ShiftSlip } from './ShiftPaper';
import { ShiftScreen } from './ShiftScreen';
import { useOperatorSessionStore } from '../../stores/operator-session-store';
import { Notice } from '../foundation/Notice';
import { Icon } from '../../icons/Icon';

interface Props {
  /** Tests inject a bridge (null = none); production reads `window.api`. */
  readonly bridge?: ShiftCashupBridgeAPI | null;
}

/**
 * RT-1004: a cashier records on the device path; a manager or admin signed in
 * online opens and closes their own shift on the manager-envelope path.
 */
const SHIFT_ROLES: ReadonlyArray<Role> = ['cashier', 'manager', 'admin'];

/**
 * RT-17 slice 4 part 3 — `/app/shift`: the terminal's shift. With no open
 * shift, the opening float; with one, its summary (float and movement totals
 * only — never the expected cash), pay-in / pay-out (a cashier only) and the
 * blind-count close. Every refusal shows its closed-set user message. Main
 * re-checks the session and the role on every call.
 */
export function V5ShiftRoute({ bridge }: Props): JSX.Element | null {
  return (
    <ShiftScreen title={SHIFT_COPY.title} bridge={bridge} allow={SHIFT_ROLES}>
      {(api) => <CashierShift bridge={api} />}
    </ShiftScreen>
  );
}

type Outcome =
  | { kind: 'opened'; drawerFault: boolean }
  | ({ kind: 'recorded'; movement: MovementKind } & RecordedMovement)
  | { kind: 'closed'; closed: ShiftClosed };

function CashierShift({ bridge }: Readonly<{ bridge: ShiftCashupBridgeAPI }>): JSX.Element {
  const { state, reload } = useShiftStatus(bridge);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // RTV-155: every fact recorded here, so a later one never hides an earlier slip's retry.
  const [slips, setSlips] = useState<readonly SlipRequest[]>([]);
  // RT-1004: pay-in and pay-out stay cashier only.
  const canMove = useOperatorSessionStore(
    (s) => s.state.kind === 'signedIn' && s.state.session.role === 'cashier',
  );
  const done = (next: Outcome): void => {
    setOutcome(next);
    const slip = slipFor(next);
    if (slip !== null) setSlips((all) => [...all, slip]);
    reload();
  };
  // RTV-155: above every state branch, so a status change never prints a slip twice.
  return (
    <>
      {slips.map((request) => (
        <ShiftSlip key={slipKey(request)} bridge={bridge} request={request} />
      ))}
      {content()}
    </>
  );

  function content(): JSX.Element {
    if (state.kind === 'loading') {
      return (
        <output className="v5-shift-muted" aria-busy="true">
          {SHIFT_COPY.loading}
        </output>
      );
    }
    if (state.kind === 'refused') {
      return (
        <StatusUnavailable
          bridge={bridge}
          outcome={outcome}
          reason={state.reason}
          onRetry={reload}
        />
      );
    }
    const open = state.status.openShift;
    const held = state.status.pendingDrawerActivity;
    const notice = outcome !== null && <ShiftOutcome outcome={outcome} />;
    if (open === null) {
      // G-2 Closed: the outcome and the opening form share one narrow column,
      // centred in the work area (RT-1027).
      return (
        <div className="v5-shift-state v5-shift-state--open">
          {notice}
          {state.status.managerClosed && outcome === null && (
            <Notice tone="warning" testId="shift-manager-closed">
              {SHIFT_COPY.managerClosed}
            </Notice>
          )}
          <OpenShiftPanel
            bridge={bridge}
            held={held}
            onOpened={(drawerFault) => {
              done({ kind: 'opened', drawerFault });
            }}
          />
          <ReprintShiftSlip bridge={bridge} />
        </div>
      );
    }
    return (
      <>
        {notice}
        {held.heldPayments > 0 && (
          <Notice tone="warning" testId="shift-held-cash">
            {SHIFT_COPY.heldBeforeClose}
          </Notice>
        )}
        <OpenShift
          bridge={bridge}
          open={open}
          canMove={canMove}
          hasDrawer={state.status.hasDrawer === true}
          onRecorded={(movement, recorded) => {
            done({ kind: 'recorded', movement, ...recorded });
          }}
          onClosed={(closed) => {
            done({ kind: 'closed', closed });
          }}
        />
      </>
    );
  }
}

type SlipRequest = { kind: 'movement'; movementId: string } | { kind: 'close'; shiftId: string };

/** RTV-155: the slip of the fact just recorded; an opening has none. */
function slipFor(outcome: Outcome): SlipRequest | null {
  if (outcome.kind === 'opened') return null;
  return outcome.kind === 'recorded'
    ? { kind: 'movement', movementId: outcome.movementId }
    : { kind: 'close', shiftId: outcome.closed.shiftId };
}

const slipKey = (request: SlipRequest): string =>
  request.kind === 'movement' ? request.movementId : request.shiftId;

/**
 * The status read was refused or failed. A committed outcome stays on screen
 * (an approved close's variance is only in its answer); the failed refresh is
 * then a generic line beside it, never the refusal or any error text.
 */
function StatusUnavailable(
  props: Readonly<{
    bridge: ShiftCashupBridgeAPI;
    outcome: Outcome | null;
    reason: ShiftCashupRefusal;
    onRetry: () => void;
  }>,
): JSX.Element {
  const { outcome } = props;
  const message = outcome === null ? shiftRefusalMessage(props.reason) : SHIFT_COPY.refreshFailed;
  return (
    <div className="v5-shift-state">
      {outcome !== null && <ShiftOutcome outcome={outcome} />}
      <Notice
        tone="warning"
        action={
          <button type="button" className="v5-shift-btn v5-btn" onClick={props.onRetry}>
            <Icon name="retry" />
            {SHIFT_COPY.retry}
          </button>
        }
      >
        {message}
      </Notice>
    </div>
  );
}

function DrawerFault(): JSX.Element {
  return (
    <Notice tone="warning" testId="shift-drawer-fault">
      {SHIFT_COPY.drawerFault}
    </Notice>
  );
}

function ShiftOutcome({ outcome }: Readonly<{ outcome: Outcome }>): JSX.Element {
  if (outcome.kind === 'opened') {
    return (
      <>
        <Notice
          tone="success"
          action={
            <Link className="v5-shift-btn v5-btn" to="/app/cart">
              {SHIFT_COPY.goToSale}
            </Link>
          }
        >
          {SHIFT_COPY.opened}
        </Notice>
        {outcome.drawerFault && <DrawerFault />}
      </>
    );
  }
  if (outcome.kind === 'recorded') {
    const text = outcome.movement === 'payIn' ? SHIFT_COPY.recordedIn : SHIFT_COPY.recordedOut;
    return (
      <>
        <Notice tone="success">{text}</Notice>
        {outcome.drawerFault && <DrawerFault />}
      </>
    );
  }
  const { varianceMinor, currencyCode, unresolvedReturns, unresolvedReturnsUnavailable } =
    outcome.closed;
  return (
    <>
      <Notice tone="success" testId="shift-closed-outcome">
        <p>{SHIFT_COPY.closed}</p>
        {varianceMinor !== undefined && (
          <p data-testid="shift-variance">
            {SHIFT_COPY.varianceLabel}:{' '}
            <ShiftMoney minor={varianceMinor} currencyCode={currencyCode} />
          </p>
        )}
      </Notice>
      {/* RT-1498 S7 (OD-196-7): warn, never block. */}
      {unresolvedReturns !== undefined && (
        <Notice tone="warning" testId="shift-unresolved-returns">
          {unresolvedReturnsWarning(unresolvedReturns)}
        </Notice>
      )}
      {unresolvedReturnsUnavailable === true && (
        <Notice tone="warning" testId="shift-unresolved-returns">
          {UNRESOLVED_RETURNS_UNAVAILABLE}
        </Notice>
      )}
    </>
  );
}

function OpenShiftPanel(
  props: Readonly<{
    bridge: ShiftCashupBridgeAPI;
    /** RTV-100: the cash of an unfinished payment, which the float must leave out. */
    held: Pick<ShiftStatusView['pendingDrawerActivity'], 'heldPayments' | 'heldCashMinor'>;
    onOpened: (drawerFault: boolean) => void;
  }>,
): JSX.Element {
  const [value, setValue] = useState('');
  const [heldCashExcluded, setHeldCashExcluded] = useState(false);
  const [error, setError] = useState<FieldError | null>(null);
  const { busy, run } = useSingleFlight();
  const fieldRef = useRef<HTMLInputElement>(null);
  const isHeld = props.held.heldPayments > 0;

  /** The amount itself is wrong: say so under the field and give it focus back. */
  const rejectAmount = (next: FieldError): void => {
    setError(next);
    fieldRef.current?.focus();
  };

  const submit = (): void => {
    const openingFloatMinor = parseShiftAmount(value);
    if (openingFloatMinor === null) {
      setError(invalidEntry(SHIFT_COPY.invalidAmount));
      return;
    }
    // RT-278 S1: the flat cap main enforces. No shift is open, so no shift
    // currency is known yet; the product captures EGP only (as CashEntry).
    if (!isShiftAmountWithinBound('opening_float', openingFloatMinor, 'EGP')) {
      rejectAmount(amountOutOfRange());
      return;
    }
    setError(null);
    run(async () => {
      const answer = await callShift(() =>
        props.bridge.open({
          openingFloatMinor,
          ...(isHeld ? { heldCashExcluded } : {}),
        }),
      );
      if (answer.kind === 'opened') props.onOpened(answer.drawerFault === true);
      else if (answer.reason === 'amount_out_of_range') rejectAmount(refusalEntry(answer.reason));
      else setError(refusalEntry(answer.reason));
    });
  };

  return (
    <ShiftCard heading={SHIFT_COPY.openHeading}>
      {isHeld && (
        <>
          <Notice tone="warning" testId="shift-held-cash">
            {SHIFT_COPY.heldBeforeOpen}{' '}
            <ShiftMoney minor={props.held.heldCashMinor} currencyCode="EGP" />.{' '}
            {SHIFT_COPY.heldOpenHint}
          </Notice>
          <label className="v5-shift-confirm">
            <input
              type="checkbox"
              checked={heldCashExcluded}
              onChange={(event) => {
                setHeldCashExcluded(event.target.checked);
              }}
            />
            <span>{SHIFT_COPY.heldExcluded}</span>
          </label>
        </>
      )}
      <ShiftAmountField
        label={SHIFT_COPY.floatLabel}
        value={value}
        onChange={setValue}
        error={error}
        inputRef={fieldRef}
        // RT-1027: no shift is open, so no shift currency yet; EGP as above.
        unit="EGP"
      />
      <div className="v5-shift-commit">
        <button
          type="button"
          className="v5-shift-btn v5-shift-btn--primary v5-btn v5-btn--primary v5-btn--commit"
          // RTV-100: held cash needs the cashier's confirmation before the float is taken.
          disabled={busy || (isHeld && !heldCashExcluded)}
          onClick={submit}
        >
          {SHIFT_COPY.openCommit}
        </button>
      </div>
    </ShiftCard>
  );
}

function OpenShift(
  props: Readonly<{
    bridge: ShiftCashupBridgeAPI;
    open: ShiftOpenShiftView;
    canMove: boolean;
    hasDrawer: boolean;
    onRecorded: (movement: MovementKind, recorded: RecordedMovement) => void;
    onClosed: (closed: ShiftClosed) => void;
  }>,
): JSX.Element {
  const { open } = props;
  const [movement, setMovement] = useState<MovementKind | null>(null);
  const money = (minor: number): JSX.Element => (
    <ShiftMoney minor={minor} currencyCode={open.currencyCode} />
  );

  return (
    <div className="v5-shift-grid">
      <ShiftCard
        testId="shift-summary"
        heading={
          <>
            {SHIFT_COPY.openSince} <ShiftTime iso={open.openedAt} />
          </>
        }
      >
        <dl className="v5-shift-ledger">
          <div>
            <dt>{SHIFT_COPY.floatRow}</dt>
            <dd>{money(open.openingFloatMinor)}</dd>
          </div>
          <div>
            <dt>{SHIFT_COPY.payInsRow}</dt>
            <dd>{money(open.payInTotalMinor)}</dd>
          </div>
          <div>
            <dt>{SHIFT_COPY.payOutsRow}</dt>
            <dd>{money(open.payOutTotalMinor)}</dd>
          </div>
        </dl>
        {props.canMove && (
          <MovementActions
            onPick={(kind) => {
              setMovement(kind);
            }}
          />
        )}
      </ShiftCard>
      <CloseShiftPanel
        bridge={props.bridge}
        currencyCode={open.currencyCode}
        onClosed={props.onClosed}
        hasDrawer={props.hasDrawer}
      />
      {movement !== null && (
        <CashMovementDialog
          bridge={props.bridge}
          kind={movement}
          currencyCode={open.currencyCode}
          onDismiss={() => {
            setMovement(null);
          }}
          onRecorded={(recorded) => {
            setMovement(null);
            props.onRecorded(movement, recorded);
          }}
        />
      )}
    </div>
  );
}

function MovementActions({
  onPick,
}: Readonly<{ onPick: (kind: MovementKind) => void }>): JSX.Element {
  return (
    <div className="v5-shift-commit" data-testid="shift-actions">
      <button
        type="button"
        className="v5-shift-btn v5-btn"
        onClick={() => {
          onPick('payIn');
        }}
      >
        {SHIFT_COPY.payIn}
      </button>
      <button
        type="button"
        className="v5-shift-btn v5-btn"
        onClick={() => {
          onPick('payOut');
        }}
      >
        {SHIFT_COPY.payOut}
      </button>
    </div>
  );
}
