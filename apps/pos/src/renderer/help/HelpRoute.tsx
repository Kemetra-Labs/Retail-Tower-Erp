import { useState, type JSX } from 'react';
import { Navigate } from 'react-router-dom';
import { Notice } from '../v5/foundation/Notice';
import { ScreenSection } from '../v5/foundation/ScreenSection';
import { isoDate, searchHelp, stepText, type HelpEntry, type HelpLocale } from './help-bundle';
import { useHelpEntries } from './help-store';
import './help.css';

/**
 * RTV-94 — `/app/help`: the approved help texts, searchable, offline. The screen is
 * Arabic; the text itself can be read in Arabic or English. It shows corpus text only,
 * and reads nothing from the bridge or the network.
 */
export function HelpRoute(): JSX.Element | null {
  const entries = useHelpEntries();
  if (entries === undefined) return null;
  if (entries.length === 0) return <Navigate to="/app" replace />;
  return <HelpScreen entries={entries} />;
}

const LOCALE_NAME: Readonly<Record<HelpLocale, string>> = { ar: 'العربية', en: 'English' };

function HelpScreen({ entries }: Readonly<{ entries: ReadonlyArray<HelpEntry> }>): JSX.Element {
  const [query, setQuery] = useState('');
  const [locale, setLocale] = useState<HelpLocale>('ar');
  const [chosen, setChosen] = useState<string>();
  const found = searchHelp(entries, query);
  const open = found.find((entry) => entry.entryId === chosen) ?? found[0];
  const direction = locale === 'ar' ? 'rtl' : 'ltr';

  return (
    <ScreenSection title="المساعدة">
      <div className="v5-help__tools">
        <input
          type="search"
          className="v5-help__search"
          aria-label="ابحث في المساعدة"
          placeholder="ابحث في المساعدة"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        <div role="group" aria-label="لغة النص" className="v5-help__locales">
          {(['ar', 'en'] as const).map((value) => (
            <button
              key={value}
              type="button"
              lang={value}
              className="v5-btn"
              aria-pressed={locale === value}
              onClick={() => {
                setLocale(value);
              }}
            >
              {LOCALE_NAME[value]}
            </button>
          ))}
        </div>
      </div>

      {open === undefined ? (
        <p role="status">لا توجد نتائج. جرّب كلمة أخرى.</p>
      ) : (
        <div className="v5-help__columns">
          <ul className="v5-help__list" aria-label="المواضيع">
            {found.map((entry) => (
              <li key={entry.entryId}>
                <button
                  type="button"
                  className="v5-help__topic"
                  aria-current={entry.entryId === open.entryId ? 'true' : undefined}
                  lang={locale}
                  dir={direction}
                  onClick={() => {
                    setChosen(entry.entryId);
                  }}
                >
                  {entry.locales[locale].title}
                </button>
              </li>
            ))}
          </ul>
          <HelpArticle entry={open} locale={locale} />
        </div>
      )}
    </ScreenSection>
  );
}

function HelpArticle({
  entry,
  locale,
}: Readonly<{ entry: HelpEntry; locale: HelpLocale }>): JSX.Element {
  const text = entry.locales[locale];
  const stale = isoDate(new Date()) > entry.reviewBy;
  return (
    <div className="v5-help__reading">
      {stale && (
        <Notice tone="warning">هذا النص تأخرت مراجعته. تأكد من المدير إذا اختلف عن الشاشة.</Notice>
      )}
      <article
        className="v5-help__article"
        aria-labelledby="v5-help-title"
        lang={locale}
        dir={locale === 'ar' ? 'rtl' : 'ltr'}
      >
        <h2 id="v5-help-title">{text.title}</h2>
        {text.summary !== undefined && <p>{text.summary}</p>}
        {text.permissionNote !== undefined && (
          <p className="v5-help__note">{text.permissionNote}</p>
        )}
        <ol>
          {text.steps.map((step) => (
            <li key={stepText(step)}>
              {stepText(step)}
              {typeof step !== 'string' && (
                <span className="v5-help__gate">
                  {locale === 'ar' ? 'يحتاج موافقة' : 'Needs approval'}
                </span>
              )}
            </li>
          ))}
        </ol>
      </article>
    </div>
  );
}
