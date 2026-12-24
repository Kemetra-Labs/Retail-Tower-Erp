import { useEffect } from 'react';
import { create } from 'zustand';
import { useOperatorSessionStore } from '../stores/operator-session-store';
import entriesText from './bundle/entries.json?raw';
import manifestText from './bundle/manifest.json?raw';
import {
  helpFor,
  isoDate,
  PINNED_MANIFEST_SHA256,
  readHelpBundle,
  type HelpEntry,
} from './help-bundle';

/** `undefined` until the bundle is verified. */
export const useHelpStore = create<{ entries: ReadonlyArray<HelpEntry> | undefined }>(() => ({
  entries: undefined,
}));

/** The texts the signed-in operator may read, or `undefined` while the bundle is checked. */
export function useHelpEntries(): ReadonlyArray<HelpEntry> | undefined {
  const entries = useHelpStore((state) => state.entries);
  const role = useOperatorSessionStore((s) =>
    s.state.kind === 'signedIn' ? s.state.session.role : undefined,
  );

  useEffect(() => {
    if (useHelpStore.getState().entries !== undefined) return;
    void readHelpBundle(manifestText, entriesText, PINNED_MANIFEST_SHA256).then((loaded) => {
      // A later value (a test fixture, or another caller) wins.
      useHelpStore.setState((state) => (state.entries === undefined ? { entries: loaded } : state));
    });
  }, []);

  return entries === undefined ? undefined : helpFor(entries, role, isoDate(new Date()));
}
