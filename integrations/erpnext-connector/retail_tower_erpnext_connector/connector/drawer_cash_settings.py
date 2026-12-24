# Copyright (c) 2026, Retail Tower OS and contributors
# For license information, please see license.txt

"""What the site holds for the drawer cash account map (RTV-111): reads only.

Shared by the Connector Settings form, which refuses a row that could never post, and by the posting leg, which checks
its own row again. The rules are in ``drawer_cash_map``.
"""

from __future__ import annotations

from collections.abc import Iterable

import frappe

from .drawer_cash_map import (
	DrawerAccount,
	DrawerAccountFacts,
	DrawerCashMapError,
	DrawerCompany,
	account_problem,
	parse_drawer_cash_map,
)

ROW_FIELDS = ("reason", "account", "cost_center")


def map_rows() -> list[dict]:
	"""The saved rows, in their order."""
	return frappe.get_all(
		"RT Drawer Cash Account Row",
		filters={"parent": "Connector Settings", "parentfield": "drawer_cash_accounts"},
		fields=list(ROW_FIELDS),
		order_by="idx asc",
	)


def read_company(cash_mode: str | None) -> DrawerCompany | None:
	"""The site's default Company, or None when it has none. ``cash_mode`` is the Mode of Payment mapped to ``cash``."""
	name = frappe.db.get_single_value("Global Defaults", "default_company")
	if not name:
		return None
	facts = frappe.db.get_value("Company", name, ["default_currency", "cost_center"], as_dict=True)
	cash = cash_mode and frappe.db.get_value(
		"Mode of Payment Account", {"parent": cash_mode, "company": name}, "default_account"
	)
	default = facts["cost_center"]
	return DrawerCompany(
		name, facts["default_currency"], cash or None, default if _takes_entries(default, name) else None
	)


def _takes_entries(cost_center: str | None, company: str) -> bool:
	"""An enabled cost centre of the Company that is not a group."""
	filters = {"name": cost_center, "company": company, "is_group": 0, "disabled": 0}
	return bool(cost_center and frappe.db.exists("Cost Center", filters))


def account_facts(row: DrawerAccount, company: str) -> DrawerAccountFacts | None:
	"""None for an account that ``company`` does not have."""
	found = frappe.db.get_value(
		"Account",
		{"name": row.account, "company": company},
		["report_type", "account_type", "account_currency", "is_group", "disabled"],
		as_dict=True,
	)
	if not found:
		return None
	return DrawerAccountFacts(
		report_type=found["report_type"] or "",
		account_type=found["account_type"] or "",
		currency=found["account_currency"] or "",
		is_group=bool(int(found["is_group"] or 0)),
		disabled=bool(int(found["disabled"] or 0)),
		cost_center_ok=not row.cost_center or _takes_entries(row.cost_center, company),
	)


def map_problem(rows: Iterable, cash_mode: str | None) -> str | None:
	"""Why these rows can't be saved, or None."""
	try:
		accounts = parse_drawer_cash_map(rows)
	except DrawerCashMapError as exc:
		return str(exc)
	company = read_company(cash_mode)
	if company is None:
		return "set the site's default Company before the drawer cash accounts"
	problems = (account_problem(a, account_facts(a, company.name), company) for a in accounts.values())
	return next((p for p in problems if p), None)
