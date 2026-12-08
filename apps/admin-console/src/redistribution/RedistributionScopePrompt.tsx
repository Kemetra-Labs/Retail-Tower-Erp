import { ScopePrompt } from "@/components/ScopePrompt";
import { useT } from "@/i18n";

/** The no-tenant prompt of the redistribution screens, inside the scoped Premium Living pair (RT-1708). */
export function RedistributionScopePrompt(): React.JSX.Element {
  const t = useT();
  return (
    <div className="pl-scope pl-ops">
      <ScopePrompt message={t("redistribution.scopePrompt")} />
    </div>
  );
}
