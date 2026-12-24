import type { JSX } from 'react';

import type { PricingNotice, PricingStatus } from '../../../shared/catalogue/pricing-status';
import { formatHumanDateTime } from '../../ui/format/human-format';
import { Banner } from '../foundation/Banner';
import { Notice } from '../foundation/Notice';
import type { Tone } from '../foundation/ToneIcon';
import { PRICING_COPY, pricingNoticeText } from './pricing-copy';
import { usePricingStatusFeed, usePricingStatusStore } from './pricing-status-store';

const NOTICE_TONE: Readonly<Record<PricingNotice, Exclude<Tone, 'success'>>> = {
  blocked: 'danger',
  stale: 'warning',
  paused: 'warning',
  ageing: 'info',
};

function LastCheck({ at }: Readonly<{ at: string }>): JSX.Element {
  return (
    <>
      {' '}
      {PRICING_COPY.lastCheck}: <time dateTime={at}>{formatHumanDateTime(at) ?? at}</time>
    </>
  );
}

function sentence(status: PricingStatus, notice: PricingNotice): JSX.Element {
  return (
    <p>
      {pricingNoticeText(status, notice)}
      {status.last_check_at !== null && <LastCheck at={status.last_check_at} />}
    </p>
  );
}

/**
 * RTV-20 (spec 043 §7.3) — the frame's banner about old prices. It cannot be dismissed: it leaves when the
 * prices are current again.
 */
export function PricingBanner(): JSX.Element | null {
  usePricingStatusFeed();
  const status = usePricingStatusStore((s) => s.status);
  if (status?.notice == null) return null;
  return (
    <Banner tone={NOTICE_TONE[status.notice]} testId="v5-pricing-banner">
      {sentence(status, status.notice)}
    </Banner>
  );
}

/** The same on the receipt preview, whose dialog covers the frame. Only for prices that are old. */
export function StalePricesNotice(): JSX.Element | null {
  const status = usePricingStatusStore((s) => s.status);
  if (status?.notice !== 'stale' && status?.notice !== 'blocked') return null;
  return (
    <Notice tone="warning" announce={false} testId="v5-receipt-pricing-notice">
      {sentence(status, status.notice)}
    </Notice>
  );
}
