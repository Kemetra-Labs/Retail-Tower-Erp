import type { categories as ar } from "../ar/categories";
import type { MessagesOf } from "../types";

export const categories: MessagesOf<typeof ar> = {
  // --- List -----------------------------------------------------------------
  "categories.list.scopePrompt": "Choose a tenant to manage its categories.",
  "categories.list.create": "Add category",
  "categories.list.caption": "Categories, ordered by name",
  "categories.list.empty": "This tenant has no categories yet.",
  "categories.list.loadFailed": "Couldn't load the categories.",
  "categories.list.col.name": "Name",
  "categories.list.col.updated": "Last updated",
  "categories.list.col.actions": "Actions",
  "categories.list.rename": "Rename",
  "categories.list.renameLabel": "Rename the category {name}",
  "categories.list.retire": "Retire",
  "categories.list.retireLabel": "Retire the category {name}",

  // --- Form -----------------------------------------------------------------
  "categories.form.createTitle": "Add category",
  "categories.form.renameTitle": "Rename category",
  "categories.form.name": "Name",
  "categories.form.nameHint":
    "Up to {max} characters. A name is not repeated among the tenant's categories.",
  "categories.form.nameRequired": "Enter the category name.",
  "categories.form.nameTooLong": "The category name is longer than allowed.",
  "categories.form.nameTaken": "A category with this name already exists.",
  "categories.form.saveCreate": "Add category",
  "categories.form.saveRename": "Save name",
  "categories.form.retireTitle": "Retire category",
  "categories.form.retireBody":
    "A retired category leaves the category lists and can't be used again. A category that products or offers still use can't be retired.",
  "categories.form.saveRetire": "Retire category",
  "categories.form.inUse":
    "Products or offers still use this category. Move its products to another category and end its offers first.",
  "categories.form.inUseProducts": "Show its products",

  // --- Write outcomes ---------------------------------------------------------
  "categories.write.error.validation": "The server refused the request. Check it and try again.",
  "categories.write.error.session": "Your session ended. Sign in again.",
  "categories.write.error.forbidden": "You don't have permission to change categories.",
  "categories.write.error.rateLimited": "Too many requests. Wait a moment and try again.",
  "categories.write.error.gone": "This category no longer exists. The list was reloaded.",
  "categories.write.error.uncertain":
    "No clear answer came back, and the request may have been carried out. Press the button again; it won't run twice.",
  "categories.write.error.generic": "Couldn't save the category. Try again.",
};
