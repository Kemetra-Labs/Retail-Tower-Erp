import { describe, expect, it } from 'vitest';

import { ACCESS_ENDED_MESSAGE, SIGN_IN_REFUSAL_COPY } from '../messages';

/**
 * RT-1622 (owner decisions 2 and 3) — one approved message for both the
 * operator-selection notice and the sign-in refusal. It names only the
 * cashier's own access at this branch: no cause, no name, no retry.
 */
describe('access-ended copy', () => {
  it('is the owner-approved sentence, byte for byte', () => {
    expect(ACCESS_ENDED_MESSAGE).toBe('انتهت صلاحية دخولك على هذا الفرع. راجع المدير.');
  });

  it('is the sign-in refusal copy for access_ended, not the credential message', () => {
    expect(SIGN_IN_REFUSAL_COPY.access_ended).toBe(ACCESS_ENDED_MESSAGE);
    expect(SIGN_IN_REFUSAL_COPY.access_ended).not.toBe(SIGN_IN_REFUSAL_COPY.invalid_input);
    expect(ACCESS_ENDED_MESSAGE).not.toContain('حاول مرة أخرى');
  });
});
