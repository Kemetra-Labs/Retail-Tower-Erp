/**
 * RT-1821 (W8/RT-1640 L-5) — the provider-neutral JSON Schema of the Understand output
 * (`lang-understand/1`), for a provider that constrains its output natively (structured outputs).
 *
 * It is a SHAPE hint only. The Gateway's Zod check (`UnderstandOutputSchema`) stays authoritative:
 * it is applied to every output whatever a provider promised. The schema is built from the same
 * closed vocabularies as the Zod schema, so a new template, decline, period or refusal reaches both.
 * It uses only the JSON Schema subset native structured outputs accept (object, array, string, enum,
 * anyOf, required, `additionalProperties: false`); the bounds the subset lacks (`declines` at most
 * 2, `evidenceRefs` exactly `["q.text"]`) are left to the Zod check. A parity test holds the two
 * together (`test/ai/language/understand-json-schema.spec.ts`).
 */
import { MSX_DECLINES, MSX_TEMPLATE_IDS } from "../manager-sales/msx.constants";
import {
  Q_TEXT_REF,
  UNDERSTAND_COMPARES,
  UNDERSTAND_PERIODS,
  UNDERSTAND_REFUSALS,
  UNDERSTAND_SCHEMA_ID,
  UNDERSTAND_SKILL_ID,
  UNDERSTAND_STORE_MENTIONS,
} from "./understand";

/** A JSON Schema document as plain, frozen data. */
export type JsonSchema = { readonly [key: string]: unknown };

const strictObject = (properties: Record<string, JsonSchema>): JsonSchema => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});

const enumOf = (values: readonly string[]): JsonSchema => ({ type: "string", enum: [...values] });

export const UNDERSTAND_OUTPUT_JSON_SCHEMA: JsonSchema = strictObject({
  skillId: enumOf([UNDERSTAND_SKILL_ID]),
  outcome: {
    anyOf: [
      strictObject({
        kind: enumOf(["template"]),
        templateId: enumOf(MSX_TEMPLATE_IDS),
        declines: { type: "array", items: enumOf(MSX_DECLINES) },
        extracted: strictObject({
          period: enumOf(UNDERSTAND_PERIODS),
          storeMention: enumOf(UNDERSTAND_STORE_MENTIONS),
          compare: enumOf(UNDERSTAND_COMPARES),
        }),
      }),
      strictObject({ kind: enumOf(["refuse"]), code: enumOf(UNDERSTAND_REFUSALS) }),
      strictObject({ kind: enumOf(["clarify"]) }),
      strictObject({ kind: enumOf(["no_match"]) }),
    ],
  },
  evidenceRefs: { type: "array", items: enumOf([Q_TEXT_REF]) },
});

/** The output schemas a native-structured-output route can ask for, by `outputSchemaId`. */
export const LANGUAGE_OUTPUT_JSON_SCHEMAS: Readonly<Record<string, JsonSchema>> = {
  [UNDERSTAND_SCHEMA_ID]: UNDERSTAND_OUTPUT_JSON_SCHEMA,
};
