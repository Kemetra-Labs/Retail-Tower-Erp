import type { JSX } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useHelpEntries } from './help-store';
import './help.css';

const HELP_PATH = '/app/help';

/** The way into help. Absent until there is an approved text for this operator. */
export function HelpLink(): JSX.Element | null {
  const entries = useHelpEntries();
  const { pathname } = useLocation();
  if (entries === undefined || entries.length === 0) return null;
  return (
    <Link
      to={HELP_PATH}
      className="v5-help-link"
      aria-current={pathname === HELP_PATH ? 'page' : undefined}
    >
      مساعدة
    </Link>
  );
}
