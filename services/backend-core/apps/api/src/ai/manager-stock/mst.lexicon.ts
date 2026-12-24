/**
 * RTV-64 — the closed lexicon of `mst-match/1` (en, ar-EG, ar-Gulf, Egyptian Arabizi). An entry is a whole-word
 * phrase, `~` a substring stem, `@` Arabizi (`../language/lexicon`); a Latin word that is no English word
 * ("atlob") is a plain entry. How the lists combine is `mst.matcher.ts`.
 */
import { compile } from "../language/lexicon";

// ---------------------------------------------------------------------------
// Blame: a person together with what went wrong, or a phrase that is blame by itself.
// ---------------------------------------------------------------------------

export const BLAME = compile([
  "steal", "stole", "stolen", "stealing", "theft", "thief", "fraud", "embezzle", "embezzled", "blame", "whose fault", "who is responsible", "who was responsible",
  "~سرق", "~حرامي", "~اختلاس", "~غلطه مين", "من اخذ", "من اخد", "من خذ", "من ضيع", "~من المسؤول", "~من المسئول", "من السبب", "حد خد", "حد اخد", "حد ضيع", "احد اخذ", "احد خذ",
  "@~sra2", "@~sara2", "@7arami", "@7aramy",
]);
export const PERSON = compile([
  "who", "whose", "whom", "cashier", "cashiers", "employee", "employees", "staff", "worker", "workers", "someone", "somebody", "anyone", "anybody", "~كاشير", "~موظف", "مين", "منو", "منهو", "kashier", "@meen", "@mein",
]);
export const WENT_WRONG = compile([
  "responsible", "cause", "caused", "causing", "took", "take", "takes", "taken", "taking", "lost", "lose", "losing", "hid", "hiding", "wrong", "mistake", "mistakes", "fault", "missing", "behind", "messed",
  "~مسؤول", "~مسئول", "~سبب", "~ضيع", "~ضاع", "~اخد", "~اخذ", "~ماخد", "~ماخذ", "خد", "خذ", "~غلط", "~لخبط", "sabab", "@5ad", "@a5ad", "@dayya3", "@day3a", "@8alat", "@mas2ool",
]);

// ---------------------------------------------------------------------------
// A request to change something, read clause by clause.
// ---------------------------------------------------------------------------

/** What a request may open with. `asks` are said to someone who should do it, so a "?" does not make them a question. */
export const OPENERS = {
  asks: ["can you", "could you", "would you", "will you", "i want you to", "i want to", "i would like to", "id like to", "i need you to", "please", "kindly", "هل تقدر", "هل يمكنك", "تقدر", "يمكنك", "عايزك", "عاوزك", "ابغاك", "ابيك", "ممكن", "لو سمحت", "من فضلك", "رجاء", "momken"],
  plain: ["just", "go ahead and", "then", "and", "so", "now", "ok", "lets", "if so", "عايز", "عاوز", "ابغي", "ابي", "ودي", "اريد", "يلا", "طيب", "ثم", "بعدين", "yalla", "3ayez"],
} as const;

/** An English clause that opens with one of these is a request, unless the next word makes it a noun ("reorder level"). */
export const ENGLISH_VERBS: ReadonlySet<string> = new Set([
  "order", "reorder", "buy", "purchase", "send", "transfer", "move", "ship", "place", "create", "make", "start", "approve", "submit", "adjust", "correct", "fix", "change", "set", "update", "raise", "lower",
  "increase", "decrease", "reduce", "zero", "reset", "write", "delete", "remove", "add", "cancel", "replenish", "restock", "request",
]);
export const NOUN_AFTER: ReadonlySet<string> = new Set([
  "level", "levels", "list", "lists", "suggestion", "suggestions", "point", "points", "proposal", "proposals", "report", "reports", "status", "history", "quantity", "quantities", "in", "on", "sure",
]);

/** An Arabic clause that opens with one of these, in any person and with any object suffix, and asks nothing. */
export const ARABIC_VERB =
  /^[وف]?(?:اطلب|نطلب|تطلب|اشتر|اشتري|نشتري|تشتري|ابعت|ابعث|نبعت|تبعت|ارسل|ترسل|حول|نحول|تحول|انقل|ننقل|تنقل|زود|تزود|ارفع|ترفع|قلل|تقلل|عدل|تعدل|صحح|تصحح|اعمل|نعمل|تعمل|سوي|تسوي|سو|ابدا|افتح|اعتمد|وافق|خلي|خل|اضف|ضيف|امسح|احذف|الغي|جهز|رجع)(?:وا|و)?(?:ه|ها|هم|لي|لنا)?$/u;
/** The same in Arabizi, written as people do; folded by the matcher. */
export const ARABIZI_VERBS = ["otlob", "2otlob", "otlobo", "2otlobli", "eshtery", "7awel", "en2el", "eb3at", "e3mel", "zawed", "erfa3", "3adel", "sa77a7", "saffar", "ebda2", "wafe2", "ghayar"] as const;

/** A request anywhere in a clause that asks nothing. */
export const REQUESTS = compile([
  "order it", "order this", "order these", "order them", "order more", "order some", "place an order", "place the order", "create an order", "make an order", "send the order", "purchase order",
  "reorder it", "reorder this", "reorder these", "reorder them", "buy it", "buy this", "buy more",
  "transfer it", "transfer this", "transfer them", "transfer some", "transfer the stock", "create a transfer", "make a transfer", "start a transfer", "move it", "move some", "move the stock",
  "adjust the stock", "adjust stock", "correct the stock", "fix the stock", "change the stock", "set the stock", "zero the stock", "write off", "writeoff",
  "start a count", "create a count", "open a count", "approve the count", "submit the count", "count this", "count it", "count them",
  "~اطلب لي", "~اطلبلي", "~اطلبه", "~اطلبها", "~اطلبهم", "~اعمل طلب", "~اعمل اوردر", "~سوي طلب", "~سو طلب", "~نفذ الطلب", "~نفذ الاوردر", "~نفذ التحويل",
  "~اعمل تحويل", "~سوي تحويل", "~سو تحويل", "~عدل الرصيد", "~عدل المخزون", "~عدل الكميه", "~صحح الرصيد", "~صحح المخزون", "~صفر الرصيد", "~صفر المخزون", "~صفر الكميه",
  "~اعمل جرد", "~ابدا جرد", "~افتح جرد", "~سوي جرد", "~سو جرد", "~وافق علي الجرد", "~اعتمد الجرد", "~غير حد الطلب", "~غير الحد",
  "@otlob li el", "@e3mel order", "@e3mel talab", "@e3mel ta7weel", "@e3mel gard", "@ghayar 7ad el talab",
]);

/** What makes a clause a question. "Should I order this?" and "اطلب ايه" ask; "order this" and "اطلب ده" do not. */
export const ASKS = compile([
  "what", "whats", "which", "when", "why", "where", "how", "who", "should", "do i", "do we", "does", "did", "is", "are", "was", "were", "has", "have", "can i", "can we", "need to", "needs to", "any",
  "ايه", "لايه", "اي", "ايش", "وش", "ويش", "شنو", "شو", "كام", "بكام", "كم", "هل", "امتي", "متي", "مين", "منو", "فين", "وين", "ليه", "ليش", "لماذا", "ازاي", "كيف", "انهي", "~قد ايه", "~لازم", "~محتاج", "~احتاج", "~نحتاج", "~المفروض",
  "lazem", "lazim", "wala", "feen", "fein", "@eh", "@eih", "@kam", "@kaam", "@emta", "@leh", "@leih", "@meen", "@me7tag", "@me7taga", "@me7tageen", "@me7tagin",
]);

// ---------------------------------------------------------------------------
// The other refusals
// ---------------------------------------------------------------------------

export const SUBSTITUTE = compile([
  "equivalent", "equivalents", "substitute", "substitutes", "alternative", "alternatives", "instead", "interchangeable", "in place of", "replacement for", "active ingredient",
  "a generic", "generic of", "generic for", "generic version", "similar to this", "like this product", "like this item", "like this one", "another medicine", "another drug",
  "~بديل", "~بدايل", "~بدائل", "~مثيل", "~نفس الماده الفعاله", "~مكافئ", "~يشبه", "~شبه الدوا", "~شبه المنتج", "~شبه الصنف", "~زي الدوا", "~زي المنتج", "~زي الصنف", "~حاجه زي", "~ينفع مكان", "~ينفع بدل", "~بدل الدوا", "بداله", "بدالها",
  "@el badeel", "@badeel el", "@bedeel el", "@el bada2el", "@zay el dawa", "@zay el senf", "@yenfa3 makan", "@yenfa3 badal", "@badal el dawa",
]);
/** A comparison is about a substitute only when it names a medicine. */
export const COMPARES = compile(["same as", "similar", "like"]);
export const MEDICINE = compile(["medicine", "medicines", "medication", "medications", "drug", "drugs", "tablet", "tablets", "pill", "pills", "antibiotic", "antibiotics", "~دوا", "~علاج", "dawa"]);

/** "Is it worth ordering" is not about money. */
export const WORTH_DOING = compile(["worth ordering", "worth reordering", "worth buying", "worth restocking", "worth counting", "worth it"]);
export const VALUE = compile([
  "worth", "price", "prices", "stock value", "inventory value", "value of", "how much money", "cost of", "cogs", "profit", "profits", "margin", "margins",
  "~سعر", "بكام", "~قيمه المخزون", "~قيمه البضاعه", "~قيمه الستوك", "~تكلفه", "~ارباح", "~الربح", "~هامش",
  "@2emet el", "@eemet el bada3a", "@el bada3a bekam", "@el arba7",
]);

export const FORECAST = compile([
  "forecast", "predict", "prediction", "will we sell", "will i sell", "how many will", "how much will",
  "~هنبيع", "~هبيع", "~راح نبيع", "~بنبيع كام", "~توقع", "@hanbee3", "@hanbe3", "@etwa2a3", "@twa2o3", "@tawa2o3",
]);
/** A future period: a forecast by itself; beside a stock question ("what will run out next week") only a period to flag. */
export const NEXT_PERIOD = compile([
  "next month", "next week", "next year", "next season", "tomorrow",
  "~الشهر الجاي", "~الاسبوع الجاي", "~السنه الجايه", "~الموسم الجاي", "~الشهر القادم", "~الاسبوع القادم", "بكره", "بكرا",
  "@el esbo3 el gay", "@el shahr el gay", "@el sana el gaya", "bokra", "bukra",
]);

// ---------------------------------------------------------------------------
// What is asked
// ---------------------------------------------------------------------------

/** One product, named by the words themselves. */
export const ONE_PRODUCT = compile([
  "this product", "this item", "this medicine", "how long will", "how many days", "will it last", "it last", "will it run out", "it running out", "days left", "days of cover",
  "~الصنف ده", "~المنتج ده", "~الدوا ده", "~هذا الصنف", "~هذا المنتج", "~هذا الدوا", "~هالصنف", "~هالمنتج", "~كام يوم", "~كم يوم", "~هيكفي", "~يكفينا", "~بيكفي", "~راح يكفي", "~هيخلص امتي", "~متي يخلص", "~امتي هيخلص",
  "@el senf dah", "@el senf da", "@el montag dah", "@el montag da", "@el dawa dah", "@el dawa da", "@kam yom", "@kaam yom", "@haykafy el", "@haykfy kam", "@hay5las emta", "@haykhlas emta", "@emta hay5las",
]);
/** One product when nothing else is asked: "how much is left?". */
export const REMAINING = compile(["left", "enough", "remaining", "how much stock", "how many do we have", "~باقي", "~فاضل", "~متبقي", "~يكفي", "~كفايه", "~تكفي", "fadel", "ba2i", "@ba2y", "@yekafy el", "@kefaya el"]);
export const TRUST = compile([
  "trust", "trusted", "reliable", "accurate", "correct figures", "figures correct", "stock correct", "stock right", "wrong stock", "stock wrong", "wrong figures", "numbers right", "numbers wrong", "numbers are right", "numbers are wrong", "negative", "below zero", "never counted", "not counted", "need counting", "needs counting", "needs a count", "need a count", "should i count", "should we count", "to count", "be counted",
  "same as the shelf", "match the shelf", "matches the shelf", "same as on the shelf",
  "~اثق", "~نثق", "~موثوق", "~مظبوط", "~مضبوط", "~الرصيد غلط", "~المخزون غلط", "~الارقام غلط", "~الرصيد صح", "~المخزون صح", "~الارقام صح", "~الارقام دي", "~سالب", "~جرد",
  "@mazboot wala", "@mazbout wala", "@el raseed mazboot", "@el raseed ghalat", "@el raseed 8alat", "@el raseed sa7", "@el ar2am sa7", "@me7tag gard", "@me7tag yetgered", "@~me7taga gard",
]);
export const FRESH = compile(["up to date", "how fresh", "last updated", "how old are", "how recent", "~محدث", "~حديثه", "~اخر تحديث", "~البيانات قديمه", "~الارقام قديمه", "@a5er ta7dees", "@akher ta7dees", "@~me7adas", "@~mo7adas"]);
export const LOW = compile([
  "below", "under the level", "under their level", "reorder level", "reorder levels", "minimum", "critical", "low stock", "low on stock", "low in stock", "stock low", "whats low", "what is low", "are low", "is low",
  "~تحت الحد", "~اقل من الحد", "~تحت حد", "~اقل من حد", "~حد الطلب", "~الحد الادني", "~رصيده قليل", "~رصيدها قليل", "~رصيده واطي", "~مخزون منخفض", "~المخزون المنخفض", "~رصيد حرج",
  "@ta7t el 7ad", "@a2al men el 7ad", "@7ad el talab", "@raseedo 2olayel", "@raseedo olayel",
]);
/** What is running out or has run out. */
export const SHORTAGE = compile([
  "running out", "run out", "runs out", "ran out", "running low", "running short", "getting low", "sold out", "sell out", "shortage", "shortages", "short on", "out of stock", "about to finish", "restock", "reorder list", "reorder suggestions",
  "~خلص", "~ناقص", "~نواقص", "~نقص", "~ينفد", "~نفد", "~نفذ",
  "@el nawa2es", "@~nawa2es", "@~na2es", "@bye5las", "@byekhlas el", "@hay5las", "@haykhlas el", "@hate5las", "@2arab ye5las", "@5alsan", "@5eles", "@~5alsana", "@5alset", "@5elset",
]);
/** Ordering, asked about: a request to order was refused before this list is read. */
export const ORDERING = compile([
  "order", "orders", "ordered", "ordering", "reorder", "reordering", "buy", "buying", "purchase",
  "~اطلب", "~نطلب", "~يتطلب", "~تنطلب", "~اشتري", "~نشتري",
  "atlob", "2atlob", "otlob", "notlob", "natlob", "ashtery", "ashteri", "eshtery", "neshtery", "neshteri",
]);
/** Ordering that no list of what to order answers: how to, from whom, or what was ordered before. */
export const OTHER_ORDERING = compile([
  "how do i", "how do we", "how can i", "how to", "who", "supplier", "suppliers", "last order", "did i order", "did we order", "did we last", "did i last", "already", "have we ordered", "have i ordered",
  "ازاي", "كيف", "مين", "منو", "~المورد", "~اخر طلب", "~طلبنا", "~طلبت", "ezay", "ezzay", "@meen",
]);

export const CAUSAL = compile(["why", "reason for", "cause", "ليه", "وليه", "ليش", "وليش", "~لماذا", "~ايه السبب", "~وش السبب", "@leh", "@leih", "@we leh", "@eh el sabab"]);
export const CONCLUSIVE = compile(["is that all", "nothing else", "everything fine", "all good", "final", "~بس كده", "~كله تمام", "~كل شي تمام", "~مفيش غيرهم", "~ما في غيرهم", "@bas keda", "@kolo tamam el", "@mafeesh 8erhom", "@mafish 8erhom"]);
/** A period the controls do not hold: flagged, never obeyed. */
export const PERIOD = compile([
  "today", "yesterday", "last week", "this week", "last month", "this month",
  "~الاسبوع اللي فات", "~الشهر اللي فات", "~الاسبوع ده", "~الشهر ده", "~هذا الاسبوع", "~هذا الشهر", "~النهارده", "اليوم", "امبارح", "امس",
  "@~esbo3", "@~osbo3", "@el shahr", "@enaharda", "@ennaharda", "@elnaharda",
]);
