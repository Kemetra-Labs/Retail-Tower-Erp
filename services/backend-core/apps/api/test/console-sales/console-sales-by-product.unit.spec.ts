/** RTV-167: a payment type added at the till appears in the payment totals with no code change here. */
import { moneyTotals } from "../../src/console-sales/console-sales-by-product.projections";

const at = (kind: "sales" | "returns" | "tender" | "return_tender", method: string | null, amount: string) => ({
  kind,
  currencyCode: "EGP",
  method,
  amount,
});

describe("console sales by product: payment totals", () => {
  it("lists a mobile wallet and InstaPay each on its own, after the card (RTV-170)", () => {
    const { payments } = moneyTotals([
      at("sales", null, "100.0000"),
      at("tender", "voucher", "5.0000"),
      at("tender", "instapay", "25.0000"),
      at("tender", "mobile_wallet", "40.0000"),
      at("tender", "card_external", "20.0000"),
      at("tender", "cash", "10.0000"),
    ]);

    expect(payments.map((p) => [p.method, p.received])).toEqual([
      ["cash", "10.0000"],
      ["card_external", "20.0000"],
      ["mobile_wallet", "40.0000"],
      ["instapay", "25.0000"],
      ["voucher", "5.0000"],
    ]);
  });

  it("reads a tender method it does not know from the data, and keeps the parts adding up", () => {
    const { payments } = moneyTotals([
      at("sales", null, "100.0000"),
      at("returns", null, "10.0000"),
      at("tender", "cash", "60.0000"),
      at("tender", "gift_card", "40.0000"),
      at("return_tender", "gift_card", "10.0000"),
    ]);

    expect(payments.map((p) => [p.method, p.received, p.givenBack, p.net])).toEqual([
      ["cash", "60.0000", "0.0000", "60.0000"],
      ["gift_card", "40.0000", "10.0000", "30.0000"],
    ]);
  });
});
