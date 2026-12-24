/** Invented texts for tests. They are not corpus content and are never bundled. */
import type { HelpEntry } from '../help-bundle';

export function helpEntry(over: Partial<HelpEntry> = {}): HelpEntry {
  return {
    entryId: 'test.cash',
    status: 'published',
    class: 'ordinary',
    surface: 'pos',
    audience: ['cashier'],
    reviewBy: '2999-01-01',
    locales: {
      ar: {
        title: 'اختبار الدفع النقدي',
        summary: 'راجع الإجمالي.',
        steps: ['خطوة تجريبية.'],
      },
      en: {
        title: 'Test cash payment',
        summary: 'Give the customer the change.',
        permissionNote: 'A test permission note.',
        steps: ['A test step.', { text: 'Ask for a test approval.', gate: 'approval' }],
      },
    },
    ...over,
  };
}
