import { type Locale, useLocale } from "@/i18n";
import { arForm, arMinutes } from "../arabicCount";
import { type PanelCopy, panelCopyFor } from "../panel/copy";

/**
 * RT-1779 (N1) the Stores & team workspace's own copy (RT-1747 design, section 3.4). Local to the
 * workspace so the shared catalogs stay untouched; every other string reuses the classic catalog key
 * (`stores.*`, `operators.*`, `role.*`). UX-12 glossary: Store is «المتجر», never «الفرع»; Latin
 * digits in both languages; no API code in operator copy. Native Arabic review is RT-1727.
 */
export interface NetworkCopy extends PanelCopy {
  title: string;
  views: string;
  tStores: string;
  tTeam: string;
  tDevices: string;
  tPairing: string;
  devicesNoAccessBody: string;
  refresh: string;
  refreshing: string;
  updated: (time: string) => string;
  staleBanner: (minutes: number) => string;
  rateLimited: string;
  noAccessTitle: string;
  noAccessBody: string;
  teamNoAccessBody: string;
  notAvailableTitle: string;
  storeNotAvailable: string;
  memberNotAvailable: string;
  scopeTitle: string;
  loadingStores: string;
  loadingStore: string;
  loadingTeam: string;
  // Stores view
  filters: string;
  search: string;
  stateLabel: string;
  stateAll: string;
  stateActive: string;
  stateSuspended: string;
  clearFilters: string;
  storesEmptyTitle: string;
  storesEmptyBody: string;
  storesEmptyReadBody: string;
  filteredEmptyTitle: string;
  filteredEmptyBody: string;
  storesSummary: string;
  activeCount: (n: number) => string;
  suspendedCount: (n: number) => string;
  colStore: string;
  colCode: string;
  colZone: string;
  storeId: string;
  storesNotAvailable: string;
  inspectorStore: string;
  openStorePage: string;
  devicesOfStore: string;
  // Store page
  back: string;
  sData: string;
  sTiming: string;
  sDevices: string;
  sStatus: string;
  sClassic: string;
  devicesBody: string;
  statusActiveBody: string;
  statusSuspendedBody: string;
  classicBody: string;
  openClassicStore: string;
  noZone: string;
  // Team view
  teamTitle: string;
  teamEmptyTitle: string;
  teamEmptyBody: string;
  membersSummary: string;
  membersCount: (n: number) => string;
  revokedCount: (n: number) => string;
  inspectorMember: string;
  email: string;
  storesOfMember: string;
  storeUnknown: (shortId: string) => string;
  membershipId: string;
  // N3 store writes (RT-1796)
  newStore: string;
  editName: string;
  changeZone: string;
  editTitle: string;
  zoneTitle: string;
  zoneSave: string;
  zoneUnchanged: string;
  storeCreated: (name: string) => string;
  storeRenamed: string;
  zoneChanged: string;
  storeSuspended: string;
  storeActivated: string;
  suspendTitle: string;
  createChecking: string;
  createAbsent: string;
  createUnknown: string;
  checkAgain: string;
  statusBusy: string;
  nameRequired: string;
  codeRequired: string;
  // N4 team writes (RT-1797)
  invite: string;
  editAccess: string;
  memberInvited: (email: string) => string;
  memberUpdated: string;
  memberRevoked: string;
  selfRevoked: string;
  revokeTitle: string;
  revokeBody: (name: string) => string;
  revokeSelfBody: string;
  emailRequired: string;
  roleRequired: string;
  storesRequired: string;
  roleChoose: string;
  /** RT-1811: one line on what each role may do, under the role picker. */
  roleHelp: Readonly<Record<string, string>>;
  /** RT-1811: a member's specific stores in the Team table: the first by name, then how many more. */
  accessFirst: (name: string, more: number) => string;
  ownerAllStores: string;
  limitedStores: string;
  noStoresToGrant: string;
  outsideStores: (n: number) => string;
  unknownRoleKept: string;
  grantUnchanged: string;
  noSelfEdit: string;
  ownerOnly: string;
  inviteUnclear: string;
  limitedFromAll: string;
  removeOutside: string;
  createdEarlier: string;
  // N5a pairing codes
  leaveCodeTitle: string;
  leaveCodeBody: string;
  leaveCode: string;
  keepCode: string;
  cancelCodeTitle: string;
  reissueTitle: string;
  codeStore: string;
  noStoresToIssue: string;
  storesNotLoaded: string;
  reissueUnfilled: string;
}

const en: NetworkCopy = {
  ...panelCopyFor("en"),
  title: "Stores & team",
  views: "Stores & team views",
  tStores: "Stores",
  tTeam: "Team",
  tDevices: "Devices",
  tPairing: "Pairing codes",
  devicesNoAccessBody: "Only an owner, an organization admin or a store manager can see devices.",
  refresh: "Refresh",
  refreshing: "Refreshing…",
  updated: (time) => `Updated ${time}`,
  staleBanner: (m) => `These values were read ${m} minutes ago. Refresh to see the latest.`,
  rateLimited: "Too many requests. Try again in a moment.",
  noAccessTitle: "You don't have access to Stores & team",
  noAccessBody: "Your role can't open this workspace. Ask an owner if you need it.",
  teamNoAccessBody: "Only an owner or an organization admin can see the team.",
  notAvailableTitle: "Not available",
  storeNotAvailable: "This store isn't available to you.",
  memberNotAvailable: "This user isn't in the list. They may have been removed.",
  scopeTitle: "Choose an organization",
  loadingStores: "Loading stores…",
  loadingStore: "Loading store…",
  loadingTeam: "Loading team…",
  filters: "Filters",
  search: "Search stores by name or code",
  stateLabel: "Status",
  stateAll: "All",
  stateActive: "Active",
  stateSuspended: "Suspended",
  clearFilters: "Clear filters",
  storesEmptyTitle: "No stores yet.",
  storesEmptyBody: "Add the first store so you can pair point-of-sale devices.",
  storesEmptyReadBody: "Your organization has no stores yet.",
  filteredEmptyTitle: "No store matches",
  filteredEmptyBody: "Change the search or the filters to see more stores.",
  storesSummary: "Store list summary",
  activeCount: (n) => `${n} active`,
  suspendedCount: (n) => `${n} suspended`,
  colStore: "Store",
  colCode: "Code",
  colZone: "Time zone",
  storeId: "Store ID",
  storesNotAvailable: "The stores of this organization aren't available to you.",
  inspectorStore: "Store",
  openStorePage: "Open store page",
  devicesOfStore: "This store's devices",
  back: "Back to stores",
  sData: "Store details",
  sTiming: "Timing",
  sDevices: "This store's devices",
  sStatus: "Store status",
  sClassic: "More in the classic console",
  devicesBody: "Paired point-of-sale devices of this store are listed in Devices.",
  statusActiveBody: "This store is active.",
  statusSuspendedBody: "This store is suspended.",
  classicBody:
    "The shift variance policy, open shifts and store deletion stay in the classic console, for the roles that may use them.",
  openClassicStore: "Open this store in the classic console",
  noZone: "Not set",
  teamTitle: "Team",
  teamEmptyTitle: "No users yet.",
  teamEmptyBody: "Invite users from the classic console.",
  membersSummary: "Team summary",
  membersCount: (n) => (n === 1 ? "1 user" : `${n} users`),
  revokedCount: (n) => `${n} revoked`,
  inspectorMember: "User",
  email: "Email",
  storesOfMember: "Stores",
  storeUnknown: (id) => `Store ${id}`,
  membershipId: "Membership ID",
  newStore: "New store",
  editName: "Edit name",
  changeZone: "Change time zone",
  editTitle: "Edit store",
  zoneTitle: "Change time zone",
  zoneSave: "Change time zone",
  zoneUnchanged: "Choose a different zone to see the impact of the change.",
  storeCreated: (name) => `Store \u2068${name}\u2069 created.`,
  storeRenamed: "Store name saved.",
  zoneChanged: "Time zone changed.",
  storeSuspended: "Store suspended.",
  storeActivated: "Store activated.",
  suspendTitle: "Suspend this store?",
  createChecking: "The answer did not arrive. Checking whether the store was created…",
  createAbsent: "No store with this code was created. You can save again.",
  createUnknown:
    "We could not check whether the store was created. Check again before you save, so it is not created twice.",
  checkAgain: "Check again",
  statusBusy: "The store's status is changing. Save when it is done.",
  nameRequired: "Enter the store name.",
  codeRequired: "Enter the store code.",
  invite: "Invite",
  editAccess: "Edit role and stores",
  memberInvited: (email) => `Invitation sent to \u2068${email}\u2069.`,
  memberUpdated: "Role and store access saved.",
  memberRevoked: "Membership revoked. Their access has ended.",
  selfRevoked: "Your membership is revoked. Your access to this organization has ended.",
  revokeTitle: "Revoke this membership?",
  revokeBody: (name) =>
    `\u2068${name}\u2069 loses access to this organization and all its stores now. This cannot be undone: to restore access, invite them again.`,
  revokeSelfBody:
    "You lose access to this organization and all its stores now. This cannot be undone: an owner or organization admin has to invite you again.",
  emailRequired: "Enter an email address.",
  roleRequired: "Choose a role.",
  storesRequired: "Choose at least one store.",
  roleChoose: "Choose a role",
  roleHelp: {
    owner: "Full control of the organization and every store, including the team and settings.",
    tenant_admin:
      "Runs the organization: stores, products, team and accounting. Cannot manage owners.",
    store_manager: "Runs the chosen stores: sales, stock, counts and shifts.",
    store_staff: "Uses the till in the chosen stores; no management pages here.",
  },
  accessFirst: (name, more) =>
    more > 0 ? `\u2068${name}\u2069 and ${more} more` : `\u2068${name}\u2069`,
  ownerAllStores: "An owner always has access to all stores.",
  limitedStores: "You can grant only the stores you have access to.",
  noStoresToGrant: "You have no stores to grant.",
  outsideStores: (n) =>
    n === 1
      ? "This person also has 1 store that you cannot grant. It stays in the request; the server decides."
      : `This person also has ${n} stores that you cannot grant. They stay in the request; the server decides.`,
  unknownRoleKept: "Unknown role: kept unless you choose another.",
  grantUnchanged: "Change the role or stores to save.",
  noSelfEdit: "You cannot change your own role or store access.",
  ownerOnly: "Only an owner can change an owner's membership.",
  inviteUnclear:
    "No answer came back, so the invitation may already have been sent. Sending again is safe: it is the same invitation and is never sent twice.",
  removeOutside: "Remove the stores you cannot grant",
  createdEarlier:
    "A store with this code now exists, but with other details than these: it may be the one your earlier attempt created. Open it from the roster to check.",
  limitedFromAll:
    "This person has access to all stores. You can only narrow it to stores you have access to.",
  leaveCodeTitle: "Close the pairing code?",
  leaveCodeBody:
    "The code will not be shown again. Type it into the new terminal or print it first. If it is lost, cancel it and issue a new one.",
  leaveCode: "Close",
  keepCode: "Keep showing the code",
  cancelCodeTitle: "Cancel pairing code?",
  reissueTitle: "Cancel and issue a new code?",
  codeStore: "Store",
  noStoresToIssue: "You have no stores to issue a pairing code in.",
  storesNotLoaded: "Your stores could not be loaded.",
  reissueUnfilled:
    "A pairing code form was already open, so the new code was not filled in. Issue it from that form or start again.",
};

/** «متجر واحد» · «متجران» · «3 متاجر» · «11 متجرًا» · «100 متجر», with an adjective that agrees. */
function arStoresWith(n: number, one: string, two: string, few: string, many: string): string {
  return [
    `متجر واحد ${one}`,
    `متجران ${two}`,
    `${n} متاجر ${few}`,
    `${n} متجرًا ${many}`,
    `${n} متجر ${one}`,
  ][arForm(n)];
}

/** «مستخدم واحد» · «مستخدمان» · «3 مستخدمين» · «11 مستخدمًا» · «100 مستخدم». */
function arUsers(n: number): string {
  return ["مستخدم واحد", "مستخدمان", `${n} مستخدمين`, `${n} مستخدمًا`, `${n} مستخدم`][arForm(n)];
}

const ar: NetworkCopy = {
  ...panelCopyFor("ar"),
  title: "المتاجر والفريق",
  views: "عروض المتاجر والفريق",
  tStores: "المتاجر",
  tTeam: "الفريق",
  tDevices: "الأجهزة",
  tPairing: "رموز الربط",
  devicesNoAccessBody: "لا يرى الأجهزة إلا المالك أو مدير المؤسسة أو مدير المتجر.",
  refresh: "تحديث",
  refreshing: "جارٍ التحديث…",
  updated: (time) => `آخر تحديث ${time}`,
  staleBanner: (m) => `قُرئت هذه القيم منذ ${arMinutes(m)}. حدّث الصفحة لترى الأحدث.`,
  rateLimited: "طلبات كثيرة. أعد المحاولة بعد قليل.",
  noAccessTitle: "لا تملك صلاحية المتاجر والفريق",
  noAccessBody: "لا يتيح دورك فتح هذه المساحة. اطلب ذلك من المالك إن احتجت إليها.",
  teamNoAccessBody: "لا يرى الفريق إلا المالك أو مدير المؤسسة.",
  notAvailableTitle: "غير متاح",
  storeNotAvailable: "هذا المتجر غير متاح لك.",
  memberNotAvailable: "هذا المستخدم ليس في القائمة. ربما أُزيل.",
  scopeTitle: "اختر مؤسسة",
  loadingStores: "جارٍ تحميل المتاجر…",
  loadingStore: "جارٍ تحميل المتجر…",
  loadingTeam: "جارٍ تحميل الفريق…",
  filters: "الفلاتر",
  search: "ابحث عن متجر بالاسم أو الرمز",
  stateLabel: "الحالة",
  stateAll: "الكل",
  stateActive: "نشط",
  stateSuspended: "موقوف",
  clearFilters: "مسح الفلاتر",
  storesEmptyTitle: "لا توجد متاجر بعد.",
  storesEmptyBody: "أضف أول متجر لتتمكن من ربط أجهزة نقاط البيع.",
  storesEmptyReadBody: "لا توجد متاجر في مؤسستك بعد.",
  filteredEmptyTitle: "لا يوجد متجر مطابق",
  filteredEmptyBody: "غيّر البحث أو الفلاتر لترى متاجر أخرى.",
  storesSummary: "ملخص قائمة المتاجر",
  activeCount: (n) => arStoresWith(n, "نشط", "نشطان", "نشطة", "نشطًا"),
  suspendedCount: (n) => arStoresWith(n, "موقوف", "موقوفان", "موقوفة", "موقوفًا"),
  colStore: "المتجر",
  colCode: "الرمز",
  colZone: "المنطقة الزمنية",
  storeId: "معرّف المتجر",
  storesNotAvailable: "متاجر هذه المؤسسة غير متاحة لك.",
  inspectorStore: "المتجر",
  openStorePage: "فتح صفحة المتجر",
  devicesOfStore: "أجهزة هذا المتجر",
  back: "العودة إلى المتاجر",
  sData: "بيانات المتجر",
  sTiming: "التوقيت",
  sDevices: "أجهزة هذا المتجر",
  sStatus: "حالة المتجر",
  sClassic: "المزيد في الواجهة الكلاسيكية",
  devicesBody: "تظهر أجهزة نقاط البيع المرتبطة بهذا المتجر في «الأجهزة».",
  statusActiveBody: "هذا المتجر نشط.",
  statusSuspendedBody: "هذا المتجر موقوف.",
  classicBody:
    "تبقى سياسة فروق الوردية والورديات المفتوحة وحذف المتجر في الواجهة الكلاسيكية، للأدوار التي يحق لها استخدامها.",
  openClassicStore: "فتح هذا المتجر في الواجهة الكلاسيكية",
  noZone: "غير محددة",
  teamTitle: "الفريق",
  teamEmptyTitle: "لا يوجد مستخدمون بعد.",
  teamEmptyBody: "ادعُ المستخدمين من الواجهة الكلاسيكية.",
  membersSummary: "ملخص الفريق",
  membersCount: arUsers,
  revokedCount: (n) =>
    [
      "عضوية واحدة مُبطلة",
      "عضويتان مُبطلتان",
      `${n} عضويات مُبطلة`,
      `${n} عضوية مُبطلة`,
      `${n} عضوية مُبطلة`,
    ][arForm(n)],
  inspectorMember: "المستخدم",
  email: "البريد الإلكتروني",
  storesOfMember: "المتاجر",
  storeUnknown: (id) => `متجر ${id}`,
  membershipId: "معرّف العضوية",
  newStore: "متجر جديد",
  editName: "تعديل الاسم",
  changeZone: "تغيير المنطقة الزمنية",
  editTitle: "تعديل المتجر",
  zoneTitle: "تغيير المنطقة الزمنية",
  zoneSave: "تغيير المنطقة الزمنية",
  zoneUnchanged: "اختر منطقة أخرى لترى أثر التغيير.",
  storeCreated: (name) => `تم إنشاء المتجر \u2068${name}\u2069.`,
  storeRenamed: "تم حفظ اسم المتجر.",
  zoneChanged: "تم تغيير المنطقة الزمنية.",
  storeSuspended: "تم إيقاف المتجر.",
  storeActivated: "تم تفعيل المتجر.",
  suspendTitle: "إيقاف هذا المتجر؟",
  createChecking: "لم يصل الرد. جارٍ التحقق مما إذا كان المتجر قد أُنشئ…",
  createAbsent: "لم يُنشأ متجر بهذا الرمز. يمكنك الحفظ مرة أخرى.",
  createUnknown:
    "تعذّر التحقق مما إذا كان المتجر قد أُنشئ. تحقّق مرة أخرى قبل الحفظ حتى لا يُنشأ مرتين.",
  checkAgain: "تحقّق مرة أخرى",
  statusBusy: "حالة المتجر تتغيّر الآن. احفظ بعد انتهائها.",
  nameRequired: "أدخل اسم المتجر.",
  codeRequired: "أدخل رمز المتجر.",
  invite: "دعوة",
  editAccess: "تعديل الدور والمتاجر",
  memberInvited: (email) => `تم إرسال الدعوة إلى \u2068${email}\u2069.`,
  memberUpdated: "تم حفظ الدور والوصول إلى المتاجر.",
  memberRevoked: "تم إبطال العضوية. انتهى وصوله.",
  selfRevoked: "تم إبطال عضويتك. انتهى وصولك إلى هذه المؤسسة.",
  revokeTitle: "إبطال هذه العضوية؟",
  revokeBody: (name) =>
    `يفقد \u2068${name}\u2069 الوصول إلى هذه المؤسسة وكل متاجرها الآن. لا يمكن التراجع عن ذلك: لإعادة الوصول، ادعُه مرة أخرى.`,
  revokeSelfBody:
    "ستفقد الوصول إلى هذه المؤسسة وكل متاجرها الآن. لا يمكن التراجع عن ذلك: يجب أن يدعوك المالك أو مدير المؤسسة مرة أخرى.",
  emailRequired: "أدخل البريد الإلكتروني.",
  roleRequired: "اختر دورًا.",
  storesRequired: "اختر متجرًا واحدًا على الأقل.",
  roleChoose: "اختر دورًا",
  roleHelp: {
    owner: "تحكّم كامل في المؤسسة وكل متاجرها، بما في ذلك الفريق والإعدادات.",
    tenant_admin: "يدير المؤسسة: المتاجر والأصناف والفريق والمحاسبة. لا يدير الملّاك.",
    store_manager: "يدير المتاجر المختارة: المبيعات والمخزون والجرد والورديات.",
    store_staff: "يعمل على نقطة البيع في المتاجر المختارة، ولا يدير شيئًا من هنا.",
  },
  accessFirst: (name, more) =>
    more > 0
      ? `\u2068${name}\u2069 و${arStoresWith(more, "آخر", "آخران", "أخرى", "آخر")}`
      : `\u2068${name}\u2069`,
  ownerAllStores: "للمالك دائمًا وصول إلى كل المتاجر.",
  limitedStores: "يمكنك منح المتاجر التي لديك وصول إليها فقط.",
  noStoresToGrant: "ليست لديك متاجر لمنحها.",
  outsideStores: (n) =>
    [
      "لهذا المستخدم أيضًا متجر واحد لا يمكنك منحه. يبقى في الطلب، والقرار للخادم.",
      "لهذا المستخدم أيضًا متجران لا يمكنك منحهما. يبقيان في الطلب، والقرار للخادم.",
      `لهذا المستخدم أيضًا ${n} متاجر لا يمكنك منحها. تبقى في الطلب، والقرار للخادم.`,
      `لهذا المستخدم أيضًا ${n} متجرًا لا يمكنك منحها. تبقى في الطلب، والقرار للخادم.`,
      `لهذا المستخدم أيضًا ${n} متجر لا يمكنك منحها. تبقى في الطلب، والقرار للخادم.`,
    ][arForm(n)],
  unknownRoleKept: "دور غير معروف: يبقى كما هو ما لم تختر دورًا آخر.",
  grantUnchanged: "غيّر الدور أو المتاجر للحفظ.",
  noSelfEdit: "لا يمكنك تغيير دورك أو وصولك إلى المتاجر.",
  ownerOnly: "المالك وحده يمكنه تغيير عضوية مالك.",
  inviteUnclear:
    "لم يصل رد، لذا ربما أُرسلت الدعوة بالفعل. الإرسال مرة أخرى آمن: إنها الدعوة نفسها ولن تُرسل مرتين.",
  removeOutside: "إزالة المتاجر التي لا يمكنك منحها",
  createdEarlier:
    "يوجد الآن متجر بهذا الرمز ولكن بتفاصيل أخرى غير هذه: ربما أنشأته محاولتك السابقة. افتحه من قائمة المتاجر للتحقق.",
  limitedFromAll:
    "لهذا المستخدم وصول إلى كل المتاجر. يمكنك فقط تضييقه إلى المتاجر التي لديك وصول إليها.",
  leaveCodeTitle: "إغلاق رمز الربط؟",
  leaveCodeBody:
    "لن يظهر الرمز مرة أخرى. أدخله في الجهاز الجديد أو اطبعه أولًا. إذا ضاع، ألغه وأصدر رمزًا جديدًا.",
  leaveCode: "إغلاق",
  keepCode: "إبقاء الرمز ظاهرًا",
  cancelCodeTitle: "إلغاء رمز الربط؟",
  reissueTitle: "إلغاء الرمز وإصدار رمز جديد؟",
  codeStore: "المتجر",
  noStoresToIssue: "ليس لديك متاجر لإصدار رمز ربط فيها.",
  storesNotLoaded: "تعذّر تحميل متاجرك.",
  reissueUnfilled:
    "كان نموذج رمز ربط مفتوحًا بالفعل، فلم تُملأ بيانات الرمز الجديد. أصدره من ذلك النموذج أو ابدأ من جديد.",
};

const COPY: Record<Locale, NetworkCopy> = { ar, en };

export function networkCopyFor(locale: Locale): NetworkCopy {
  return COPY[locale];
}

export function useNetworkCopy(): NetworkCopy {
  return networkCopyFor(useLocale());
}
