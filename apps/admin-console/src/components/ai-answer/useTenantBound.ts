/**
 * RT-1852: an Ask answer is shown only under the tenant it was computed for.
 *
 * The server answers for the session's active tenant, which every tab shares; a request carries no
 * tenant and an answer names none. So another tab's tenant switch (or another user's sign-in) can
 * make this tab, still showing the tenant it read earlier, send a question that is answered for a
 * different tenant, or on behalf of a different user. The context is therefore re-read before the request is sent (nothing is spent
 * on the wrong tenant) and again after the answer arrives; when either read does not show the tenant
 * and user on screen, the caller's `stale` outcome stands in for the answer. A moved tenant also remounts the
 * page (the scope key in `ProtectedArea`), so that outcome is normally never seen; a failed read
 * shows it, with its retry.
 */
import { useActiveContextValue } from "@/context/ActiveContextProvider";

export type TenantBound = <T>(send: () => Promise<T>, stale: T) => Promise<T>;

export function useTenantBound(): TenantBound {
  const { context, confirmTenant } = useActiveContextValue();
  const onScreen = context?.active_tenant?.id ?? null;
  const signedIn = context?.user?.id ?? null;
  return async (send, stale) => {
    const confirmed = () =>
      onScreen === null || signedIn === null
        ? Promise.resolve(false)
        : confirmTenant(onScreen, signedIn);
    if (!(await confirmed())) return stale;
    const answer = await send();
    return (await confirmed()) ? answer : stale;
  };
}
