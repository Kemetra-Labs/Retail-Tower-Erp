/**
 * RT-1852: tell the Console's other tabs that the session's context changed.
 *
 * Every tab shares one session cookie, and the server resolves the tenant, store and user from that
 * session on every request. A tab that switched tenant or store, signed in or signed out changes
 * what every other tab's next request is answered for, while those tabs still show the context
 * they read earlier. This channel carries one bare signal ("the context changed"; no tenant, store
 * or user id) so each listening tab re-reads the context: the scope key in `ProtectedArea` then
 * remounts the surface and RT-1077 purges a replaced user's cache.
 *
 * A listener only re-reads; it never posts, so no tab echoes a signal back. Without
 * `BroadcastChannel` (older browsers, jsdom) both ends are no-ops and the active-context query's
 * own focus re-read is what remains.
 */
const CHANNEL = "rt-console-context";
const SIGNAL = "context-changed";

// One channel per tab for both ends: a BroadcastChannel never delivers to the object that posted,
// so this tab never hears its own signal.
let shared: BroadcastChannel | null | undefined;
const listeners = new Set<() => void>();

function channel(): BroadcastChannel | null {
  if (shared === undefined) {
    shared = typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL) : null;
    if (shared) {
      shared.onmessage = (event: MessageEvent) => {
        if (event.data !== SIGNAL) return;
        for (const listener of listeners) listener();
      };
    }
  }
  return shared;
}

/** Tell the other tabs that this tab changed the session's context. */
export function announceContextChange(): void {
  channel()?.postMessage(SIGNAL);
}

/** Call `onChange` whenever another tab announces a change; returns the unsubscribe. */
export function onContextChange(onChange: () => void): () => void {
  channel();
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}
