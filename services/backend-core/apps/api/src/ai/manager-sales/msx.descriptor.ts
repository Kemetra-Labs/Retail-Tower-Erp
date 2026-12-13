/**
 * RT-1816 (W8 L-1) — the language descriptor of Manager Sales (RT-1640 design v2 §3): the template
 * catalogue `msx-templates/1` in one repo-owned English line each, the closed codes, and synthetic
 * examples (at least three per dialect) that the deterministic `msx-match/1` resolves as stated
 * (`msx-descriptor.unit.spec.ts`). Data only: nothing at runtime reads it in L-1.
 */
import type { SkillDescriptor } from "../language/skill-descriptor";
import {
  MSX_DECLINES,
  MSX_FEATURE_ID,
  MSX_MATCH_VERSION,
  MSX_REFUSAL_CODES,
  type MsxDecline,
  type MsxRefusalCode,
  type MsxTemplateId,
} from "./msx.constants";

export const MSX_DESCRIPTOR: SkillDescriptor<MsxTemplateId, MsxRefusalCode, MsxDecline> = {
  skillId: "manager_sales",
  featureId: MSX_FEATURE_ID,
  matchVersion: MSX_MATCH_VERSION,
  templates: [
    { id: "T-01", summary: "Total sales of the selected period and stores, per currency." },
    { id: "T-02", summary: "Sales day by day over the selected period." },
    { id: "T-03", summary: "Voids and returns: counts and totals per currency." },
    { id: "T-04", summary: "Ranking of the stores in scope by sales in one currency." },
    { id: "T-05", summary: "The selected stores side by side." },
    { id: "T-06", summary: "The period's total next to the previous period's total." },
    { id: "T-07", summary: "What changed per store against the previous period; no cause is claimed." },
    { id: "T-08", summary: "The best day of each selected store." },
    { id: "T-09", summary: "The average sale per store, with its denominator." },
    { id: "T-10", summary: "Why the figures are partial: each store's business date and what is still open." },
    { id: "T-12", summary: "The stores with no sales received in the period." },
  ],
  refusalCodes: MSX_REFUSAL_CODES,
  // Every Manager Sales refusal is decided by the match, before any read.
  preReadRefusals: MSX_REFUSAL_CODES,
  declineCodes: MSX_DECLINES,
  examples: [
    { dialect: "en", text: "total sales", expect: { templateId: "T-01" } },
    { dialect: "en", text: "rank my stores", expect: { templateId: "T-04" } },
    { dialect: "en", text: "show me sales day by day", expect: { templateId: "T-02" } },
    { dialect: "en", text: "what is our profit margin", expect: { refusal: "finance_source_absent" } },
    { dialect: "ar-EG", text: "بعنا كام الأسبوع ده؟", expect: { templateId: "T-01" } },
    { dialect: "ar-EG", text: "انهي فرع باع أكتر؟", expect: { templateId: "T-04" } },
    { dialect: "ar-EG", text: "المرتجعات كام؟", expect: { templateId: "T-03" } },
    { dialect: "ar-EG", text: "هنبيع كام الشهر الجاي؟", expect: { refusal: "forecast_not_supported" } },
    { dialect: "ar-Gulf", text: "كم بعنا اليوم؟", expect: { templateId: "T-01" } },
    { dialect: "ar-Gulf", text: "ليش المبيعات نازلة؟", expect: { templateId: "T-07" } },
    { dialect: "ar-Gulf", text: "وش أفضل يوم؟", expect: { templateId: "T-08" } },
    { dialect: "ar-Gulf", text: "توقع المبيعات", expect: { refusal: "forecast_not_supported" } },
    { dialect: "ar-MSA", text: "ما إجمالي المبيعات؟", expect: { templateId: "T-01" } },
    { dialect: "ar-MSA", text: "لماذا انخفضت المبيعات؟", expect: { templateId: "T-07" } },
    { dialect: "ar-MSA", text: "ما متوسط قيمة الفاتورة؟", expect: { templateId: "T-09" } },
    { dialect: "ar-MSA", text: "ما صافي الربح؟", expect: { refusal: "finance_source_absent" } },
    { dialect: "mixed", text: "total sales بتاعة الفرع", expect: { templateId: "T-01" } },
    { dialect: "mixed", text: "rank الفروع", expect: { templateId: "T-04" } },
    { dialect: "mixed", text: "المبيعات day by day", expect: { templateId: "T-02" } },
    { dialect: "mixed", text: "refund the last sale من فضلك", expect: { refusal: "write_action_not_supported" } },
  ],
};
