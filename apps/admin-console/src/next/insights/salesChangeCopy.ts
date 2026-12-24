import type { Locale } from "@/i18n";

/**
 * RTV-145 the words of «why did sales change» (Insights › Sales by store). AR first; Latin digits in
 * both languages. A part of the change is worded as what it did to sales, never as a cause: the two
 * parts can point opposite ways. `{…}` marks where a served figure goes.
 */
export interface SalesChangeCopy {
  title: string;
  intro: string;
  open: string;
  close: string;
  periodLabel: string;
  days: (n: 7 | 28) => string;
  loading: string;
  unavailable: string;
  ranges: string;
  ready: string;
  shortHistory: string;
  tryShorter: string;
  noSalesAtAll: string;
  till: string;
  limits: string;
  headlineDown: string;
  headlineUp: string;
  headlineFlat: string;
  splitReceipts: { down: string; up: string; flat: string };
  splitBasket: { down: string; up: string; flat: string };
  splitJoin: string;
  splitEnd: string;
  noSales: string;
  tooFew: string;
  noNotable: string;
  currencyHeading: (code: string) => string;
  summary: string;
  measure: string;
  thisPeriod: (days: string) => string;
  beforePeriod: (days: string) => string;
  receipts: string;
  average: string;
  total: string;
  voided: string;
  returns: string;
  legacyRefunds: string;
  byDay: string;
  day: string;
  earlierDay: string;
  difference: string;
  productsFell: string;
  productsRose: string;
  product: string;
  quantity: string;
  averagePrice: string;
  unit: string;
  otherProducts: string;
  withoutProduct: string;
  notInLines: string;
  categoriesFell: string;
  categoriesRose: string;
  category: string;
  noCategory: string;
}

const AR: SalesChangeCopy = {
  title: "لماذا تغيّرت المبيعات؟",
  intro:
    "تُقارَن آخر أيام عمل كاملة (دون اليوم) بالعدد نفسه من الأيام قبلها، بصرف النظر عن الفترة المختارة أعلاه.",
  open: "اعرض المقارنة",
  close: "أخفِ المقارنة",
  periodLabel: "طول الفترة",
  days: (n) => (n === 7 ? "7 أيام" : "28 يومًا"),
  loading: "جارٍ تحميل المقارنة",
  unavailable: "هذه المقارنة غير متاحة لهذا المتجر.",
  ranges: "الفترة {from} – {to}، مقابل {previousFrom} – {previousTo}.",
  ready: "المقارنة جاهزة",
  shortHistory: "لا يوجد بعد سجلّ مبيعات يكفي لفترتين كاملتين، فلا توجد مقارنة.",
  tryShorter: "جرّب فترة 7 أيام.",
  noSalesAtAll: "لا توجد مبيعات مستلمة في أي من الفترتين.",
  till: "أحد أجهزة الكاشير لم يتصل منذ وقت داخل الفترتين، وقد تكون لديه مبيعات لم تصل بعد.",
  limits:
    "تعتمد المقارنة على المبيعات التي وصلت فقط: لا تشمل مبيعات لم يرسلها الكاشير بعد ولا مبيعات رُفضت، ولا تعرف العطلات أو المواسم.",
  headlineDown:
    "المبيعات {current} خلال آخر {days}، مقابل {previous} قبلها: أقل بمقدار {difference}{percent}.",
  headlineUp:
    "المبيعات {current} خلال آخر {days}، مقابل {previous} قبلها: أكثر بمقدار {difference}{percent}.",
  headlineFlat: "المبيعات {current} خلال آخر {days}، مقابل {previous} قبلها: دون فرق.",
  splitReceipts: {
    down: "قلّة الإيصالات خفضت المبيعات بمقدار {value}",
    up: "كثرة الإيصالات رفعت المبيعات بمقدار {value}",
    flat: "عدد الإيصالات لم يغيّر المبيعات",
  },
  splitBasket: {
    down: "صِغَر متوسط الإيصال خفضها بمقدار {value}",
    up: "كِبَر متوسط الإيصال رفعها بمقدار {value}",
    flat: "متوسط الإيصال لم يغيّرها",
  },
  splitJoin: "، و",
  splitEnd: ".",
  noSales: "لا توجد مبيعات في إحدى الفترتين على الأقل، فلا يمكن تقسيم الفرق.",
  tooFew: "عدد الإيصالات في إحدى الفترتين قليل، فلا يمكن تقسيم الفرق بثقة.",
  noNotable: "لا يوجد تغيّر ملحوظ بين الفترتين.",
  currencyHeading: (code) => `المبيعات بعملة ${code}`,
  summary: "الإيصالات ومتوسطها",
  measure: "البيان",
  thisPeriod: (days) => `آخر ${days}`,
  beforePeriod: (days) => `${days} قبلها`,
  receipts: "عدد الإيصالات",
  average: "متوسط الإيصال",
  total: "إجمالي المبيعات",
  voided: "الإيصالات الملغاة",
  returns: "المرتجعات",
  legacyRefunds: "الاستردادات القديمة",
  byDay: "يومًا بيوم",
  day: "اليوم",
  earlierDay: "اليوم المقابل قبله",
  difference: "الفرق",
  productsFell: "منتجات تراجعت",
  productsRose: "منتجات زادت",
  product: "المنتج",
  quantity: "الكمية (الآن / قبلها)",
  averagePrice: "متوسط السعر (الآن / قبلها)",
  unit: "وحدة",
  otherProducts: "فرق بقية المنتجات",
  withoutProduct: "فرق الأسطر غير المرتبطة بمنتج",
  notInLines: "جزء من الفرق لا يظهر في أسطر الإيصالات",
  categoriesFell: "تصنيفات تراجعت",
  categoriesRose: "تصنيفات زادت",
  category: "التصنيف",
  noCategory: "بلا تصنيف",
};

const EN: SalesChangeCopy = {
  title: "Why did sales change?",
  intro:
    "Compares the last full business days (not today) with the same number before them, whatever period is chosen above.",
  open: "Compare",
  close: "Hide the comparison",
  periodLabel: "Period length",
  days: (n) => `${n} days`,
  loading: "Loading the comparison",
  unavailable: "This comparison is not available for this store.",
  ranges: "{from} – {to}, against {previousFrom} – {previousTo}.",
  ready: "The comparison is ready",
  shortHistory: "Not enough sales history yet for two full periods, so there is no comparison.",
  tryShorter: "Try the 7-day period.",
  noSalesAtAll: "No received sales in either period.",
  till: "A till was last heard from during these periods; it may hold sales that have not arrived.",
  limits:
    "Only sales that arrived are compared: sales a till has not sent and refused sales are not included, and holidays or seasons are not known.",
  headlineDown:
    "{current} in the last {days}, against {previous} before: {difference} less{percent}.",
  headlineUp:
    "{current} in the last {days}, against {previous} before: {difference} more{percent}.",
  headlineFlat: "{current} in the last {days}, against {previous} before: no difference.",
  splitReceipts: {
    down: "Fewer receipts lowered sales by {value}",
    up: "More receipts raised sales by {value}",
    flat: "The number of receipts did not change sales",
  },
  splitBasket: {
    down: "a smaller average receipt lowered them by {value}",
    up: "a bigger average receipt raised them by {value}",
    flat: "the average receipt did not change them",
  },
  splitJoin: ", and ",
  splitEnd: ".",
  noSales: "At least one of the periods has no sales, so the difference cannot be split.",
  tooFew: "One period has too few receipts to split the difference with confidence.",
  noNotable: "No notable change between the two periods.",
  currencyHeading: (code) => `Sales in ${code}`,
  summary: "Receipts and their average",
  measure: "Measure",
  thisPeriod: (days) => `Last ${days}`,
  beforePeriod: (days) => `${days} before`,
  receipts: "Receipts",
  average: "Average receipt",
  total: "Total sales",
  voided: "Voided receipts",
  returns: "Returns",
  legacyRefunds: "Legacy refunds",
  byDay: "Day by day",
  day: "Day",
  earlierDay: "Matching day before",
  difference: "Difference",
  productsFell: "Products that fell",
  productsRose: "Products that rose",
  product: "Product",
  quantity: "Quantity (now / before)",
  averagePrice: "Average price (now / before)",
  unit: "units",
  otherProducts: "Difference in the other products",
  withoutProduct: "Difference in lines with no product",
  notInLines: "Part of the difference not in the receipt lines",
  categoriesFell: "Categories that fell",
  categoriesRose: "Categories that rose",
  category: "Category",
  noCategory: "No category",
};

export const salesChangeCopyFor = (locale: Locale): SalesChangeCopy => (locale === "ar" ? AR : EN);
