/**
 * RTV-67: ملخص الصباح في صفحة اليوم: سؤال واحد ثابت لكل مساعد متاح.
 *
 * What did not answer is «تعذّر التحقق», never "no problem". Glossary as the Ask panels: Store is
 * «المتجر», a shift close «إقفال», sync «المزامنة» (UX-12).
 */
export const briefing = {
  "briefing.title": "ملخص الصباح",
  "briefing.sub": "للقراءة فقط. كل سطر إجابة من سجلاتك مع مصادرها ورابط الشاشة المختصة.",
  "briefing.check": "جهّز الملخص",
  "briefing.checkAgain": "حدّث الملخص",
  "briefing.cost": "كل ضغطة تُحسب سؤالًا واحدًا من الحد الشهري لكل قسم مشمول.",
  "briefing.retry": "إعادة المحاولة",
  "briefing.unread": "لا توجد إجابة يمكن عرضها لهذا القسم. لا يعني ذلك أن كل شيء على ما يرام.",
  "briefing.selectStore": "حدد متجرًا واحدًا أعلى الصفحة لتضمين هذا القسم.",
  "briefing.leftOut": "غير مشمول، لأنه غير مفعّل لنشاطك أو ليس ضمن دورك:",
  "briefing.crashed": "تعذّر عرض هذا الجزء من الملخص. بقية الصفحة تعمل كالمعتاد.",
  "briefing.status.checking": "جارٍ التحقق…",
  "briefing.status.answered": "تمت الإجابة",
  "briefing.status.couldNotCheck": "تعذّر التحقق",
  "briefing.status.notChecked": "لم يُتحقق منه",
  "briefing.announce.checking": "جارٍ تجهيز الملخص…",
  "briefing.announce.ready": "الملخص جاهز.",
  "briefing.announce.partial": "الملخص جاهز، لكن بعض الأقسام لم يُتحقق منها.",
  "briefing.announce.none": "تعذّر التحقق من أي قسم.",
  "briefing.line.sales": "المبيعات",
  "briefing.line.shifts": "إقفالات الورديات",
  "briefing.line.sync": "المزامنة والترحيل",
  "briefing.line.stock": "المخزون",
  "briefing.line.catalog": "الكتالوج",
  "briefing.question.sales": "كم بعنا في آخر يوم مكتمل؟",
  "briefing.question.shifts": "أي إقفالات أمس تتطلب موافقة حسب الحد؟",
  "briefing.open.sales": "افتح المبيعات حسب اليوم",
  "briefing.open.shifts": "افتح إقفالات الورديات",
  "briefing.open.sync": "افتح المزامنة",
  "briefing.open.stock": "افتح إعادة الطلب",
  "briefing.open.catalog": "افتح الباركود المجهول",
} as const;
