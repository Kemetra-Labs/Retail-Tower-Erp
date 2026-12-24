/** RTV-115 made-up invoices in the Egyptian Tax Authority's JSON format 1.0. */
export function eInvoiceLine(over: Record<string, unknown> = {}) {
  return {
    description: "زيت زيتون 1 لتر",
    itemType: "GS1",
    itemCode: "6221234567890",
    internalCode: "1001",
    unitType: "EA",
    quantity: 10,
    unitValue: { currencySold: "EGP", amountEGP: 60 },
    salesTotal: 600,
    discount: { rate: 7.5, amount: 45 },
    netTotal: 555,
    itemsDiscount: 0,
    taxableItems: [{ taxType: "T1", amount: 77.7, subType: "V009", rate: 14 }],
    total: 632.7,
    ...over,
  };
}

export function eInvoice(over: Record<string, unknown> = {}) {
  return {
    issuer: { type: "B", id: "123456789", name: "Nile Foods" },
    receiver: { type: "B", id: "987654321", name: "Delta" },
    documentType: "I",
    documentTypeVersion: "1.0",
    dateTimeIssued: "2026-12-20T09:30:00Z",
    internalID: "INV-77",
    invoiceLines: [eInvoiceLine()],
    extraDiscountAmount: 0,
    ...over,
  };
}
