/**
 * RT-1847 — the Arabizi form of the shared lexicon (`lexicon.ts`): the gate, the folding order, the
 * `@` entries and the R7 cut on both forms.
 */
import {
  arabiziForm,
  compile,
  cutOut,
  hits,
  hitsCut,
  normalizeText,
} from '../../../src/ai/language/lexicon';

const form = (text: string): string | null => arabiziForm(normalizeText(text));

describe('RT-1847 Arabizi form', () => {
  it('folds spelling variants to one form', () => {
    expect(form('be3na kam enaharda?')).toBe('ba3na kam anaharda');
    expect(form('Bi3na KAAM ennaharda')).toBe('ba3na kam anaharda');
    expect(form('wardeya')).toBe('warda');
    expect(form('el wardeyat')).toBe('al wardat');
  });

  it('folds digraphs before digits: s7 stays s+h, kh/gh/sh/ch, q and j fold', () => {
    expect(form('s7 3')).toBeNull(); // "s7" is a code shape, not Arabizi: the gate stays closed
    expect(form('mes7a2 khalas')).toBe('masha2 5alas');
    expect(form('ghayar 3ala')).toBe('8ar 3ala'); // "aya" is one vowel run
    expect(form('shahr el 3id')).toBe('xahr al 3ad');
    expect(form('chahr el 3id')).toBe('xahr al 3ad');
    expect(form('qalb el 3id')).toBe('2alb al 3ad');
    expect(form('jamal el 3id')).toBe('gamal al 3ad');
  });

  it.each([
    'total sales for the 2nd store at 3pm',
    'rank stores for q3 b2b covid19 5g',
    'how much did we sell on 2026-12-16 at store a3?',
    'show the 2nd shift close for store b7',
    'top 5 stores T-01 mp3 h2o 7th',
    'fill all the fall max full feel',
    '',
  ])('the gate stays closed on English: %s', (text) => {
    expect(form(text)).toBeNull();
  });

  it.each(['be3na', 'esbo3', '2fel el shift', 'kam el mabe3at', 'sakkar el shift', 'enaharda'])(
    'the gate opens on Arabizi: %s',
    (text) => {
      expect(form(text)).not.toBeNull();
    },
  );

  it('an `@` entry hits only the Arabizi form; plain entries are untouched', () => {
    const lexicon = compile(['total sales', '~بعنا كام', '@be3na kam', '@~esbo3']);
    expect(hits(normalizeText('ba3na kaam?'), lexicon)).toBe(true);
    expect(hits(normalizeText('fel elesbo3 da'), lexicon)).toBe(true);
    expect(hits(normalizeText('total sales'), lexicon)).toBe(true);
    expect(hits(normalizeText('بعنا كام'), lexicon)).toBe(true);
    expect(hits(normalizeText('be na kam'), lexicon)).toBe(false);
  });

  it.each(['@fel', '@max', '@~shahr', '@~2fl', '@all'])(
    'rejects a weak entry at load: %s',
    (entry) => {
      expect(() => compile([entry])).toThrow(/too weak/);
    },
  );

  it('R7: the relative form is cut on both forms before the gate is lost', () => {
    const relative = compile(['who closed', '@meen 2afal']);
    const write = compile(['close the shift', '@e2fel', '@2fel']);
    const ask = cutOut(normalizeText('meen 2afal el shift?'), relative);
    expect(hitsCut(ask, write)).toBe(false);
    const order = cutOut(normalizeText('meen 2afal? e2fel el shift'), relative);
    expect(hitsCut(order, write)).toBe(true);
    expect(hitsCut(cutOut(normalizeText('who closed? close the shift'), relative), write)).toBe(
      true,
    );
    // "fel" (in the) never folds onto the imperative "2fel".
    expect(hits(normalizeText('kam fel dorg el 3agz'), write)).toBe(false);
  });
});
