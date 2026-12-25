import type { askAnywhere as ar } from "../ar/askAnywhere";
import type { MessagesOf } from "../types";

/** English copy for Ask from anywhere (RTV-78). */
export const askAnywhere: MessagesOf<typeof ar> = {
  "askAnywhere.areas": "What is your question about?",
  "askAnywhere.next": "Ask next",
  "askAnywhere.nextAsk": "Ask now: {question}",
  "askAnywhere.earlier": "Earlier answers",
  "askAnywhere.said": 'You wrote "{said}"',
  "askAnywhere.readFrom": 'You wrote "{said}", so "{question}" was asked again with it.',
  "askAnywhere.readFromLast":
    'You wrote "{said}", so your last answered question was asked again with it.',
  "askAnywhere.elsewhere": "Ask the same words in another area",
  "askAnywhere.askIn": "Ask in {area}",
  "askAnywhere.crashed": "The assistant is paused for now. The other screens work as usual.",
};
