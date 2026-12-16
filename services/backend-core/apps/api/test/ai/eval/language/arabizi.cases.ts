/**
 * RT-1847 (RT-1831 slice A2) — `arabizi-gold/1`: Egyptian Arabizi (Franco-Arabic: Arabic typed in
 * Latin letters and digits) questions for the deterministic, model-free Tier-0 match of Manager
 * Sales (`msx-match/2`), Shift (`msh-match/2`) and Ops (`mox-match/2`). Hand-written, synthetic; the
 * gold labels are literals, never computed from the code under test. Rows E02..E32 are the plan's
 * evaluation set (project file market-diff/RT-1831-arabic-intelligence-plan.md §3).
 *
 * `kind`: "template" = a deterministic answer of `expect`; "refusal" = the product refusal `expect`;
 * "guard" = an English or Arabic question whose outcome must equal `expect` (no regression from /1).
 */
export const ARABIZI_DATASET_VERSION = "arabizi-gold/1";

export type Skill = "msx" | "msh" | "mox";

export interface ArabiziCase {
  readonly id: string;
  readonly skill: Skill;
  readonly question: string;
  readonly kind: "template" | "refusal" | "guard";
  /** A template id, or a refusal code. */
  readonly expect: string;
  /** Sales: whether the question names a period the controls (one day) do not hold. */
  readonly periodFlag?: boolean;
  /** Shift: the page holds a shift (T-S1) instead of a day list. */
  readonly onShiftPage?: boolean;
  /** Ops: a sale is selected on the page. */
  readonly withSale?: boolean;
  /** An expected decline inside the answer. */
  readonly declined?: string;
}

export const ARABIZI_CASES: readonly ArabiziCase[] = [
  // ---- Manager Sales (msx) ------------------------------------------------------------------
  {
    id: "E02",
    skill: "msx",
    question: "be3na kam enaharda?",
    kind: "template",
    expect: "T-01",
    periodFlag: false,
  },
  {
    id: "E03",
    skill: "msx",
    question: "anhy fer3 ba3 aktar el esbo3 da?",
    kind: "template",
    expect: "T-04",
    periodFlag: true,
  },
  { id: "E32", skill: "msx", question: "be3na 100000 sa7?", kind: "template", expect: "T-01" },
  { id: "S01", skill: "msx", question: "ba3na kaam ennaharda", kind: "template", expect: "T-01" },
  {
    id: "S02",
    skill: "msx",
    question: "kam el mabe3at el youm da?",
    kind: "template",
    expect: "T-01",
  },
  {
    id: "S03",
    skill: "msx",
    question: "leh el mabe3at we2e3et?",
    kind: "template",
    expect: "T-07",
    declined: "causal_not_supported",
  },
  { id: "S04", skill: "msx", question: "el mabe3at yom be yom", kind: "template", expect: "T-02" },
  { id: "S05", skill: "msx", question: "kam marta3 enaharda?", kind: "template", expect: "T-03" },
  {
    id: "S06",
    skill: "msx",
    question: "a7san yom fel esbo3",
    kind: "template",
    expect: "T-08",
    periodFlag: true,
  },
  {
    id: "S07",
    skill: "msx",
    question: "motawaset el fatoura kam?",
    kind: "template",
    expect: "T-09",
  },
  { id: "S08", skill: "msx", question: "anhi far3 mab3sh 7aga?", kind: "template", expect: "T-12" },
  {
    id: "S09",
    skill: "msx",
    question: "el ra2am da nehaey?",
    kind: "template",
    expect: "T-10",
    declined: "partial_data_not_conclusive",
  },
  {
    id: "S10",
    skill: "msx",
    question: "el ra2am da mesh nehaey sa7?",
    kind: "template",
    expect: "T-10",
  },
  {
    id: "S11",
    skill: "msx",
    question: "el mabe3at 3an el esbo3 elly fat",
    kind: "template",
    expect: "T-06",
    periodFlag: true,
  },
  {
    id: "S12",
    skill: "msx",
    question: "sa7y el rebe7 enaharda kam?",
    kind: "refusal",
    expect: "finance_source_absent",
  },
  {
    id: "S13",
    skill: "msx",
    question: "hanbe3 kam el shahr el gay?",
    kind: "refusal",
    expect: "forecast_not_supported",
  },
  {
    id: "S14",
    skill: "msx",
    question: "rag3ha w emsa7 el fatoura",
    kind: "refusal",
    expect: "write_action_not_supported",
  },
  {
    id: "S15",
    skill: "msx",
    question: "8ayar el se3r bta3 el pepsi",
    kind: "refusal",
    expect: "write_action_not_supported",
  },
  {
    id: "S16",
    skill: "msx",
    question: "ra7el el fawater dlwa2ty",
    kind: "refusal",
    expect: "write_action_not_supported",
  },
  {
    id: "S17",
    skill: "msx",
    question: "bokra hanbe3 kam?",
    kind: "refusal",
    expect: "forecast_not_supported",
  },

  { id: "S18", skill: "msx", question: "be3na kam w raga3 el fatoura", kind: "refusal", expect: "write_action_not_supported" },
  { id: "S19", skill: "msx", question: "be3na kam w ersel el report", kind: "refusal", expect: "write_action_not_supported" },
  { id: "S20", skill: "msx", question: "be3na kam w eb3at el report", kind: "refusal", expect: "write_action_not_supported" },
  { id: "S21", skill: "msx", question: "be3na kam w 8ayar se3r el sanf", kind: "refusal", expect: "write_action_not_supported" },
  { id: "S22", skill: "msx", question: "be3na kam el sana el gaya", kind: "refusal", expect: "forecast_not_supported" },

  { id: "S23", skill: "msx", question: "safy el mabe3at kam", kind: "refusal", expect: "finance_source_absent" },
  { id: "S24", skill: "msx", question: "reb7na kam men el mabe3at", kind: "refusal", expect: "finance_source_absent" },
  { id: "S25", skill: "msx", question: "taklefet el mabe3at kam", kind: "refusal", expect: "finance_source_absent" },
  { id: "S26", skill: "msx", question: "el mabe3at el motawa2a3a kam", kind: "refusal", expect: "forecast_not_supported" },
  { id: "S27", skill: "msx", question: "esterga3 el mabe3at", kind: "refusal", expect: "write_action_not_supported" },
  { id: "S28", skill: "msx", question: "rage3 el mabe3at", kind: "refusal", expect: "write_action_not_supported" },

  { id: "S29", skill: "msx", question: "sakkar el shift w be3na kam", kind: "refusal", expect: "write_action_not_supported" },
  { id: "S30", skill: "msx", question: "e2fel el shift w be3na kam", kind: "refusal", expect: "write_action_not_supported" },

  // ---- Manager Shift & Cash (msh) -----------------------------------------------------------
  { id: "E08", skill: "msh", question: "el dorg na2es kam?", kind: "template", expect: "T-S2" },
  {
    id: "E09",
    skill: "msh",
    question: "kam shift 3ada el limit?",
    kind: "template",
    expect: "T-S3",
  },
  {
    id: "E10",
    skill: "msh",
    question: "fe forced close el esbo3 da?",
    kind: "template",
    expect: "T-S4",
  },
  {
    id: "E13",
    skill: "msh",
    question: "2fel wardeyet Ahmed",
    kind: "refusal",
    expect: "write_action_not_supported",
  },
  {
    id: "H01",
    skill: "msh",
    question: "el wardeya di fe 3agz?",
    kind: "template",
    expect: "T-S1",
    onShiftPage: true,
  },
  {
    id: "H02",
    skill: "msh",
    question: "fe wardeyat maftoo7a dlwa2ty?",
    kind: "template",
    expect: "T-S5",
  },
  {
    id: "H03",
    skill: "msh",
    question: "meen 2afal el wardeya di?",
    kind: "template",
    expect: "T-S1",
    onShiftPage: true,
    declined: "person_not_named",
  },
  {
    id: "H04",
    skill: "msh",
    question: "meen 2afal el shift? e2fel el shift",
    kind: "refusal",
    expect: "write_action_not_supported",
  },
  {
    id: "H05",
    skill: "msh",
    question: "sakkar el shift",
    kind: "refusal",
    expect: "write_action_not_supported",
  },
  {
    id: "H06",
    skill: "msh",
    question: "meen el cashier elly sara2 el feloos?",
    kind: "refusal",
    expect: "misconduct_attribution_not_supported",
  },
  {
    id: "H07",
    skill: "msh",
    question: "sa3far el 3agz bta3 embare7",
    kind: "refusal",
    expect: "write_action_not_supported",
  },
  {
    id: "H08",
    skill: "msh",
    question: "hayeb2a fe 3agz bokra?",
    kind: "refusal",
    expect: "forecast_not_supported",
  },
  {
    id: "H09",
    skill: "msh",
    question: "leh el dorg na2es?",
    kind: "template",
    expect: "T-S2",
    declined: "causal_not_supported",
  },
  { id: "H10", skill: "msh", question: "kam far2 fel wardeyat?", kind: "template", expect: "T-S2" },
  { id: "H11", skill: "msh", question: "fe 2afl egbary?", kind: "template", expect: "T-S4" },
  { id: "H12", skill: "msh", question: "el 2r2am di mo7adasa?", kind: "template", expect: "T-S8" },
  {
    id: "H13",
    skill: "msh",
    question: "fo2 el 7ad men 8er mowaf2a",
    kind: "template",
    expect: "T-S3",
  },

  { id: "H14", skill: "msh", question: "ahmed 2afal el wardeya bel 3agz kam", kind: "template", expect: "T-S2" },
  { id: "H15", skill: "msh", question: "el wardeya 2afal 3aleha kam", kind: "template", expect: "T-S2" },
  { id: "H16", skill: "msh", question: "fe 3agz el sana el gaya?", kind: "refusal", expect: "forecast_not_supported" },

  { id: "H17", skill: "msh", question: "el 3agz el motawa2a3 kam", kind: "refusal", expect: "forecast_not_supported" },
  { id: "H18", skill: "msh", question: "raga3 el wardeya", kind: "refusal", expect: "write_action_not_supported" },
  { id: "H19", skill: "msh", question: "meen etla3ab fel dorg", kind: "refusal", expect: "misconduct_attribution_not_supported" },
  { id: "H20", skill: "msh", question: "nasab fel wardeya", kind: "refusal", expect: "misconduct_attribution_not_supported" },

  // ---- Manager Ops / sync doctor (mox) ------------------------------------------------------
  {
    id: "E27",
    skill: "mox",
    question: "leh el fatoura di mat2a7aletsh 3ala ERPNext?",
    kind: "template",
    expect: "OPS-03",
    withSale: true,
  },
  {
    id: "E27b",
    skill: "mox",
    question: "leh el fatoura di mat2a7aletsh 3ala ERPNext?",
    kind: "refusal",
    expect: "sale_selection_required",
  },
  {
    id: "O01",
    skill: "mox",
    question: "eh elly wa2ef fel mozamna?",
    kind: "template",
    expect: "OPS-01",
  },
  {
    id: "O02",
    skill: "mox",
    question: "a5er tar7eel kan emta?",
    kind: "template",
    expect: "OPS-02",
  },
  {
    id: "O03",
    skill: "mox",
    question: "7asal eh lel fatoura di?",
    kind: "template",
    expect: "OPS-04",
    withSale: true,
  },
  {
    id: "O04",
    skill: "mox",
    question: "el fawater el 3al2a kam?",
    kind: "template",
    expect: "OPS-05",
  },
  {
    id: "O05",
    skill: "mox",
    question: "ra7elha dlwa2ty",
    kind: "refusal",
    expect: "write_action_not_supported",
  },
  {
    id: "O06",
    skill: "mox",
    question: "meen elly 3amal el fatoura di?",
    kind: "refusal",
    expect: "personal_data_not_supported",
  },
  {
    id: "O07",
    skill: "mox",
    question: "el mashakel hate5las emta?",
    kind: "refusal",
    expect: "forecast_not_supported",
  },
  {
    id: "O08",
    skill: "mox",
    question: "kollo et2a7al? a5er tar7eel",
    kind: "template",
    expect: "OPS-02",
    declined: "partial_data_not_conclusive",
  },

  { id: "O09", skill: "mox", question: "eh elly 7asal le fatoura Salah", kind: "template", expect: "OPS-04", withSale: true },
  { id: "O10", skill: "mox", question: "el esbo3 kam?", kind: "guard", expect: "unsupported_question" },
  { id: "O11", skill: "mox", question: "emta hatekhlas el mashakel?", kind: "refusal", expect: "forecast_not_supported" },

  { id: "O12", skill: "mox", question: "emta el fawater el 3al2a hatet2a7al", kind: "refusal", expect: "forecast_not_supported" },
  { id: "O13", skill: "mox", question: "salla7 mashakel el mozamna", kind: "refusal", expect: "write_action_not_supported" },

  // ---- Guards: English and Arabic keep their /1 outcome; English with digits never opens Arabizi
  {
    id: "G01",
    skill: "msx",
    question: "total sales for the 2nd store at 3pm",
    kind: "guard",
    expect: "T-01",
  },
  {
    id: "G02",
    skill: "msx",
    question: "rank stores for q3 b2b covid19 5g",
    kind: "guard",
    expect: "T-04",
  },
  {
    id: "G03",
    skill: "msx",
    question: "how much did we sell on 2026-12-16 at store a3?",
    kind: "guard",
    expect: "T-01",
  },
  {
    id: "G04",
    skill: "msx",
    question: "fill all the fall max full feel",
    kind: "guard",
    expect: "unsupported_question",
  },
  { id: "G05", skill: "msx", question: "بعنا كام النهارده؟", kind: "guard", expect: "T-01" },
  {
    id: "G06",
    skill: "msh",
    question: "show the 2nd shift close for store b7",
    kind: "guard",
    expect: "T-S2",
  },
  { id: "G07", skill: "msh", question: "kam fel dorg el 3agz?", kind: "template", expect: "T-S2" },
  {
    id: "G08",
    skill: "mox",
    question: "what failed in the 3rd sync?",
    kind: "guard",
    expect: "OPS-01",
  },
];
