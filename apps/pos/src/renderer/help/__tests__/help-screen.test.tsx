import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { Role } from '../../../shared/operator/role';
import { useOperatorSessionStore } from '../../stores/operator-session-store';
import { expectNoAxeViolations } from '../../test-utils/axe-config';
import { V5Frame } from '../../v5/frame/V5Frame';
import { HelpRoute } from '../HelpRoute';
import { useHelpStore } from '../help-store';
import type { HelpEntry } from '../help-bundle';
import { helpEntry } from './help-fixtures';

afterEach(() => {
  cleanup();
  useOperatorSessionStore.getState().reset();
  useHelpStore.setState({ entries: undefined });
});

function signIn(role: Role = 'cashier'): void {
  useOperatorSessionStore.getState().hydrateSignedIn({
    id: 'session-1',
    operator_id: 'op-1',
    display_name: 'منى',
    role,
    tenant_id: 'tenant-1',
    branch_id: 'branch-1',
    started_at: '2026-09-24T09:00:00Z',
  });
}

function renderApp(path: string, entries?: ReadonlyArray<HelpEntry>): void {
  if (entries !== undefined) useHelpStore.setState({ entries });
  signIn();
  render(
    <MemoryRouter initialEntries={[path]}>
      <V5Frame>
        <Routes>
          <Route path="/app" element={<p>home</p>} />
          <Route path="/app/help" element={<HelpRoute />} />
        </Routes>
      </V5Frame>
    </MemoryRouter>,
  );
}

const voucher = helpEntry({
  entryId: 'test.voucher',
  reviewBy: '2020-01-01',
  locales: {
    ar: { title: 'اختبار القسيمة', steps: ['خطوة القسيمة.'] },
    en: { title: 'Test voucher', steps: ['A voucher step.'] },
  },
});

describe('the help link', () => {
  it('is absent with the bundle shipped today, and the screen leaves', async () => {
    renderApp('/app/help');

    await screen.findByText('home');
    expect(screen.queryByRole('link', { name: 'مساعدة' })).not.toBeInTheDocument();
  });

  it('appears once there is a text for the operator and opens the screen', async () => {
    renderApp('/app', [helpEntry()]);

    await userEvent.click(screen.getByRole('link', { name: 'مساعدة' }));

    expect(screen.getByRole('heading', { level: 1, name: 'المساعدة' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'مساعدة' })).toHaveAttribute('aria-current', 'page');
  });

  it('stays absent when the texts are for another role', () => {
    renderApp('/app', [helpEntry({ audience: ['owner'] })]);

    expect(screen.queryByRole('link', { name: 'مساعدة' })).not.toBeInTheDocument();
  });
});

describe('the help screen', () => {
  it('lists the texts, searches them and opens the chosen one', async () => {
    renderApp('/app/help', [helpEntry(), voucher]);
    const list = screen.getByRole('list', { name: 'المواضيع' });
    expect(within(list).getAllByRole('button')).toHaveLength(2);
    expect(screen.getByRole('article', { name: 'اختبار الدفع النقدي' })).toBeInTheDocument();

    await userEvent.click(within(list).getByRole('button', { name: 'اختبار القسيمة' }));
    expect(screen.getByRole('article', { name: 'اختبار القسيمة' })).toBeInTheDocument();
    expect(screen.getByText(/تأخرت مراجعته/)).toBeInTheDocument();

    const search = screen.getByRole('searchbox', { name: 'ابحث في المساعدة' });
    await userEvent.type(search, 'cash');
    expect(within(list).getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('article', { name: 'اختبار الدفع النقدي' })).toBeInTheDocument();

    await userEvent.type(search, 'zzz');
    await waitFor(() => {
      expect(screen.getByText(/لا توجد نتائج/)).toBeInTheDocument();
    });
  });

  it('reads the same text in English, with the approval step marked', async () => {
    renderApp('/app/help', [helpEntry()]);

    await userEvent.click(screen.getByRole('button', { name: 'English' }));

    const article = screen.getByRole('article', { name: 'Test cash payment' });
    expect(article).toHaveAttribute('dir', 'ltr');
    expect(within(article).getByText('A test permission note.')).toBeInTheDocument();
    expect(within(article).getByText('Needs approval')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'العربية' }));
    expect(screen.getByRole('article')).toHaveAttribute('dir', 'rtl');
  });

  it('has no accessibility violations', async () => {
    renderApp('/app/help', [helpEntry(), voucher]);

    await expectNoAxeViolations(document.body);
  });
});
