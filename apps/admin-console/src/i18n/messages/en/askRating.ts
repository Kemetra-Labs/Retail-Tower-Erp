import type { askRating as ar } from "../ar/askRating";
import type { MessagesOf } from "../types";

/** English copy for rating an Ask answer (RTV-85). */
export const askRating: MessagesOf<typeof ar> = {
  "askRating.ask": "Was this answer right?",
  "askRating.yes": "Yes",
  "askRating.no": "No",
  "askRating.why": "What was wrong?",
  "askRating.reason.figure": "A number is wrong",
  "askRating.reason.other": "Not what I asked",
  "askRating.reason.unclear": "Hard to understand",
  "askRating.reason.none": "Something else",
  "askRating.thanks": "Thank you. Your rating is saved.",
  "askRating.failed": "Your rating was not saved. Try again.",
  "askRating.note":
    "Your rating is saved with your name in the audit log. Your question and the figures are not.",
};
