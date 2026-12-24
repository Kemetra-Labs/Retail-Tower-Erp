# Copyright (c) 2026, Retail Tower OS and contributors
# For license information, please see license.txt

"""Frappe-backed :class:`~.drawer_cash_flow.DrawerCashPort` (RTV-111).

The ONLY drawer cash module that imports ``frappe``. A thin adapter: every decision lives in the pure
``drawer_cash_flow`` and ``drawer_cash_map``. It writes one native ERPNext Journal Entry through the ORM, as the
``RT Drawer Cash Writer`` service user, so ERPNext's own permission checks apply; it never passes
``ignore_permissions``, never writes the ledger and never edits or cancels a document. Reads go through ``frappe.db``.

Proven by the bench test ``test_drawer_cash_db``.
"""

from __future__ import annotations

import functools
from decimal import Decimal

import frappe

from .. import drawer_cash_settings
from ..drawer_cash_map import DrawerAccount, DrawerAccountFacts, DrawerCompany
from ..drawer_cash_writer import as_drawer_cash_writer
from ..drawer_cash_writer import writer_ready as _writer_ready
from ..schema import index_present
from .drawer_cash_flow import (
	JOURNAL_ENTRY,
	DrawerCashDuplicateProvenance,
	DrawerCashRefused,
	DrawerCashTransient,
	EntryRow,
	ExistingEntry,
)
from .frappe_exceptions import _dup_provenance_exceptions, _transient_exceptions
from .index_guard import DRAWER_CASH_INDEXES

_SAVEPOINT = "rt_drawer_cash_submit"
_LOST_CONNECTION = ((2006,), (2013,))  # MariaDB: server has gone away; lost connection during query
# ERPNext raises these as plain validation errors, so only the text tells a closed period from another refusal.
_CLOSED_MARKERS = (
	"books have been closed",
	"accounting period",
	"fiscal year",
	"add or update entries before",  # the Company's "accounts frozen till" date
)

__all__ = ["FrappeDrawerCashPort"]


def _dec(value) -> Decimal:
	return Decimal(str(value or 0))


def _nothing_decided(exc: BaseException) -> bool:
	"""A lock, a timeout, a deadlock or a lost connection. A lost connection is not in the shared set, and it must
	never refuse a fact for good: MariaDB rolled the entry back, or the next lookup finds it by its key."""
	if isinstance(exc, (*_transient_exceptions(), frappe.db.InterfaceError)):
		return True
	return isinstance(exc, frappe.db.OperationalError) and exc.args[:1] in _LOST_CONNECTION


def _transient_as_typed(method):
	"""A call that fails without deciding anything is ``DrawerCashTransient``, never an escape."""

	@functools.wraps(method)
	def wrapper(self, *args, **kwargs):
		try:
			return method(self, *args, **kwargs)
		except Exception as exc:
			if not _nothing_decided(exc):
				raise
			raise DrawerCashTransient(f"{type(exc).__name__}: {exc}") from exc

	return wrapper


class FrappeDrawerCashPort:
	"""``DrawerCashPort`` over the live site. ``cash_mode`` is the Mode of Payment mapped to the tender ``cash``."""

	def __init__(self, cash_mode: str | None) -> None:
		self._cash_mode = cash_mode

	@_transient_as_typed
	def indexes_ready(self) -> bool:
		return all(index_present(dt, name, cols) for dt, name, cols in DRAWER_CASH_INDEXES)

	@_transient_as_typed
	def writer_ready(self) -> bool:
		return _writer_ready()

	@_transient_as_typed
	def company(self) -> DrawerCompany:
		company = drawer_cash_settings.read_company(self._cash_mode)
		if company is None:
			raise DrawerCashRefused("invalid_shape", "the site has no default Company")
		return company

	@_transient_as_typed
	def amount_precision(self, currency: str) -> int:
		from frappe.model.meta import get_field_precision

		field = frappe.get_meta("Journal Entry Account").get_field("debit_in_account_currency")
		return int(get_field_precision(field, currency=currency))

	@_transient_as_typed
	def map_rows(self) -> list[dict]:
		return drawer_cash_settings.map_rows()

	@_transient_as_typed
	def account_facts(self, row: DrawerAccount, company: str) -> DrawerAccountFacts | None:
		return drawer_cash_settings.account_facts(row, company)

	@_transient_as_typed
	def existing_entries(self, source_system: str, external_id: str) -> list[ExistingEntry]:
		heads = frappe.get_all(
			JOURNAL_ENTRY,
			filters={"rt_source_system": source_system, "rt_external_id": external_id},
			fields=["name", "docstatus", "posting_date"],
			order_by="creation asc",
		)
		return [self._existing(head) for head in heads]

	def _existing(self, head: dict) -> ExistingEntry:
		name, draft = head["name"], int(head["docstatus"]) == 0
		rows = frappe.get_all(
			"Journal Entry Account",
			filters={"parent": name, "parenttype": JOURNAL_ENTRY},
			fields=[
				"account",
				"account_currency",
				"debit_in_account_currency",
				"credit_in_account_currency",
			],
			order_by="idx asc",
		)
		return ExistingEntry(
			name=name,
			docstatus=int(head["docstatus"]),
			posting_date=str(head["posting_date"]),
			rows=tuple(
				EntryRow(
					r["account"],
					r["account_currency"] or "",
					_dec(r["debit_in_account_currency"]) - _dec(r["credit_in_account_currency"]),
				)
				for r in rows
			),
			in_flight=draft and bool(frappe.get_doc(JOURNAL_ENTRY, name).is_locked),
			failure=self._failure_comment(name) if draft else None,
		)

	def _failure_comment(self, name: str) -> str | None:
		return frappe.db.get_value(
			"Comment",
			{
				"reference_doctype": JOURNAL_ENTRY,
				"reference_name": name,
				"content": ["like", "%Action Failed%"],
			},
			"content",
			order_by="creation desc",
		)

	@_transient_as_typed
	def ledger_effect(self, name: str) -> dict[str, Decimal]:
		"""Debit less credit of the entry's live ledger rows, by account."""
		effect: dict[str, Decimal] = {}
		for row in frappe.get_all(
			"GL Entry",
			filters={"voucher_type": JOURNAL_ENTRY, "voucher_no": name, "is_cancelled": 0},
			fields=["account", "debit", "credit"],
		):
			effect[row["account"]] = (
				effect.get(row["account"], Decimal(0)) + _dec(row["debit"]) - _dec(row["credit"])
			)
		return effect

	@_transient_as_typed
	def submit(self, payload: dict) -> str:
		"""Insert and submit the entry as a unit; any failure rolls it back."""
		frappe.db.savepoint(_SAVEPOINT)
		try:
			with as_drawer_cash_writer():
				doc = frappe.get_doc(payload)
				doc.insert()
				doc.submit()
			return doc.name
		except BaseException as exc:
			self._rollback()
			raise self._typed(exc) from exc

	def _rollback(self) -> None:
		try:
			frappe.db.rollback(save_point=_SAVEPOINT)
		except Exception:
			try:
				frappe.db.rollback()  # a deadlock victim loses the savepoint with its transaction
			except Exception as exc:  # the connection is gone, and the transaction with it
				raise DrawerCashTransient(f"the rollback failed: {type(exc).__name__}: {exc}") from exc

	def _typed(self, exc: BaseException) -> BaseException:
		text = f"{type(exc).__name__}: {exc}"
		# A missing right is the site's fault, not the fact's: it waits for the provisioner, as a missing user does.
		if _nothing_decided(exc) or isinstance(exc, frappe.PermissionError):
			return DrawerCashTransient(text)
		if isinstance(exc, _dup_provenance_exceptions()):
			return DrawerCashDuplicateProvenance(text)
		if isinstance(exc, Exception):
			closed = any(marker in text.lower() for marker in _CLOSED_MARKERS)
			return DrawerCashRefused("closed_period" if closed else "erpnext_refused", text)
		return exc

	@_transient_as_typed
	def commit(self) -> None:
		frappe.db.commit()
