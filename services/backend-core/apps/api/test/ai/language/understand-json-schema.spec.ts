/**
 * RT-1821 (W8/RT-1640 L-5) — the JSON Schema a native-structured-output provider receives for
 * `lang-understand/1` agrees with the authoritative Zod schema: every gold output of the language
 * eval passes both, the closed vocabularies are the same, and an output either one refuses for its
 * shape (an unknown key, a value outside an enum, a missing key) the other refuses too. The two
 * bounds the JSON subset cannot state (`declines` ≤ 2, `evidenceRefs` exactly one) stay Zod-only.
 */
import { UnderstandOutputSchema } from "../../../src/ai/language/understand";
import { LANGUAGE_OUTPUT_JSON_SCHEMAS, UNDERSTAND_OUTPUT_JSON_SCHEMA, type JsonSchema } from "../../../src/ai/language/understand.json-schema";
import { LANG_ROWS } from "../eval/language/lang.cases";

/** The JSON Schema subset the schema uses: type, enum, anyOf, required, properties, additionalProperties, items. */
function valid(schema: JsonSchema, value: unknown): boolean {
  if (Array.isArray(schema["anyOf"])) return (schema["anyOf"] as JsonSchema[]).some((branch) => valid(branch, value));
  if (Array.isArray(schema["enum"]) && !(schema["enum"] as unknown[]).includes(value)) return false;
  switch (schema["type"]) {
    case "string":
      return typeof value === "string";
    case "array":
      return Array.isArray(value) && value.every((item) => valid(schema["items"] as JsonSchema, item));
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
      const record = value as Record<string, unknown>;
      const properties = schema["properties"] as Record<string, JsonSchema>;
      if ((schema["required"] as string[]).some((key) => !(key in record))) return false;
      if (schema["additionalProperties"] === false && Object.keys(record).some((key) => !(key in properties))) return false;
      return Object.entries(record).every(([key, item]) => valid(properties[key] as JsonSchema, item));
    }
    default:
      throw new Error(`the subset validator does not know ${JSON.stringify(schema["type"])}`);
  }
}

/** Every keyword the schema uses must be in the native structured-output subset (no min/max bounds). */
function keywords(schema: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(schema)) schema.forEach((item) => keywords(item, into));
  else if (typeof schema === "object" && schema !== null) {
    for (const [key, value] of Object.entries(schema)) {
      into.add(key);
      if (key === "properties") Object.values(value as object).forEach((item) => keywords(item, into));
      else if (key !== "enum" && key !== "required") keywords(value, into);
    }
  }
  return into;
}

const goldOutputs = LANG_ROWS.flatMap((row) => {
  const model = row.model;
  if (model?.kind !== "result" || model.result.kind !== "ok") return [];
  return [[row.id, model.result.rawOutput] as const];
});

describe("RT-1821 lang-understand/1 JSON Schema ↔ Zod parity", () => {
  it("is registered under the Understand schema id", () => {
    expect(LANGUAGE_OUTPUT_JSON_SCHEMAS["lang-understand/1"]).toBe(UNDERSTAND_OUTPUT_JSON_SCHEMA);
  });

  it("uses only the native structured-output subset", () => {
    expect([...keywords(UNDERSTAND_OUTPUT_JSON_SCHEMA)].sort()).toEqual(["additionalProperties", "anyOf", "enum", "items", "properties", "required", "type"]);
  });

  it("covers the gold outputs of the language eval", () => {
    expect(goldOutputs.length).toBeGreaterThanOrEqual(20);
    // Both directions are exercised: valid golds and the deliberately invalid ones.
    const zodValid = goldOutputs.filter(([, output]) => UnderstandOutputSchema.safeParse(output).success).length;
    expect(zodValid).toBeGreaterThanOrEqual(10);
    expect(zodValid).toBeLessThan(goldOutputs.length);
  });

  it.each(goldOutputs)("%s: the JSON Schema and Zod agree on the gold output", (_id, output) => {
    expect(valid(UNDERSTAND_OUTPUT_JSON_SCHEMA, output)).toBe(UnderstandOutputSchema.safeParse(output).success);
  });

  const good = {
    skillId: "manager_sales",
    outcome: { kind: "template", templateId: "T-01", declines: [], extracted: { period: "none", storeMention: "none", compare: "none" } },
    evidenceRefs: ["q.text"],
  };

  it.each([
    ["a valid template", good, true],
    ["a valid refusal", { ...good, outcome: { kind: "refuse", code: "forecast_not_supported" } }, true],
    ["clarify", { ...good, outcome: { kind: "clarify" } }, true],
    ["no_match", { ...good, outcome: { kind: "no_match" } }, true],
    ["another skill", { ...good, skillId: "manager_inventory" }, false],
    ["an unknown top-level key", { ...good, answer: "sales are 999" }, false],
    ["free text in the outcome", { ...good, outcome: { kind: "clarify", text: "which store?" } }, false],
    ["an unknown template", { ...good, outcome: { ...good.outcome, templateId: "T-99" } }, false],
    ["an unknown period", { ...good, outcome: { ...good.outcome, extracted: { period: "2026-11-01", storeMention: "none", compare: "none" } } }, false],
    ["a missing extraction", { ...good, outcome: { kind: "template", templateId: "T-01", declines: [] } }, false],
    ["an unknown refusal", { ...good, outcome: { kind: "refuse", code: "unsupported_question" } }, false],
    ["another evidence ref", { ...good, evidenceRefs: ["ctx.controls"] }, false],
  ] as const)("%s: both say %s", (_name, output, ok) => {
    expect(valid(UNDERSTAND_OUTPUT_JSON_SCHEMA, output)).toBe(ok);
    expect(UnderstandOutputSchema.safeParse(output).success).toBe(ok);
  });

  it("the bounds the subset cannot state are Zod's alone", () => {
    const threeDeclines = { ...good, outcome: { ...good.outcome, declines: ["causal_not_supported", "causal_not_supported", "partial_data_not_conclusive"] } };
    const twoRefs = { ...good, evidenceRefs: ["q.text", "q.text"] };
    for (const output of [threeDeclines, twoRefs]) {
      expect(valid(UNDERSTAND_OUTPUT_JSON_SCHEMA, output)).toBe(true);
      expect(UnderstandOutputSchema.safeParse(output).success).toBe(false);
    }
  });
});
