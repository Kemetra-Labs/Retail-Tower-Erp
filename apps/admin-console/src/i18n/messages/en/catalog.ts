import type { catalog as ar } from "../ar/catalog";
import type { MessagesOf } from "../types";

/**
 * English copy for the catalog product list (RT-765, CAT-C1a). Read-only.
 * Terminology (UX-12): the Retail Item is «الصنف», "Item" in English. The list
 * never claims a total: the contract has none, so the count is what is loaded.
 */
export const catalog: MessagesOf<typeof ar> = {
  // --- Navigation ------------------------------------------------------------
  "catalog.nav.label": "Items",

  // --- List ------------------------------------------------------------------
  "catalog.list.title": "Items",
  "catalog.list.sub": "The items catalogued in {tenant}. Read-only.",
  "catalog.list.storeNote": "Showing the values of {store}, as the server resolves them.",
  "catalog.list.scopePrompt": "Select a tenant to view items.",
  "catalog.list.caption": "Items, by name from A to Z",
  "catalog.list.captionSearch": "Items, exact code matches first, then by name from A to Z",
  "catalog.list.loadingNoun": "items",
  "catalog.list.empty": "There are no active items yet.",
  "catalog.list.emptyHint": "Items appear here once they are in the catalog.",
  "catalog.list.emptyFiltered": "No items match {filters}.",
  "catalog.list.emptyFilteredHint": "Change the filters or clear them.",
  "catalog.list.clearFilters": "Clear filters",
  "catalog.list.partialPage":
    "No matching items in the part checked so far. Choose “Load more” to keep looking.",
  "catalog.list.ended": "End of the items.",
  "catalog.list.unavailable": "These items are not available to you.",
  "catalog.list.unavailableHint": "Choose another tenant or store.",
  "catalog.list.storeStale": "The selected store is no longer available.",
  "catalog.list.storeStaleHint": "Change the store in the scope bar, or choose “All stores”.",
  "catalog.list.filterRejected":
    "The server rejected this search. Check the search text and the category.",
  "catalog.list.loadFailed": "Could not load items.",
  "catalog.list.sessionExpired": "Your session has expired. Sign in again.",
  "catalog.list.inlineError":
    "The rest of the cards could not be loaded. The cards shown are from the last successful load.",
  "catalog.list.retry": "Retry",
  "catalog.list.cursorRejected":
    "The server did not accept the position of the next page. Start again from the first page.",
  "catalog.list.restart": "Start again",
  "catalog.list.loaded": "Loaded items: {count}",
  "catalog.list.loadMore": "Load more",
  "catalog.list.cardMore": "More details",

  // --- Contextual inspector (RT-1707; reads the list row only) ------------------
  "catalog.inspector.open": "Inspect",
  "catalog.inspector.openFor": "Inspect {name}",
  "catalog.inspector.title": "Item preview",
  "catalog.inspector.priceTenant": "Tenant price",
  "catalog.inspector.priceStore": "Price in this store",
  "catalog.inspector.fullPage": "Open the full item page",

  // --- Values ----------------------------------------------------------------
  "catalog.value.noPrice": "No price",
  "catalog.value.noBrand": "No brand",
  "catalog.value.noCategory": "No category",
  "catalog.status.active": "Active",
  "catalog.status.inactive": "Inactive",
  "catalog.status.retired": "Retired",
  "catalog.status.any": "Any status",
  "catalog.status.unknownCode": "Unrecognised status",
  "catalog.availability.yes": "Available",
  "catalog.availability.no": "Not available",
  "catalog.availability.override": "Store-specific",
  "catalog.trackingProfile.title": "Tracking profile",
  "catalog.trackingProfile.loadingNoun": "the tracking profile",
  "catalog.trackingProfile.loadFailed": "The tracking profile could not be loaded.",
  "catalog.trackingProfile.mode": "Tracking type",
  "catalog.trackingProfile.expiryRequired": "Expiry date required",
  "catalog.trackingProfile.locked": "Profile locked",
  "catalog.trackingProfile.yes": "Yes",
  "catalog.trackingProfile.no": "No",
  "catalog.trackingProfile.lockedNote":
    "Once the product has a stock effect or a captured sale line the profile no longer changes. Read only here.",
  "catalog.tracking.none": "None",
  "catalog.tracking.batch": "By batch",
  "catalog.tracking.serial": "By serial number",
  "catalog.tracking.unknownCode": "Unrecognised tracking",

  // --- Filters ---------------------------------------------------------------
  "catalog.filter.label": "Item filters",
  "catalog.filter.q": "Name or code",
  "catalog.filter.qNote":
    "Matches a barcode, SKU or quick-sale code exactly, or part of the name. The text is sent exactly as typed.",
  "catalog.filter.status": "Status",
  "catalog.filter.category": "Category",
  "catalog.filter.categoriesLabel": "Filter by category",
  "catalog.filter.categoryAll": "All categories",
  "catalog.filter.categoryLoading": "Loading…",
  "catalog.filter.categoryStale": "Unavailable category",
  "catalog.filter.categorySelected": "Selected category",
  "catalog.filter.categoriesFailed": "Categories could not be loaded.",
  "catalog.filter.brand": "Brand",
  "catalog.filter.brandAll": "All brands",
  "catalog.filter.brandLoading": "Loading…",
  "catalog.filter.brandStale": "Unavailable brand",
  "catalog.filter.brandSelected": "Selected brand",
  "catalog.filter.brandsFailed": "Brands could not be loaded.",
  "catalog.filter.brandInvalid": "The brand in the link is not valid.",
  "catalog.filter.qTooLong": "Search text can be at most 100 characters.",
  "catalog.filter.categoryInvalid": "The category in the link is not valid.",

  // --- Filter summary (the filtered-empty message) ---------------------------
  "catalog.summary.q": "search “{q}”",
  "catalog.summary.status": "status: {status}",
  "catalog.summary.category": "category: {category}",
  "catalog.summary.brand": "brand: {brand}",
  "catalog.summary.join": ", ",

  // --- Detail (RT-766, CAT-C1b) -----------------------------------------------
  "catalog.detail.back": "Back to items",
  "catalog.detail.scopePrompt": "Select a tenant to view this item.",
  "catalog.detail.sub": "Item in {tenant}. Read-only.",
  "catalog.detail.loadingNoun": "item",
  "catalog.detail.unavailable": "This item is not available to you.",
  "catalog.detail.unavailableHint": "It may not exist, or it may be outside your tenant or stores.",
  "catalog.detail.loadFailed": "Could not load this item.",
  "catalog.detail.sessionExpired": "Your session has expired. Sign in again.",
  "catalog.detail.rateLimited": "Too many requests. Wait a moment, then try again.",
  "catalog.detail.retry": "Retry",
  "catalog.detail.inventoryLink": "View on-hand stock in {store}",

  "catalog.detail.tenant.title": "Tenant values",
  "catalog.detail.field.status": "Status",
  "catalog.detail.field.description": "Description",
  "catalog.detail.field.category": "Category",
  "catalog.detail.field.brand": "Brand",
  "catalog.detail.field.taxCategory": "Tax category",
  "catalog.detail.field.tenantAvailability": "Tenant availability",
  "catalog.detail.field.availability": "Availability",
  "catalog.detail.field.tracking": "Tracking",
  "catalog.detail.field.price": "Price",
  "catalog.detail.field.updatedAt": "Updated",
  "catalog.detail.value.noDescription": "No description",
  "catalog.detail.noPriceNotice": "No price: the POS will not sell this item until a price is set.",

  "catalog.detail.identifiers.title": "Identifiers",
  "catalog.detail.identifiers.caption": "Active identifiers of this item",
  "catalog.detail.identifiers.col.type": "Type",
  "catalog.detail.identifiers.col.value": "Value",
  "catalog.detail.identifiers.col.scope": "Scope",
  "catalog.detail.identifiers.col.source": "Source system",
  "catalog.detail.identifiers.scopeAll": "All stores",
  "catalog.detail.identifiers.empty": "This item has no active identifiers.",
  "catalog.detail.identifierType.barcode": "Barcode",
  "catalog.detail.identifierType.sku": "SKU",
  "catalog.detail.identifierType.plu": "Quick-sale code (PLU)",
  "catalog.detail.identifierType.supplier_code": "Supplier code",
  "catalog.detail.identifierType.external_pos_id": "External POS id",
  "catalog.detail.identifierType.unknownCode": "Unrecognised type",

  "catalog.detail.overrides.title": "Store overrides",
  "catalog.detail.overrides.sub":
    "Each store's own values exactly as stored, next to the tenant value. The value a store actually sells with is resolved by the server: choose a store in the scope bar and open the item list to see it.",
  "catalog.detail.overrides.empty": "No store in your scope has its own values for this item.",
  "catalog.detail.overrides.noValues": "This override sets no value of its own.",
  "catalog.detail.overrides.caption": "Store override for {store}",
  "catalog.detail.overrides.col.setting": "Setting",
  "catalog.detail.overrides.col.store": "Store value",
  "catalog.detail.overrides.col.tenant": "Tenant value",

  // --- Store overrides: set / remove (RT-770, CAT-C2c) ------------------------------
  "catalog.override.change": "Change values for {store}",
  "catalog.override.add": "Set values for {store}",
  "catalog.override.chooseStore":
    "To set a store's own values for this item, choose that store in the scope bar.",
  "catalog.override.saved": "The values for {store} are saved.",
  "catalog.override.removed": "{store} now follows the tenant values for this item.",
  "catalog.override.drawer.title": "Values for {store}",
  "catalog.override.drawer.sub":
    "These values apply in {store} only. The store's price is not changed here.",
  "catalog.override.availability.legend": "Availability in this store",
  "catalog.override.availability.inherit": "Follow the tenant",
  "catalog.override.availability.available": "Available",
  "catalog.override.availability.unavailable": "Not available",
  "catalog.override.availability.tenantHint": "Tenant availability: {value}.",
  "catalog.override.taxCategory": "Tax category in this store",
  "catalog.override.taxCategoryHint":
    "Leave it empty to follow the tenant tax category, {tax}. Up to 50 characters; spaces at the ends are removed.",
  "catalog.override.taxReadOnly":
    "Tax category in this store: {tax}. Only owners and tenant admins can change it.",
  "catalog.override.priceKept": "This store has its own price. It is kept and is not changed here.",
  "catalog.override.save": "Save store values",
  "catalog.override.reloaded":
    "The latest values are loaded. What you chose is kept. Check it, then save again.",
  "catalog.override.retire.title": "Remove the store deviation",
  "catalog.override.retire.sub":
    "{store} then follows the tenant values for availability and tax category.",
  "catalog.override.retire.start": "Remove store deviation",
  "catalog.override.retire.confirmLabel": "Confirm: remove the store deviation",
  "catalog.override.retire.prompt": "Remove the deviation of {store}?",
  "catalog.override.retire.confirm": "Yes, remove",
  "catalog.override.error.taxCategoryTooLong":
    "The tax category can be at most 50 characters. Shorten it, or leave it empty.",
  "catalog.override.error.validation":
    "The server rejected these values. Check the tax category, then try again.",
  "catalog.override.error.taxForbidden":
    "Only owners and tenant admins can change a store's tax category.",
  "catalog.override.error.forbidden": "You do not have permission to change this store's values.",
  "catalog.override.error.notFound":
    "This item, store or store deviation is no longer available to you.",
  "catalog.override.error.conflict":
    "The store deviation is in a state that does not allow this change. Reload and try again.",
  "catalog.override.error.pricePresent":
    "This store has its own price, which is kept. A store price cannot be removed here, so the store deviation stays.",
  "catalog.override.error.stale":
    "The values of this store changed since you opened them. Reload to get the latest version. What you chose is kept.",
  "catalog.override.error.staleRetire":
    "The values of this store changed since you opened them. Reload to get the latest version, then decide again.",
  "catalog.override.error.retired":
    "This item is retired, so its store values can no longer be changed.",
  "catalog.override.error.empty":
    "Nothing would be left in this store deviation. To make the store follow the tenant values, remove the store deviation instead.",
  "catalog.override.error.emptyAction": "Remove the store deviation instead",

  // RT-767: the shared product picker (active products only, no price).
  "catalog.picker.search": "Search active products",
  "catalog.picker.searchNote":
    "Type part of the name, or an exact barcode, SKU or quick-sale code. The text is sent exactly as typed.",
  "catalog.picker.submit": "Search",
  "catalog.picker.list": "Active products",
  "catalog.picker.loading": "Loading products",
  "catalog.picker.count": "Products shown: {count}",
  "catalog.picker.more": "Only the first products are shown. Refine the search to narrow the list.",
  "catalog.picker.empty": "No active product matches this search.",
  "catalog.picker.emptyAll": "There are no active products.",
  "catalog.picker.sku": "SKU",
  "catalog.picker.barcode": "Barcode",
  "catalog.picker.retry": "Try again",
  "catalog.picker.qTooLong": "Search text can be at most 100 characters.",
  "catalog.picker.error.notFound": "Products cannot be searched from this account or scope.",
  "catalog.picker.error.session": "Your session has ended. Sign in again to search products.",
  "catalog.picker.error.rejected":
    "The server rejected this search. Change the text and try again.",
  "catalog.picker.error.rateLimited":
    "Too many requests in a short time. Wait for the countdown, then try again.",
  "catalog.picker.error.generic": "Products could not be loaded.",
  // --- Edit and retire (RT-768, CAT-C2a) ----------------------------------------
  "catalog.detail.subWriter": "Item in {tenant}.",
  "catalog.detail.edit": "Edit item",
  "catalog.detail.retiredNotice":
    "This item is retired, so it is read-only. Its identifiers stay bound to it.",

  "catalog.edit.title": "Edit {name}",
  "catalog.edit.sub": "Changes apply in {tenant}. Only what you change is saved.",
  "catalog.edit.scopePrompt": "Select a tenant to edit this item.",
  "catalog.edit.back": "Back to item",
  "catalog.edit.loadingNoun": "item",
  "catalog.edit.readOnly": "You can view this item but not edit it.",
  "catalog.edit.readOnlyHint": "Editing items is for owners and tenant admins.",
  "catalog.edit.retired": "This item is retired, so it is read-only.",
  "catalog.edit.retiredHint": "Its identifiers stay bound to it. Retiring cannot be undone here.",
  "catalog.edit.section": "Item details",
  "catalog.edit.save": "Save changes",
  "catalog.edit.noChanges": "There are no changes to save.",
  "catalog.edit.reload": "Reload",
  "catalog.edit.reloaded":
    "The latest version is loaded. What you typed is kept. Check it, then save again.",
  "catalog.edit.reloadFailed": "Could not reload this item. What you typed is kept.",
  // RT-1010: the note beside the edit form. Each step is true of the page today.
  "catalog.edit.after.title": "What happens after you save",
  "catalog.edit.after.changed": "The new values apply to this item across the whole tenant.",
  "catalog.edit.after.stores": "Stores with their own values keep them.",
  "catalog.edit.after.price": "The price is not changed here.",

  "catalog.form.name": "Name",
  "catalog.form.description": "Description",
  "catalog.form.category": "Category",
  "catalog.form.categoryNone": "No category",
  "catalog.form.categoryRetired": "{name} (retired)",
  "catalog.form.categoryUnavailableOption": "{name} (unavailable)",
  "catalog.form.categoriesFailed": "Categories could not be loaded. The current category is kept.",
  "catalog.form.brand": "Brand",
  "catalog.form.brandNone": "No brand",
  "catalog.form.brandUnavailableOption": "{name} (unavailable)",
  "catalog.form.brandsFailed": "Brands could not be loaded. The current brand stays as it is.",
  "catalog.form.taxCategory": "Tax category",
  "catalog.form.taxCategoryHint":
    "A short code, up to 50 characters, for example standard. It is kept as typed, apart from spaces at the ends.",
  "catalog.form.availability": "Available for sale by default",
  "catalog.form.availabilityHint": "A store can still set its own availability.",
  "catalog.form.price": "Price",
  "catalog.form.priceHint": "Prices are not edited here.",
  "catalog.form.error.nameRequired": "Enter the item name.",
  "catalog.form.error.nameTooLong": "The name can be at most 500 characters. Shorten it.",
  "catalog.form.error.descriptionTooLong":
    "The description can be at most 2000 characters. Shorten it.",
  "catalog.form.error.taxCategoryRequired": "Enter the tax category.",
  "catalog.form.error.taxCategoryTooLong":
    "The tax category can be at most 50 characters. Shorten it.",
  "catalog.form.error.categoryUnavailable":
    "This category is no longer available. Choose another category, or no category.",

  "catalog.form.error.brandUnavailable":
    "This brand is no longer available. Choose another brand or leave the item without one.",

  "catalog.write.error.validation":
    "The server rejected these values. Check the name, description and tax category, then try again.",
  "catalog.write.error.session": "Your session has expired. Sign in again.",
  "catalog.write.error.origin":
    "The request was refused because it did not come from this console. Reload the page and try again.",
  "catalog.write.error.forbidden": "You do not have permission to change this item.",
  "catalog.write.error.notFound": "This item is no longer available to you.",
  "catalog.write.error.conflict":
    "The item is in a state that does not allow this change. Reload and try again.",
  "catalog.write.error.stale":
    "This item changed since you opened it. Reload to get the latest version. What you typed is kept.",
  "catalog.write.error.staleRetire":
    "This item changed since you opened it. Reload to get the latest version, then decide again.",
  "catalog.write.error.retired": "This item is retired, so it can no longer be changed.",
  "catalog.write.error.rateLimited": "Too many requests. Wait a moment, then try again.",
  "catalog.write.error.server": "Something went wrong and nothing was saved. Try again.",

  // --- The default price (RTV-124, interim: an organization on the current pricing) ---------
  "catalog.price.start": "Change price",
  "catalog.price.sub": "This is the price in every store. A store with its own price keeps it.",
  "catalog.price.current": "Current price",
  "catalog.price.field": "New price ({currency})",
  "catalog.price.review": "Review change",
  "catalog.price.confirm.title": "Change this price?",
  "catalog.price.confirm.from": "From",
  "catalog.price.confirm.to": "To",
  "catalog.price.confirm.tills":
    "Tills get the new price within about an hour, or as soon as their catalog is refreshed. A till that is offline gets it after it reconnects. Sales made offline, and items already in an open sale, keep the old price.",
  "catalog.price.confirm.record": "The audit log records the change with your name and the time.",
  "catalog.price.confirm.action": "Change price",
  "catalog.price.saved": "Price changed",
  "catalog.price.error.required": "Enter the new price.",
  "catalog.price.error.format": "Enter the price as a number, for example 120.50.",
  "catalog.price.error.positive": "The price must be above zero.",
  "catalog.price.error.precision": "Use at most two decimal places.",
  "catalog.price.error.refused":
    "This price cannot be used. It is zero, too large, or has more decimal places than the currency.",
  "catalog.price.error.rejected":
    "The server did not accept this request, and nothing was saved. Reload the page, then try again.",
  "catalog.price.error.unsure":
    "We could not confirm whether the price changed. The current price shown here is the one saved now.",
  "catalog.price.error.unsureNotRead":
    "We could not confirm whether the price changed. Reload the page and check the current price before you try again.",
  "catalog.price.error.currency":
    "Nothing was saved. A first price can be set here only when your organization already has other prices, all in this currency.",
  "catalog.price.error.movedToPricing":
    "Nothing was saved. Your organization is moving or has moved to the new pricing, so prices are not changed here.",

  "catalog.retire.section": "Retire this item",
  "catalog.retire.sub":
    "Retiring takes the item out of sale. It cannot be undone from the console.",
  "catalog.retire.start": "Retire item",
  "catalog.retire.confirmLabel": "Confirm: retire this item",
  "catalog.retire.prompt": "Retire {name}?",
  "catalog.retire.consequence":
    "Retiring cannot be undone here. The POS stops offering this item. Its barcodes and other identifiers stay bound to it, so they cannot be used for another item.",
  "catalog.retire.confirm": "Yes, retire item",
  "catalog.retire.done": "{name} is retired. It is read-only now.",
  "catalog.retire.reloaded": "The latest version is loaded. Retire again if you still want to.",
  // --- Item identifiers: add and retire (RT-769, CAT-C2b) ---------------------------------
  "catalog.identifier.col.actions": "Actions",
  "catalog.identifier.add.start": "Add identifier",
  "catalog.identifier.add.title": "Add identifier",
  "catalog.identifier.add.submit": "Add identifier",
  "catalog.identifier.field.type": "Type",
  "catalog.identifier.field.scope": "Applies to",
  "catalog.identifier.field.scopeHint":
    "An identifier for one store is recognised only in that store.",
  "catalog.identifier.field.source": "Source system",
  "catalog.identifier.field.sourceHint":
    "The external POS system this id comes from. Up to 100 characters.",
  "catalog.identifier.field.value": "Value",
  "catalog.identifier.field.valueHint":
    "Up to 200 characters. You can scan it. Saved exactly as entered: no spaces removed, no letters or digits converted.",
  "catalog.identifier.warning.arabicDigits":
    "This value has digits other than 0-9 (such as Arabic-Indic digits). Scanners send 0-9, so a scan may not find this item. The value is saved as you entered it.",
  "catalog.identifier.error.valueRequired": "Enter the value.",
  "catalog.identifier.error.valueControl":
    "The value contains an invisible control character (such as a tab). Remove it.",
  "catalog.identifier.error.valueEdgeSpace":
    "The value starts or ends with a space. Remove it: the value is saved exactly as entered.",
  "catalog.identifier.error.valueTooLong": "The value must be at most 200 characters.",
  "catalog.identifier.error.sourceRequired": "Enter the source system.",
  "catalog.identifier.error.sourceControl":
    "The source system contains a character that is not allowed. Remove it.",
  "catalog.identifier.error.sourceTooLong": "The source system must be at most 100 characters.",
  "catalog.identifier.error.aliasConflict": "Already used by another item.",
  "catalog.identifier.error.validation":
    "The server refused this identifier. Check the type, value and scope, then try again.",
  "catalog.identifier.error.notFound":
    "This item, or the chosen store, is no longer available to you.",
  "catalog.identifier.error.retired": "This item is retired, so no identifier can be added to it.",
  "catalog.identifier.error.gone":
    "This identifier is no longer active on this item. The item is read again when you close this panel.",
  "catalog.identifier.retire.title": "Retire identifier",
  "catalog.identifier.retire.consequence":
    "Its value is freed: it can be added again, to this item or another one. Until then, scanning it finds no item.",
  "catalog.identifier.retire.confirm": "Yes, retire identifier",
  "catalog.identifier.retire.start": "Retire",
  "catalog.identifier.retire.rowLabel": "Retire {type} {value}",
  "catalog.identifier.added": "Identifier added.",
  "catalog.identifier.retiredDone": "Identifier retired. Its value is free to use again.",
  // --- RT-1074 stock levels (RT-1064 TH-1 to TH-5) --------------------------
  "catalog.stockLevels.title": "Stock levels",
  "catalog.stockLevels.sub":
    "At the reorder level the item counts as low; at the critical level it counts as critical. A store's own level replaces the tenant level in that store, both values together.",
  "catalog.stockLevels.loadingNoun": "stock levels",
  "catalog.stockLevels.loadFailed": "Stock levels could not be loaded.",
  "catalog.stockLevels.retry": "Reload stock levels",
  "catalog.stockLevels.unavailable": "Stock levels are not available for this item.",
  "catalog.stockLevels.retiredNote":
    "This item is retired, so its stock levels can no longer be changed.",
  "catalog.stockLevels.tenant.heading": "Tenant level",
  "catalog.stockLevels.tenant.none":
    "No tenant level is set. Stores without their own level are not checked for low stock.",
  "catalog.stockLevels.stores.heading": "Store levels",
  "catalog.stockLevels.stores.empty": "No store in your scope has its own level.",
  "catalog.stockLevels.field.reorder": "Reorder level",
  "catalog.stockLevels.field.critical": "Critical level",
  "catalog.stockLevels.field.reorderHint":
    "In the item's stocking unit, for example 12 or 2.5. Up to 4 decimal places.",
  "catalog.stockLevels.field.criticalHint":
    "Optional. Not above the reorder level. Leave it empty for no critical level.",
  "catalog.stockLevels.value.noCritical": "None",
  "catalog.stockLevels.action.setTenant": "Set the tenant level",
  "catalog.stockLevels.action.changeTenant": "Change the tenant level",
  "catalog.stockLevels.action.setStore": "Set a level for {store}",
  "catalog.stockLevels.action.changeStore": "Change the level for {store}",
  "catalog.stockLevels.chooseStore":
    "To set a store's own level, choose that store in the scope bar.",
  "catalog.stockLevels.tenantSaved": "The tenant level is saved.",
  "catalog.stockLevels.tenantRemoved":
    "The tenant level is removed. Stores without their own level are no longer checked for low stock.",
  "catalog.stockLevels.storeSaved": "The level for {store} is saved.",
  "catalog.stockLevels.storeRemoved":
    "The level for {store} is removed. The store now follows the tenant level.",
  "catalog.stockLevels.gone": "This level had already been removed. The levels shown are current.",
  "catalog.stockLevels.drawer.tenantTitle": "Tenant stock level",
  "catalog.stockLevels.drawer.storeTitle": "Stock level for {store}",
  "catalog.stockLevels.drawer.tenantSub": "Applies to every store that has no level of its own.",
  "catalog.stockLevels.drawer.storeSub":
    "Replaces the tenant level in {store}: both values come from here, so an empty critical level means no critical level in this store.",
  "catalog.stockLevels.save": "Save level",
  "catalog.stockLevels.retire.title": "Remove this level",
  "catalog.stockLevels.retire.tenantSub":
    "Stores without their own level will no longer be checked for low stock.",
  "catalog.stockLevels.retire.storeSub": "{store} will follow the tenant level again.",
  "catalog.stockLevels.retire.start": "Remove level",
  "catalog.stockLevels.retire.confirmLabel": "Confirm: remove the stock level",
  "catalog.stockLevels.retire.tenantPrompt": "Remove the tenant stock level?",
  "catalog.stockLevels.retire.storePrompt": "Remove the stock level for {store}?",
  "catalog.stockLevels.retire.confirm": "Yes, remove the level",
  "catalog.stockLevels.error.reorderRequired": "Enter a reorder level.",
  "catalog.stockLevels.error.format": "Enter a number such as 12 or 2.5.",
  "catalog.stockLevels.error.positive": "Enter a number above zero.",
  "catalog.stockLevels.error.precision": "Use at most 4 decimal places.",
  "catalog.stockLevels.error.tooLarge": "This number is too large.",
  "catalog.stockLevels.error.criticalAboveReorder":
    "The critical level cannot be above the reorder level.",
  "catalog.stockLevels.error.validation":
    "The server did not accept these values. Check them and try again.",
  "catalog.stockLevels.error.forbidden": "You do not have permission to change this level.",
  "catalog.stockLevels.error.notFound":
    "This level is no longer available to you. Reload the page.",
  "catalog.stockLevels.error.keyConflict":
    "This save could not be matched to the earlier attempt. Save again.",
  "catalog.stockLevels.error.conflict":
    "This level could not be saved because of a conflict. Reload and try again.",
  "catalog.stockLevels.error.inProgress":
    "Your earlier save is still being processed. Wait a few seconds, then save again.",
  "catalog.stockLevels.error.stale":
    "Someone else changed this level since you opened it. The current values are loaded and your changes are kept. Review them, then save again.",
  "catalog.stockLevels.error.staleRetire":
    "Someone else changed this level since you opened it. The current values are loaded. Review them before removing it.",
  "catalog.stockLevels.error.retired":
    "This item is retired, so its stock levels can no longer be changed.",
  "catalog.stockLevels.error.reloadFailed":
    "The current values could not be loaded. Close this panel and try again.",
};
