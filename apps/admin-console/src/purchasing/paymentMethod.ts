import type { MessageKey } from "@/i18n";
import type { PaymentMethod } from "@/lib/purchasing-queries";

export const METHOD_KEY: Record<PaymentMethod, MessageKey> = {
  bank_transfer: "purchasing.method.bank_transfer",
  cash: "purchasing.method.cash",
};
