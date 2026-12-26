import { type Locale, useLocale } from "@/i18n";
import type { SkipReason } from "./labelsLogic";

/**
 * RTV-160 the shelf labels' own copy, apart from the Products catalog so neither file grows too
 * big. Latin digits in both languages. Native Arabic review by a person is deferred to RT-1727.
 */
export interface LabelsCopy {
  pickStoreTitle: string;
  pickStoreBody: string;
  intro: (store: string) => string;
  results: string;
  add: string;
  added: string;
  addName: (name: string) => string;
  chosen: string;
  chosenEmpty: string;
  copies: string;
  copiesOf: (name: string) => string;
  remove: string;
  removeName: (name: string) => string;
  full: (max: number) => string;
  layout: string;
  layoutA4: string;
  layoutRoll: string;
  preview: string;
  reading: string;
  readFailed: string;
  print: string;
  printHint: string;
  priceReadAt: (time: string) => string;
  previewTitle: (labels: number) => string;
  nothing: string;
  stale: string;
  skippedTitle: string;
  reasons: Record<SkipReason, string>;
}

const COPY: Record<Locale, LabelsCopy> = {
  en: {
    pickStoreTitle: "Choose one store",
    pickStoreBody: "A label shows the price one store charges. Choose the store in the top bar.",
    intro: (store) => `Prices are the ones the till of ${store} charges.`,
    results: "Find products",
    add: "Add",
    added: "Added",
    addName: (name) => `Add ${name}`,
    chosen: "Labels to print",
    chosenEmpty: "Add products from the list.",
    copies: "Copies",
    copiesOf: (name) => `Copies of ${name}`,
    remove: "Remove",
    removeName: (name) => `Remove ${name}`,
    full: (max) => `One print takes up to ${max} products.`,
    layout: "Paper",
    layoutA4: "A4 sheet, 24 labels",
    layoutRoll: "Roll, 50 × 30 mm",
    preview: "Preview labels",
    reading: "Reading prices…",
    readFailed: "The prices could not be read. Try again.",
    print: "Print",
    printHint:
      "In the print window, keep the scale at 100%. Scan one printed label at a till before putting them out.",
    priceReadAt: (time) => `Prices read at ${time}.`,
    previewTitle: (labels) => `Preview: ${labels} ${labels === 1 ? "label" : "labels"}`,
    nothing: "No label can be printed for these products.",
    stale: "This preview is out of date. Preview the labels again before printing.",
    skippedTitle: "Not printed",
    reasons: {
      noPrice: "No price in this store",
      badPrice: "The price has more decimals than the currency, so the till cannot charge it",
      off: "Not on sale in this store",
      noBarcode: "No barcode in this store",
      longBarcode: "The barcode is too long to print",
      sharedBarcode: "Another product has this barcode, so the till cannot tell them apart",
      unread: "Could not be read. Remove it and add it again",
    },
  },
  ar: {
    pickStoreTitle: "اختر متجرًا واحدًا",
    pickStoreBody: "يعرض الملصق سعر متجر واحد. اختر المتجر من الشريط العلوي.",
    intro: (store) => `الأسعار هي التي يحصّلها صندوق ${store}.`,
    results: "البحث عن المنتجات",
    add: "إضافة",
    added: "أُضيف",
    addName: (name) => `إضافة ${name}`,
    chosen: "ملصقات للطباعة",
    chosenEmpty: "أضف المنتجات من القائمة.",
    copies: "عدد النسخ",
    copiesOf: (name) => `عدد نسخ ${name}`,
    remove: "إزالة",
    removeName: (name) => `إزالة ${name}`,
    full: (max) => `الحد الأقصى للطبعة الواحدة ${max} منتجًا.`,
    layout: "الورق",
    layoutA4: "ورقة A4، 24 ملصقًا",
    layoutRoll: "لفة 50 × 30 مم",
    preview: "معاينة الملصقات",
    reading: "جارٍ قراءة الأسعار…",
    readFailed: "تعذّرت قراءة الأسعار. حاول مرة أخرى.",
    print: "طباعة",
    printHint:
      "في نافذة الطباعة أبقِ المقياس 100%. امسح ملصقًا مطبوعًا على الصندوق قبل وضع الملصقات على الأرفف.",
    priceReadAt: (time) => `قُرئت الأسعار الساعة ${time}.`,
    previewTitle: (labels) => `معاينة: عدد الملصقات ${labels}`,
    nothing: "لا يمكن طباعة ملصق لهذه المنتجات.",
    stale: "هذه المعاينة قديمة. اعرض الملصقات مرة أخرى قبل الطباعة.",
    skippedTitle: "لم تُطبع",
    reasons: {
      noPrice: "لا سعر في هذا المتجر",
      badPrice: "في السعر كسور أكثر مما تسمح به العملة، فلا يمكن للصندوق تحصيله",
      off: "غير معروض للبيع في هذا المتجر",
      noBarcode: "لا باركود في هذا المتجر",
      longBarcode: "الباركود أطول من أن يُطبع",
      sharedBarcode: "لمنتج آخر الباركود نفسه، فلا يستطيع الصندوق التمييز بينهما",
      unread: "تعذّرت قراءته. أزله وأضفه مرة أخرى",
    },
  },
};

const labelsCopyFor = (locale: Locale): LabelsCopy => COPY[locale];
export const useLabelsCopy = (): LabelsCopy => labelsCopyFor(useLocale());
