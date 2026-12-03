# Copyright (c) 2026, Retail Tower OS and contributors
# For license information, please see license.txt
"""RT-1692 — a purchase kind this build parses but does not post yet is re-offered, never rejected (no bench).

The goods receipt, the supplier invoice and the supplier payment are posted by their own legs; the glue only
routes them there.

The heartbeat holds the four purchase kinds back, so Backend-Core does not emit them. One that arrives anyway
must not become a terminal outcome: ``post_work_item`` acks ``failed_transient`` (keyed per outcome), touches
no ERPNext document and no Posting Log row, so a later Connector build that posts the kind picks it up.

The harness is the RT-1351 one (``test_concurrency_conflict_glue``).
"""

import pytest

from retail_tower_erpnext_connector.connector.posting import contracts as c
from retail_tower_erpnext_connector.connector.posting.tender import TenderModeMap
from retail_tower_erpnext_connector.connector.posting.uom import (
	PreResolvedWarehouse,
	StoreCustomerMap,
	UomMap,
)

from . import test_concurrency_conflict_glue as harness
from . import test_purchase_contracts as wires

load_glue = harness.load_glue  # the harness's fixture, re-exported by name


@pytest.mark.parametrize("make", [wires.return_wire])
def test_a_purchase_kind_is_deferred_as_failed_transient(load_glue, make):
	world = harness._World()
	glue = load_glue(harness._Frappe(world))
	item = c.PostingWorkItem.from_wire(make())

	outcome = glue.post_work_item(
		item,
		client=harness._Client(world),
		store=harness._Store(world),
		uom_map=UomMap({"each": "Nos"}),
		warehouses=PreResolvedWarehouse({}),
		customers=StoreCustomerMap({}),
		tenders=TenderModeMap({}),
		correlation_id="rt1692-test",
	)

	assert outcome == "failed_transient"
	assert [a["wire"]["outcome"] for a in world.acks] == ["failed_transient"]
	assert world.acks[0]["key"].startswith(
		f"{item.work_item_ref}:failed_transient"
	)  # the per-outcome ack key
	assert "submit" not in world.timeline and world.records == []


@pytest.mark.parametrize("make", [wires.receipt_wire, wires.invoice_wire, wires.payment_wire])
def test_a_goods_receipt_or_invoice_is_routed_to_the_purchase_leg(load_glue, monkeypatch, make):
	world = harness._World()
	glue = load_glue(harness._Frappe(world))
	item = c.PostingWorkItem.from_wire(make())
	routed = []
	monkeypatch.setattr(glue, "_post_purchase", lambda wi, **kw: routed.append(wi.kind) or "posted")

	outcome = glue.post_work_item(
		item,
		client=harness._Client(world),
		store=harness._Store(world),
		uom_map=UomMap({"each": "Nos"}),
		warehouses=PreResolvedWarehouse({}),
		customers=StoreCustomerMap({}),
		tenders=TenderModeMap({}),
		correlation_id="rt1692-test",
	)

	assert (outcome, routed) == ("posted", [item.kind])
	assert world.acks == [] and world.records == []  # the leg acks; the sale replay guard is not consulted
