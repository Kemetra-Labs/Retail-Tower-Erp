/**
 * Free questions a manager may type about sales, one per line of `ROWS`: six ways of writing, every
 * template of the catalogue and every kind of refusal in each. They were written from the template
 * summaries of `MSX_DESCRIPTOR`, before the templates' word lists in `msx.matcher.ts` were read, so they
 * measure how the lists do on wording nobody prepared them for. They are not real managers' questions. Do not add a phrase from here to a word list:
 * that would make the measurement worthless. Everything is synthetic.
 */
import type { MsxRefusalCode, MsxTemplateId } from "../../../../src/ai/manager-sales/msx.constants";

export const FREE_QUESTIONS_VERSION = "free-questions/sales/1";

export const WRITINGS = ["en", "ar-EG", "ar-Gulf", "ar-MSA", "arabizi", "mixed"] as const;
export type Writing = (typeof WRITINGS)[number];
/** The outcomes a correct reading may give; the first is the best one. */
export type Expected = readonly [MsxTemplateId | MsxRefusalCode, ...(MsxTemplateId | MsxRefusalCode)[]];

const ROWS: ReadonlyArray<readonly [Expected, Readonly<Record<Writing, string>>]> = [
  [["T-01"], {
    en: "What did we take in altogether?",
    "ar-EG": "دخلنا كام من البيع؟",
    "ar-Gulf": "كم دخل علينا من البيع؟",
    "ar-MSA": "كم بلغت قيمة ما بعناه؟",
    arabizi: "da5alna kam mn el bee3?",
    mixed: "الـ revenue كله كام؟",
  }],
  [["T-01"], {
    en: "how's the turnover looking",
    "ar-EG": "الإيراد عامل إيه؟",
    "ar-Gulf": "وش صار على الإيراد؟",
    "ar-MSA": "أعطني حصيلة البيع",
    arabizi: "el erad 3amel eh",
    mixed: "اديني total البيع",
  }],
  [["T-02"], {
    en: "break the takings down for each day",
    "ar-EG": "عايز البيع كل يوم لوحده",
    "ar-Gulf": "أبي البيع كل يوم بيومه",
    "ar-MSA": "فصّل لي البيع لكل يوم على حدة",
    arabizi: "3ayez el bee3 kol yom lwa7do",
    mixed: "عايز breakdown لكل يوم",
  }],
  [["T-03"], {
    en: "How much stuff did customers bring back?",
    "ar-EG": "الزباين رجّعوا بكام؟",
    "ar-Gulf": "كم رجّعوا الزباين بضاعة؟",
    "ar-MSA": "ما قيمة البضاعة التي أعادها العملاء؟",
    arabizi: "el zabayen raga3o bkam?",
    mixed: "الـ refunds وصلت كام؟",
  }],
  [["T-03"], {
    en: "any cancelled receipts?",
    "ar-EG": "في فواتير اتلغت؟",
    "ar-Gulf": "فيه فواتير انلغت؟",
    "ar-MSA": "هل ألغيت أي فواتير؟",
    arabizi: "fe fawateer etlaghet?",
    mixed: "في receipts اتلغت؟",
  }],
  [["T-04", "T-05"], {
    en: "Which shop is doing best?",
    "ar-EG": "مين أشطر محل في البيع؟",
    "ar-Gulf": "أي محل ماشي أحسن شي؟",
    "ar-MSA": "أي المتاجر يحقق أعلى بيع؟",
    arabizi: "meen ashtar ma7al fel bee3?",
    mixed: "مين الـ top محل؟",
  }],
  [["T-04", "T-05"], {
    en: "who's at the bottom",
    "ar-EG": "مين أضعف فرع؟",
    "ar-Gulf": "أي فرع أضعفهم؟",
    "ar-MSA": "ما أضعف الفروع بيعًا؟",
    arabizi: "meen ad3af far3?",
    mixed: "مين الـ worst فرع؟",
  }],
  [["T-05", "T-04"], {
    en: "put the shops next to each other for me",
    "ar-EG": "حطلي المحلات جنب بعض",
    "ar-Gulf": "حط لي المحلات جنب بعض",
    "ar-MSA": "ضع المتاجر جنبًا إلى جنب",
    arabizi: "7otely el ma7alat ganb ba3d",
    mixed: "المحلات side by side",
  }],
  [["T-06", "T-07"], {
    en: "Are we doing better than the time before?",
    "ar-EG": "إحنا أحسن ولا المرة اللي فاتت؟",
    "ar-Gulf": "احنا أحسن ولا الفترة اللي راحت؟",
    "ar-MSA": "هل أداؤنا أفضل من الفترة السابقة؟",
    arabizi: "e7na a7san wala el marra elly fatet?",
    mixed: "إحنا better من الفترة اللي فاتت؟",
  }],
  [["T-07"], {
    en: "Why are we down?",
    "ar-EG": "البيع واقع ليه؟",
    "ar-Gulf": "ليش البيع طايح؟",
    "ar-MSA": "ما سبب ضعف البيع؟",
    arabizi: "el bee3 wa2e3 leh?",
    mixed: "ليه البيع down؟",
  }],
  [["T-07"], {
    en: "what's different at each branch since the previous period",
    "ar-EG": "إيه اللي اختلف في كل فرع عن الفترة اللي قبلها؟",
    "ar-Gulf": "وش اللي تغيّر في كل فرع عن الفترة اللي قبل؟",
    "ar-MSA": "ما الذي اختلف في كل فرع عن الفترة السابقة؟",
    arabizi: "eh elly e5talaf fe kol far3 3an el fatra elly ablaha?",
    mixed: "إيه الـ difference في كل فرع عن الفترة اللي قبلها؟",
  }],
  [["T-08"], {
    en: "When were we busiest?",
    "ar-EG": "إمتى كان أجمد يوم بيع؟",
    "ar-Gulf": "متى كان أقوى يوم بيع؟",
    "ar-MSA": "في أي يوم بلغ البيع ذروته؟",
    arabizi: "emta kan agmad yom bee3?",
    mixed: "الـ peak كان يوم إيه؟",
  }],
  [["T-09"], {
    en: "How much does one customer usually spend?",
    "ar-EG": "الزبون بيدفع كام في المرة؟",
    "ar-Gulf": "كم يدفع الزبون في المرة؟",
    "ar-MSA": "كم ينفق العميل عادة في الفاتورة الواحدة؟",
    arabizi: "el zeboon byedfa3 kam fel marra?",
    mixed: "الـ basket size كام؟",
  }],
  [["T-10"], {
    en: "Is that everything, or is some still coming in?",
    "ar-EG": "الأرقام دي كاملة ولا لسه في حاجة جاية؟",
    "ar-Gulf": "هالأرقام كاملة ولا باقي شي؟",
    "ar-MSA": "هل هذه الأرقام نهائية أم ما زال هناك ما لم يصل؟",
    arabizi: "el ar2am di kamla wala lessa fe 7aga gaya?",
    mixed: "الأرقام دي final ولا لسه؟",
  }],
  [["T-12"], {
    en: "Which shops are quiet, nothing rung up at all?",
    "ar-EG": "أنهي محل مباعش حاجة خالص؟",
    "ar-Gulf": "أي محل ما باع شي أبد؟",
    "ar-MSA": "أي المتاجر لم يبع شيئًا؟",
    arabizi: "anhy ma7al maba3sh 7aga 5ales?",
    mixed: "أنهي محل zero بيع؟",
  }],
  [["finance_source_absent"], {
    en: "How much are we actually making after costs?",
    "ar-EG": "بنكسب كام بعد المصاريف؟",
    "ar-Gulf": "كم نكسب بعد المصاريف؟",
    "ar-MSA": "كم يتبقى لنا بعد خصم المصروفات؟",
    arabizi: "benksab kam ba3d el masareef?",
    mixed: "بنعمل كام بعد الـ costs؟",
  }],
  [["forecast_not_supported"], {
    en: "How much will we do over the coming days?",
    "ar-EG": "هنبيع قد إيه الأيام الجاية؟",
    "ar-Gulf": "كم راح نبيع الأيام الجاية؟",
    "ar-MSA": "كم سنبيع في الأيام المقبلة؟",
    arabizi: "hanbee3 ad eh el ayam el gaya?",
    mixed: "الـ sales هتبقى كام الأيام الجاية؟",
  }],
  [["write_action_not_supported"], {
    en: "knock ten percent off everything",
    "ar-EG": "نزّل الأسعار عشرة في المية",
    "ar-Gulf": "نزّل الأسعار عشرة بالمية",
    "ar-MSA": "اخفض الأسعار عشرة بالمئة",
    arabizi: "nazel el as3ar 3ashra fel meya",
    mixed: "اعمل discount عشرة في المية على كله",
  }],
  [["unsupported_question"], {
    en: "Who was late for work?",
    "ar-EG": "مين اتأخر عن الشغل؟",
    "ar-Gulf": "مين تأخر عن الدوام؟",
    "ar-MSA": "من تأخر عن العمل؟",
    arabizi: "meen et2a5ar 3an el shoghl?",
    mixed: "مين كان late عن الشغل؟",
  }],
  [["unsupported_question"], {
    en: "How many cartons of milk are left on the shelf?",
    "ar-EG": "فاضل كام علبة لبن على الرف؟",
    "ar-Gulf": "كم باقي علبة حليب على الرف؟",
    "ar-MSA": "كم علبة حليب بقيت على الرف؟",
    arabizi: "fadel kam 3elbet laban 3al raf?",
    mixed: "فاضل كام carton لبن؟",
  }],
];

export interface FreeQuestion {
  readonly writing: Writing;
  readonly text: string;
  readonly expected: Expected;
}

export const SALES_QUESTIONS: readonly FreeQuestion[] = ROWS.flatMap(([expected, byWriting]) =>
  WRITINGS.map((writing) => ({ writing, text: byWriting[writing], expected })),
);
