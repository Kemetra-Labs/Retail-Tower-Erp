import { usePaymentStore } from '../../stores/payment-store.js';
import type { SurfaceContext } from './payment-surface-state.js';
import { readAfterStart } from './surface-settle.js';

/**
 * RTV-116 (design 32 §5) — the payment this session already holds open for the mounted sale: after an
 * app restart, or when a sale set aside was opened again. Renderer memory knows nothing of it then.
 */

/** Main holds a started attempt whose lines are not read yet. */
export function recordStartedAttempt(payment_attempt_id: string, dueMinor: number): void {
  usePaymentStore.getState().applyAttemptSnapshot({
    payment_attempt_id,
    state: 'started',
    envelope_subtotal_minor: dueMinor,
    started_at: new Date().toISOString(),
    tender_lines: [],
  });
}

/** The open attempt of the mounted sale, or null. A failed read finds nothing: a start then asks again. */
async function openAttemptId(ctx: SurfaceContext): Promise<string | null> {
  const { envelope } = ctx;
  const held = await ctx.bridge?.operator?.getResumeState?.().catch(() => null);
  if (held == null || envelope === null || held.cart_id !== envelope.cart_id) return null;
  const store = usePaymentStore.getState();
  // The sale moved on, or its payment became known, while main answered.
  if (store.envelope !== envelope || store.paymentSlice !== null) return null;
  return held.payment_attempt_id;
}

/** Adopt the sale's open payment, if there is one, and read it. True when one was found. */
export async function resumeOpenAttempt(ctx: SurfaceContext): Promise<boolean> {
  const attemptId = await openAttemptId(ctx);
  if (attemptId === null) return false;
  // Known before the read, so a failed read offers the retry and never a new payment.
  recordStartedAttempt(attemptId, ctx.dueMinor);
  ctx.setBridgeRefusalCopy(null);
  // Until it is read, a card may have been charged on it (M-P33), or a transfer made (RTV-170).
  const outsideOn = ctx.cardTenderFlag || ctx.walletTenderFlag || ctx.instapayTenderFlag;
  await readAfterStart(ctx, attemptId, outsideOn ? 'card' : 'start');
  return true;
}
