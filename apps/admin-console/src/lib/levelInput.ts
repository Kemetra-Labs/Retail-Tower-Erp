// RT-1752 moved from `stock-levels/stockLevelLogic.ts`, shared with the voucher issue form (W7).

const ARABIC_INDIC_ZERO = 0x0660;
const EXTENDED_ARABIC_INDIC_ZERO = 0x06f0;

/**
 * What the person typed, as the wire string: the ends trimmed, Arabic-Indic
 * (٠-٩) and Extended Arabic-Indic (۰-۹) digits written as 0-9, and the Arabic
 * decimal separator «٫» as ".". Each character maps to exactly one character:
 * the value is spelled differently, never changed, parsed or rounded.
 */
export function normalizeLevel(raw: string): string {
  return raw
    .trim()
    .replace(/[٠-٩۰-۹]/g, (digit) => {
      const code = digit.charCodeAt(0);
      return String(
        code -
          (code >= EXTENDED_ARABIC_INDIC_ZERO ? EXTENDED_ARABIC_INDIC_ZERO : ARABIC_INDIC_ZERO),
      );
    })
    .replace(/٫/g, ".");
}
