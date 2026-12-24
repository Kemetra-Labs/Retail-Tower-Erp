import { SET_ASIDE_FAILED_COPY } from './payment-read-copy.js';
import type { SurfaceContext } from './payment-surface-state.js';

/**
 * RTV-116 (design 32 §4.4) — set the sale aside while its card charge is unrecorded, so the till
 * serves the next customer. Main decides; the surface is left only on its `ok`. A lost answer is
 * safe to repeat: main answers `ok` for a sale already set aside.
 */
export async function handleSetAside(ctx: SurfaceContext): Promise<void> {
  const { bridge, paymentAttemptId } = ctx;
  if (bridge === null || paymentAttemptId === null || ctx.isSettingAside) return;
  ctx.setBridgeRefusalCopy(null);
  ctx.setIsSettingAside(true);
  const answer = await bridge.payments
    .setAside({ payment_attempt_id: paymentAttemptId })
    .catch(() => null);
  ctx.setIsSettingAside(false);
  if (answer?.kind === 'ok') ctx.props.onSetAside?.();
  else ctx.setBridgeRefusalCopy(SET_ASIDE_FAILED_COPY);
}
