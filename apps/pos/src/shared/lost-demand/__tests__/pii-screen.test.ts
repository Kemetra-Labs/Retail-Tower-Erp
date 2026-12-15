/**
 * RT-1836 — PARITY of the client description screen with Backend-Core's
 * (`services/backend-core/apps/api/test/catalog/lost-demand/pii-screen.unit.spec.ts`, RT-1695). Every case
 * of the server spec is repeated here with the same input and the same verdict, so a rule change on one side
 * that is not made on the other fails a test. Non-ASCII inputs are built from escapes, as in the server spec.
 * The last block covers the client-only 2-character minimum (`checkDescription`), the server's body rule.
 */
import { describe, expect, it } from 'vitest';

import {
  charCount,
  checkDescription,
  DESCRIPTION_MAX_CHARS,
  screenDescription,
} from '../pii-screen.js';

const arabicIndic = (digits: string): string =>
  Array.from(digits)
    .map((d) => String.fromCodePoint(0x0660 + Number(d)))
    .join('');
const extendedArabicIndic = (digits: string): string =>
  Array.from(digits)
    .map((d) => String.fromCodePoint(0x06f0 + Number(d)))
    .join('');

const MADAM = 'مدام';
const USTADH = 'أستاذ';
const AL_SAYYID = 'السيد';
const NAME = 'أحمد';
const PANADOL = 'بانادول 500';

describe('lost-demand description screen — parity with the server (RT-1695 spec cases)', () => {
  it.each([
    ['a plain product description', 'blue umbrella, large'],
    ['an Arabic description with a short number', PANADOL],
    ['six digits in a row', 'size 123456'],
    ['six Arabic-Indic digits', `code ${arabicIndic('123456')}`],
    ['a lone honorific word with nothing after it', 'Mr'],
    ['exactly 60 characters', 'a'.repeat(DESCRIPTION_MAX_CHARS)],
  ])('accepts %s', (_label, raw) => {
    expect(screenDescription(raw).ok).toBe(true);
  });

  it('returns the normalised value: NFC, trimmed, inner white space collapsed', () => {
    const decomposed = 'café   au  lait ';
    expect(screenDescription(`  ${decomposed}`)).toEqual({ ok: true, value: 'café au lait' });
  });

  it.each([
    ['seven Western digits', 'call 0123456'],
    ['a phone number split by spaces', '010 1234 5678'],
    ['a phone number split by dashes and dots', '010-12.34-567'],
    ['seven Arabic-Indic digits', arabicIndic('0123456')],
    ['seven Extended Arabic-Indic digits', extendedArabicIndic('0123456')],
    [
      'mixed digit systems across separators',
      `01 ${arabicIndic('234')}-${extendedArabicIndic('567')}`,
    ],
    ['a 14-digit national id', arabicIndic('29801011234567')],
  ])('refuses %s as digit_run', (_label, raw) => {
    expect(screenDescription(raw)).toEqual({ ok: false, rule: 'digit_run' });
  });

  it.each([
    ['an at sign', 'mail me a@b'],
    ['a full-width at sign', 'x＠y'],
    ['http', 'see HTTP link'],
    ['www.', 'go to WWW.example'],
    ['a plus followed by a digit', '+20 shop'],
    ['a plus, a space and an Arabic-Indic digit', `+ ${arabicIndic('2')} shop`],
  ])('refuses %s as contact_marker', (_label, raw) => {
    expect(screenDescription(raw)).toEqual({ ok: false, rule: 'contact_marker' });
  });

  it.each([
    ['Mr + name', 'Mr Smith'],
    ['Mrs. + name', 'mrs. jones'],
    ['Arabic madam + name', `${MADAM} ${NAME}`],
    ['Arabic ustadh + name inside a sentence', `item for ${USTADH} ${NAME}`],
    ['Arabic al-sayyid + name', `${AL_SAYYID} ${NAME}`],
  ])('refuses %s as honorific_name', (_label, raw) => {
    expect(screenDescription(raw)).toEqual({ ok: false, rule: 'honorific_name' });
  });

  it('refuses more than 60 characters, counted in code points after normalisation', () => {
    expect(screenDescription('a'.repeat(DESCRIPTION_MAX_CHARS + 1))).toEqual({
      ok: false,
      rule: 'too_long',
    });
    expect(screenDescription(String.fromCodePoint(0x1f600).repeat(DESCRIPTION_MAX_CHARS)).ok).toBe(
      true,
    );
    expect(screenDescription(`   ${'b'.repeat(DESCRIPTION_MAX_CHARS)}   `).ok).toBe(true);
  });

  it.each([
    ['a tab', 'milk\tpowder'],
    ['a line break', 'milk\npowder'],
    ['NUL', `milk${String.fromCodePoint(0)}`],
    ['a C1 control', `milk${String.fromCodePoint(0x85)}`],
    ['a right-to-left override', `milk${String.fromCodePoint(0x202e)}`],
    ['a first-strong isolate', `milk${String.fromCodePoint(0x2068)}`],
  ])('refuses %s as control_char (checked before normalisation)', (_label, raw) => {
    expect(screenDescription(raw)).toEqual({ ok: false, rule: 'control_char' });
  });

  it('a refusal carries the rule only, never the value', () => {
    expect(JSON.stringify(screenDescription('call 01012345678'))).not.toContain('0101');
  });

  it('charCount counts code points, as Postgres length() does', () => {
    expect(charCount('ab')).toBe(2);
    expect(charCount(String.fromCodePoint(0x1f600))).toBe(1);
  });
});

describe('checkDescription — the client adds the 2-character minimum (server 400 rule)', () => {
  it.each([[''], ['a'], ['   a   ']])('refuses %j as too_short', (raw) => {
    expect(checkDescription(raw)).toEqual({ ok: false, rule: 'too_short' });
  });

  it('accepts two characters and returns the normalised value', () => {
    expect(checkDescription('  ab ')).toEqual({ ok: true, value: 'ab' });
  });

  it('a PII refusal wins over the length rule', () => {
    expect(checkDescription('call 0123456')).toEqual({ ok: false, rule: 'digit_run' });
  });
});
