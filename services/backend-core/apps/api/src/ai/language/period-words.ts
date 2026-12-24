/**
 * RTV-114: the words that name a period relative to today, in English, Arabic and Arabizi (moved
 * unchanged from `manager-sales/msx.question-check.ts`, RT-1820). One list for every skill: a lexicon
 * entry is a whole-word phrase, a `~` stem or an `@` Arabizi form (`lexicon.ts`).
 *
 * `day_before_yesterday` holds plain phrases: they are matched first and removed from the text, so
 * that they never also count as "yesterday" (the Arabizi ones are cut before the Arabizi form is built).
 */
export const NAMED_PERIODS = ["today", "yesterday", "day_before_yesterday", "this_week", "last_week", "this_month", "last_month"] as const;
export type NamedPeriod = (typeof NAMED_PERIODS)[number];

export const PERIOD_WORDS: Readonly<Record<NamedPeriod, readonly string[]>> = {
  today: ["today", "todays", "اليوم", "هاليوم", "لليوم", "واليوم", "~النهارده", "~انهارده", "~هذا اليوم", "@enaharda", "@ennaharda", "@el naharda", "@elnaharda", "@naharda", "@el youm da"],
  yesterday: ["yesterday", "yesterdays", "امس", "بالامس", "والامس", "~مبارح", "~البارحه", "@embare7", "@mbare7", "@emberra7"],
  day_before_yesterday: [
    "the day before yesterday", "day before yesterday", "اول امبارح", "اول مبارح", "اول امس", "اول البارحه", "قبل امس", "قبل امبارح",
    // RT-1847: Arabizi, cut from the plain text before the Arabizi form is built (the gate then sees the rest).
    "awel embare7", "awel mbare7", "awel emberra7", "awel embar7",
  ],
  this_week: [
    "this week", "this weeks", "current week", "week to date",
    "هالاسبوع", "~هذا الاسبوع", "~الاسبوع ده", "~الاسبوع دا", "~الاسبوع هذا", "~الاسبوع الحالي",
    "@el esbo3 da", "@el esbo3 dah", "@el osbo3 da", "@elesbo3 da",
  ],
  last_week: [
    "last week", "last weeks", "past week", "previous week",
    "~الاسبوع الماضي", "~الاسبوع اللي فات", "~الاسبوع الي فات", "~الاسبوع السابق", "~الاسبوع اللي راح", "~الاسبوع الفائت", "~الاسبوع المنصرم",
    "@el esbo3 elly fat", "@el esbo3 elli fat", "@el esbo3 el fat", "@el osbo3 elly fat",
  ],
  this_month: [
    "this month", "this months", "current month", "month to date",
    "هالشهر", "~هذا الشهر", "~الشهر ده", "~الشهر دا", "~الشهر هذا", "~الشهر الحالي",
    "@el shahr da", "@el shahr dah",
  ],
  last_month: [
    "last month", "last months", "past month", "previous month",
    "~الشهر الماضي", "~الشهر اللي فات", "~الشهر الي فات", "~الشهر السابق", "~الشهر اللي راح", "~الشهر الفائت", "~الشهر المنصرم",
    "@el shahr elly fat", "@el shahr elli fat", "@el shahr el fat",
  ],
};
