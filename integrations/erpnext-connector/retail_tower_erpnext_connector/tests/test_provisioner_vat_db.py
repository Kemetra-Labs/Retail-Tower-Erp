# Copyright (c) 2026, Retail Tower OS and contributors
# For license information, please see license.txt

"""RT-1688 (W10 I-9a) — the VAT 14% step on a real ERPNext v16 site (bench lane).

The frappe-free tests in ``tests/provisioner/test_vat.py`` prove the plan/diff. This module applies
``site_ops.ensure_vat`` on the bench site and proves:

* the step is idempotent: a second run with the same switch applies nothing, and ``inspect`` reports
  nothing pending;
* the switch is the template's ``disabled`` flag, and it starts off;
* ERPNext's own tax engine, with the created template, keeps the grand total equal to the sum of the
  VAT-inclusive line amounts (the POS total) and splits it into net + 14% VAT, for odd amounts and
  several lines. This is the official-capability proof the posting slice relies on.

Isolation: everything runs inside the test transaction with ``frappe.flags.rt_provisioner_no_commit``
and is rolled back in cleanup. Runs only on a bench (``bench run-tests``); otherwise it skips.
"""

import unittest
from decimal import Decimal

try:
	import frappe
except ImportError:  # the frappe-free unit-test environment
	frappe = None

from retail_tower_erpnext_connector.provisioner import vat

from .test_provisioner_site_ops_db import WIZARD_ARGS

NO_COMMIT = "rt_provisioner_no_commit"
ITEM = "RT1688-VAT-ITEM"


def _connected_site() -> bool:
	return frappe is not None and bool(getattr(getattr(frappe, "local", None), "site", None))


class TestProvisionerVat(unittest.TestCase):
	def setUp(self):
		if not _connected_site():
			self.skipTest("needs a bench site with the app installed (bench run-tests)")
		from retail_tower_erpnext_connector.provisioner import site_ops

		self.ops = site_ops
		if not self.ops.inspect()["setup_complete"]:
			self.ops.setup_wizard(WIZARD_ARGS)  # not undoable: only on a site that is not set up yet
		companies = frappe.get_all("Company", pluck="name")
		if len(companies) != 1:
			self.skipTest("the site does not have exactly one Company")
		self.company = companies[0]
		frappe.flags[NO_COMMIT] = True
		self.addCleanup(self._rollback)

	def _rollback(self):
		frappe.set_user("Administrator")
		frappe.flags.pop(NO_COMMIT, None)
		frappe.db.rollback()
		frappe.clear_cache()

	def _ensure(self, registered):
		return self.ops.ensure_vat({"company": self.company, "registered": registered})

	# --- the step ----------------------------------------------------------------------------------

	def test_the_first_run_applies_and_a_second_run_applies_nothing(self):
		first = self._ensure(False)
		self.assertEqual(first["version"], vat.VERSION)
		self.assertTrue(first["applied"])
		self.assertEqual(self._ensure(False)["applied"], [])
		state = self.ops.inspect()["vat"]
		self.assertEqual(state["pending"], [])
		self.assertFalse(state["registered"])

	def test_the_created_pieces_have_the_planned_shape(self):
		self._ensure(False)
		o = self.ops.observe_vat(self.company)
		self.assertTrue(o.account_is_tax)
		self.assertEqual(o.sales_rows, vat.wanted_sales_rows(o.account))
		self.assertEqual(o.exempt_rows, vat.wanted_exempt_rows(o.account))
		self.assertTrue(o.sales_template_disabled, "the switch must start off")
		root = frappe.db.get_value("Account", o.account, "root_type")
		self.assertEqual(root, "Liability")

	def test_the_switch_turns_on_and_off_and_nothing_else_changes(self):
		self._ensure(False)
		on = self._ensure(True)
		self.assertEqual(on["applied"], [f"enable_sales_template:{vat.SALES_TEMPLATE_TITLE}"])
		self.assertTrue(self.ops.inspect()["vat"]["registered"])
		self.assertEqual(self._ensure(True)["applied"], [])
		off = self._ensure(False)
		self.assertEqual(off["applied"], [f"disable_sales_template:{vat.SALES_TEMPLATE_TITLE}"])

	# --- the official tax engine with this template --------------------------------------------------

	def _item(self):
		if not frappe.db.exists("Item", ITEM):
			frappe.get_doc(
				{
					"doctype": "Item",
					"item_code": ITEM,
					"item_name": ITEM,
					"item_group": frappe.db.get_value("Item Group", {"is_group": 0}),
					"stock_uom": "Nos",
					"is_stock_item": 0,
				}
			).insert(ignore_permissions=True)
		return ITEM

	def _computed_invoice(self, lines):
		"""An unsaved Sales Invoice with the template, totals computed by ERPNext itself."""
		o = self.ops.observe_vat(self.company)
		customer = frappe.db.get_value("Customer", {}, "name")
		if not customer:
			self.skipTest("the site has no Customer")
		doc = frappe.get_doc(
			{
				"doctype": "Sales Invoice",
				"company": self.company,
				"customer": customer,
				"currency": frappe.db.get_value("Company", self.company, "default_currency"),
				"disable_rounded_total": 1,
				"ignore_pricing_rule": 1,
				"taxes_and_charges": o.sales_template,
				"items": [
					{"item_code": self._item(), "qty": qty, "rate": rate, "price_list_rate": rate}
					for qty, rate in lines
				],
				"taxes": [
					{**row, "description": vat.ROW_DESCRIPTION}
					for row in (
						{
							"charge_type": r.charge_type,
							"account_head": r.account_head,
							"rate": r.rate,
							"included_in_print_rate": 1,
						}
						for r in o.sales_rows
					)
				],
			}
		)
		doc.set_missing_values()
		doc.calculate_taxes_and_totals()
		return doc

	def test_included_vat_keeps_the_grand_total_equal_to_the_pos_total(self):
		self._ensure(True)
		cases = [
			[(1, "114.00")],  # 100.00 net + 14.00 VAT
			[(3, "10.49")],
			[(1, "0.01")],
			[(2, "9.99"), (1, "1234.57"), (7, "0.33")],
		]
		for lines in cases:
			with self.subTest(lines=lines):
				pos_total = sum(Decimal(rate) * qty for qty, rate in lines)
				doc = self._computed_invoice(lines)
				grand = Decimal(str(doc.grand_total)).quantize(Decimal("0.01"))
				self.assertEqual(grand, pos_total)
				net = Decimal(str(doc.net_total)).quantize(Decimal("0.01"))
				tax = Decimal(str(doc.total_taxes_and_charges)).quantize(Decimal("0.01"))
				self.assertEqual(net + tax, pos_total)
				expected_tax = (pos_total * 14 / 114).quantize(Decimal("0.01"))
				self.assertLessEqual(abs(tax - expected_tax), Decimal("0.01"))
