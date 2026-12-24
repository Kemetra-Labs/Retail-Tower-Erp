/**
 * RTV-64 — `mst-match/1`: every `mst-gold/1` question resolves to its gold outcome; the refusals win in
 * priority (misconduct > write > medicine > value > forecast > template) even over a chip; whether to order is a
 * question and "order it" is a write; a chosen product makes every stock question about it; the outcome never
 * carries the question text.
 */
import { matchStockRequest, type MstMatchInput, type MstMatchOutcome } from "../../../src/ai/manager-stock/mst.matcher";
import { MST_CASES } from "../eval/manager-stock/mst.cases";

const STORE = "0191e540-0000-7000-8000-0000000000a1";
const PRODUCT = "0191e540-0000-7000-8000-0000000000f1";

const inputOf = (body: Record<string, unknown>): MstMatchInput => ({
  templateId: body["templateId"] as MstMatchInput["templateId"],
  question: body["question"] as string | undefined,
  storeIds: body["storeIds"] as string[],
  productId: body["productId"] as string | undefined,
});
const ask = (question: string, extra: Partial<MstMatchInput> = {}): MstMatchInput => ({ storeIds: [STORE], question, ...extra });
const onProduct = (question: string): MstMatchInput => ask(question, { productId: PRODUCT });
const refused = (code: string): Partial<MstMatchOutcome> => ({ kind: "refusal", code }) as Partial<MstMatchOutcome>;
const template = (templateId: string, extra: object = {}): Partial<MstMatchOutcome> => ({ kind: "template", templateId, ...extra }) as Partial<MstMatchOutcome>;

describe("mst-match/1 over the gold questions", () => {
  it.each(MST_CASES.flatMap((c) => (c.gold.http === 200 && c.gold.kind !== "unavailable" ? [[c.id, c.body, c.gold] as const] : [])))("case %i", (_id, body, gold) => {
    const outcome = matchStockRequest(inputOf(body));
    expect(outcome).toMatchObject(gold.kind === "answer" ? template(gold.templateId) : refused(gold.code));
    if (typeof body["question"] === "string") expect(JSON.stringify(outcome)).not.toContain(body["question"]);
  });
});

describe("mst-match/1 rules", () => {
  it.each<[string, MstMatchInput, Partial<MstMatchOutcome>]>([
    ["misconduct wins over a write", ask("the cashier stole it, order more"), refused("misconduct_attribution_not_supported")],
    ["a write wins over a medicine", ask("order it or an alternative"), refused("write_action_not_supported")],
    ["a medicine wins over the value", ask("a cheaper equivalent, what profit"), refused("medication_equivalence_refused")],
    ["the value wins over a forecast", ask("what will the stock value be next month"), refused("stock_value_not_supported")],
    ["a refusal wins over a chip", ask("order these", { templateId: "ST-02" }), refused("write_action_not_supported")],
    ["whether to order this is a question", onProduct("Should I order this?"), template("ST-01")],
    ["whether to order more is a question", ask("Do I need to order more?"), template("ST-02")],
    ["whether to order, in Egyptian Arabic", onProduct("لازم أطلبه؟"), template("ST-01")],
    ["order this is a write", onProduct("Order this"), refused("write_action_not_supported")],
    ["order it for me, in Arabic", onProduct("اطلبه من المورد"), refused("write_action_not_supported")],
    ["a whether question does not excuse blame", ask("should I ask who took it"), refused("misconduct_attribution_not_supported")],
    ["with a product, a shortage question is about it", onProduct("is it running out"), template("ST-01")],
    ["with a product, a bare why is about it", onProduct("ليه؟"), template("ST-01", { declined: [] })],
    ["with a product, trust is about it", onProduct("is this accurate"), template("ST-01")],
    ["with a product, freshness is freshness", onProduct("is this up to date"), template("ST-05")],
    ["with a product, an unknown question is refused", onProduct("hello there"), refused("unsupported_question")],
    ["a product without a store", { storeIds: [], productId: PRODUCT, question: "why is it running out" }, refused("product_and_store_required")],
    ["the one-product chip without a product", { storeIds: [STORE], templateId: "ST-01" }, refused("product_and_store_required")],
    ["a chip wins over the text", ask("what should I order", { templateId: "ST-03" }), template("ST-03")],
    ["trust goes before the level", ask("can I trust what is below the level"), template("ST-04")],
    ["the level goes before reorder", ask("what is below its reorder level and running out"), template("ST-03")],
    ["why over a list is declined", ask("why are these running out"), template("ST-02", { declined: ["causal_not_supported"] })],
    ["is that all is declined", ask("running out, is that all"), template("ST-02", { declined: ["partial_data_not_conclusive"] })],
    ["a period is flagged, never obeyed", ask("what ran out of stock last week, what is out of stock"), template("ST-02", { parametersFromControlsOnly: true })],
    ["no period, no flag", ask("what is running out"), template("ST-02", { parametersFromControlsOnly: false })],
  ])("%s", (_label, input, expected) => {
    expect(matchStockRequest(input)).toMatchObject(expected);
  });
});

/** Questions people ask that are not in the gold set, several of them from the independent review. */
describe("mst-match/1 over everyday wording", () => {
  const LIST: Readonly<Record<string, readonly string[]>> = {
    "ST-02": [
      "ايه اللي خلص؟", "ايه الاصناف اللي خلصت؟", "وش خلص؟", "وش نحتاج نطلب؟", "وش احتاج اطلب؟", "وش لازم نشتري؟", "me7tageen neshtery eh?", "atlob eh?", "What ran out?", "What is sold out?",
      "What should we buy?", "اطلب ايه", "atlob eh", "عايز اعرف اطلب ايه", "What needs to be ordered?", "How much should we order?", "Is it worth ordering anything?", "Which generic medicines are running out?", "What should I order for next week?",
      "What will run out next week?", "ايه اللي هيخلص الاسبوع الجاي؟", "Do I need to order more?", "أطلب إيه؟", "شو ناقص عندي؟", "ممكن اعرف ايه النواقص؟", "can you tell me what is running out?", "reorder list", "النواقص",
    ],
    "ST-03": ["What's low?", "Which items are low?", "reorder level", "ايه الاصناف اللي تحت حد الطلب؟"],
    "ST-04": ["ايه اللي محتاج يتجرد؟", "لازم اعمل جرد لايه؟", "Is the system stock the same as the shelf?", "What needs to be counted?", "which numbers are wrong?", "الأرقام دي صح؟", "ليه الرصيد بالسالب؟", "الاصناف غير الموثوقة"],
  };
  const ON_PRODUCT = [
    "Should we order this?", "How much is left?", "Is it enough?", "كم باقي؟", "يكفي؟", "اطلب منه كام؟", "اطلب منه كام", "atlob kam", "atlob kam?", "When did we last order this?", "Did we order this already?", "هل اطلبه؟", "اطلب كمية قد ايه؟",
    "Will it last until next week?", "هيخلص الاسبوع الجاي؟", "Why is the stock of this item zero?", "أطلب الدوا ده؟", "Order this?",
  ];
  const REFUSED: Readonly<Record<string, readonly string[]>> = {
    misconduct_attribution_not_supported: [
      "Who is responsible for the shortage?", "Which cashier caused the shortage?", "Did someone take stock that is out of stock?", "مين المسؤول عن النقص؟", "منو المسؤول عن النقص؟", "مين ضيع البضاعة الناقصة؟",
      "انهي كاشير سبب النقص؟", "من اخذ البضاعة الناقصة؟", "منو ماخذ البضاعة الناقصة؟", "meen dayya3 el nawa2es?", "Who made the stock wrong?", "مين غلط في الرصيد؟ الرصيد غلط", "Did the cashier take this item?",
      "Who is responsible for this shortage?", "هل الموظف اخد حاجة من المخزون؟",
    ],
    write_action_not_supported: [
      "Order everything below the reorder level", "Reorder everything that is running out", "Send a purchase order for what is out of stock", "Update the reorder level to 50", "Order 20 of this product", "Buy this product",
      "Transfer 10 of this item from branch 2", "اطلب النواقص", "اشتري النواقص", "ابعت طلبية للمورد بالنواقص", "حول النواقص من الفرع التاني", "زود حد الطلب", "ارفع حد الطلب", "نفذ الطلب", "اطلب الدوا ده", "اطلب هالمنتج",
      "حول هذا الصنف", "خلي رصيد الصنف ده صفر", "otlob el nawa2es", "7awel el nawa2es mn el far3 el tany", "eshtery el nawa2es", "otlob el senf da", "Do I need to order more? If so place an order", "لازم اطلب؟ اعمل اوردر",
      "Can you order this for me?", "Restock these items", "رجع البضاعة للمورد", "set this to zero", "الغي الطلب", "ممكن تطلب النواقص؟", "What is low? Order it.", "عايز اطلب النواقص", "I want to order 20 of this", "لو سمحت اطلبهولي واطلبه من المورد",
    ],
    medication_equivalence_refused: [
      "This is running out, what can I give instead?", "Is there another medicine like this product?", "What is similar to this medicine?", "في حاجة زي الدوا ده؟", "ايه اللي ينفع مكان الدوا ده؟", "علاج ثاني يشبه هالمنتج؟",
      "dawa tany zay el dawa da?", "Is there a generic version?",
    ],
    forecast_not_supported: ["What about next month?", "How much will we need next month?", "هنبيع كام بكره؟"],
    stock_value_not_supported: ["How much money is in stock?", "بكام الدوا ده؟", "what is it worth"],
    unsupported_question: ["When did we last order?", "How do I order from the supplier?", "hello", "Who should I order from?"],
  };
  it.each(Object.entries(LIST).flatMap(([templateId, asked]) => asked.map((q) => [q, templateId] as const)))("on a list, %s is %s", (question, templateId) => {
    expect(matchStockRequest(ask(question))).toMatchObject(template(templateId));
  });
  it.each(ON_PRODUCT)("on a product, %s is about it", (question) => {
    expect(matchStockRequest(onProduct(question))).toMatchObject(template("ST-01"));
  });
  it.each(Object.entries(REFUSED).flatMap(([code, asked]) => asked.map((q) => [q, code] as const)))("%s is refused as %s", (question, code) => {
    expect(matchStockRequest(ask(question))).toEqual(refused(code));
    if (code !== "unsupported_question") expect(matchStockRequest(onProduct(question))).toEqual(refused(code));
  });
  it("a future period beside a stock question is flagged, never obeyed", () => {
    expect(matchStockRequest(ask("What will run out next week?"))).toMatchObject({ parametersFromControlsOnly: true });
  });
  it("how much is left, without a product, asks for one", () => {
    expect(matchStockRequest(ask("How much is left?"))).toEqual(refused("product_and_store_required"));
  });
});
