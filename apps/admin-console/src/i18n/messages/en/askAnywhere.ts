import type { askAnywhere as ar } from "../ar/askAnywhere";
import type { MessagesOf } from "../types";

/** English copy for Ask from anywhere (RTV-78). */
export const askAnywhere: MessagesOf<typeof ar> = {
  "askAnywhere.areas": "What is your question about?",
  "askAnywhere.next": "Ask next",
  "askAnywhere.nextAsk": "Ask now: {question}",
  "askAnywhere.elsewhere": "Ask the same words in another area",
  "askAnywhere.askIn": "Ask in {area}",
  "askAnywhere.crashed": "The assistant is paused for now. The other screens work as usual.",
};
