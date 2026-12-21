/*
  Invoices and receipts, linked to parcels and payments.
  - An invoice is issued when staff confirm a parcel's price. Its amount and wording are stored
    at that moment, so later changes to the parcel or rate card never alter an issued invoice.
  - A receipt is issued when a payment is verified (or a test payment is made in demo mode),
    and marks the invoice paid. Test receipts are labelled and left out of money totals.
  - Cancelling a booking before payment voids its invoice.
  Numbers are sequential and never reused: INV-000001, RCT-000001.
  The hook functions run inside the caller's transaction.
*/
const pad = n => String(n).padStart(6, "0")

function attachBilling(db, { run, get, all, stamp }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE,
      parcel_id INTEGER NOT NULL UNIQUE REFERENCES parcels(id),
      description TEXT NOT NULL, amount_cents INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('unpaid','paid','void')),
      issued_at TEXT NOT NULL, paid_at TEXT, voided_at TEXT
    );
    CREATE TABLE IF NOT EXISTS receipts (
      id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id),
      payment_id INTEGER NOT NULL UNIQUE REFERENCES payments(id),
      amount_cents INTEGER NOT NULL, method TEXT NOT NULL, reference TEXT NOT NULL,
      test INTEGER NOT NULL DEFAULT 0, issued_at TEXT NOT NULL
    );
  `)
  const nextNumber = (table, prefix) => prefix + pad(get(`SELECT COALESCE(MAX(id),0)+1 AS n FROM ${table}`).n)
  const describe = p => `Courier delivery, Zone ${p.zone}, ${p.billable_kg} kg charged (${p.kg} kg actual)`

  function issueInvoice(p, at = stamp()) {
    const existing = get("SELECT * FROM invoices WHERE parcel_id=?", p.id)
    if (existing) return existing
    run("INSERT INTO invoices(number,parcel_id,description,amount_cents,status,issued_at) VALUES(?,?,?,?,'unpaid',?)",
      nextNumber("invoices", "INV-"), p.id, describe(p), p.amount_cents, at)
    return get("SELECT * FROM invoices WHERE parcel_id=?", p.id)
  }
  function issueReceipt(p, payment, at = stamp()) {
    const invoice = issueInvoice(p, at)
    if (get("SELECT 1 FROM receipts WHERE payment_id=?", payment.id)) return
    run("INSERT INTO receipts(number,invoice_id,payment_id,amount_cents,method,reference,test,issued_at) VALUES(?,?,?,?,?,?,?,?)",
      nextNumber("receipts", "RCT-"), invoice.id, payment.id, payment.amount_cents, payment.method, payment.reference, payment.state === "test_paid" ? 1 : 0, at)
    run("UPDATE invoices SET status='paid',paid_at=? WHERE id=?", at, invoice.id)
  }
  function voidUnpaidInvoice(parcelId) {
    run("UPDATE invoices SET status='void',voided_at=? WHERE parcel_id=? AND status='unpaid'", stamp(), parcelId)
  }

  // Parcels priced or paid before invoicing existed get their documents, dated from their history.
  function backfill() {
    const confirmedAt = id => get("SELECT created_at FROM events WHERE parcel_id=? AND label='Delivery quote confirmed' ORDER BY id LIMIT 1", id)?.created_at
    for (const p of all("SELECT p.* FROM parcels p LEFT JOIN invoices i ON i.parcel_id=p.id WHERE i.id IS NULL AND p.status<>'Booking received' AND NOT (p.status='Cancelled shipment' AND p.payment_state='unpaid') ORDER BY p.id"))
      issueInvoice(p, confirmedAt(p.id) || p.created_at)
    for (const pay of all("SELECT pay.* FROM payments pay LEFT JOIN receipts r ON r.payment_id=pay.id WHERE r.id IS NULL AND pay.state IN ('verified','test_paid') ORDER BY pay.id"))
      issueReceipt(get("SELECT * FROM parcels WHERE id=?", pay.parcel_id), pay, pay.verified_at || pay.created_at)
  }

  const INVOICE_SELECT = `SELECT i.*, p.code, p.customer_id, p.status AS parcel_status, p.sender_name, p.sender_email, p.sender_phone,
      p.pickup, p.destination, p.description AS parcel_description, p.collection_date
    FROM invoices i JOIN parcels p ON p.id=i.parcel_id`
  function listInvoices(status) {
    return status
      ? all(INVOICE_SELECT + " WHERE i.status=? ORDER BY i.id DESC LIMIT 300", status)
      : all(INVOICE_SELECT + " ORDER BY i.id DESC LIMIT 300")
  }
  function getInvoice(number) {
    const inv = get(INVOICE_SELECT + " WHERE i.number=?", String(number || "").toUpperCase())
    return inv && { ...inv, receipts: all("SELECT * FROM receipts WHERE invoice_id=? ORDER BY id", inv.id) }
  }
  function getReceipt(number) {
    return get(`SELECT r.*, i.number AS invoice_number, i.description, p.code, p.customer_id, p.sender_name
      FROM receipts r JOIN invoices i ON i.id=r.invoice_id JOIN parcels p ON p.id=i.parcel_id WHERE r.number=?`, String(number || "").toUpperCase())
  }
  const invoiceForParcel = parcelId => get("SELECT * FROM invoices WHERE parcel_id=?", parcelId)
  const latestReceiptForParcel = parcelId => get("SELECT r.* FROM receipts r JOIN invoices i ON i.id=r.invoice_id WHERE i.parcel_id=? ORDER BY r.id DESC LIMIT 1", parcelId)

  // Totals for reconciliation. Test receipts never count as money received.
  function billingSummary() {
    const sum = (sql, ...v) => get(sql, ...v)
    const outstanding = sum("SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents),0) AS c FROM invoices WHERE status='unpaid'")
    const received = sum("SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents),0) AS c FROM receipts WHERE test=0")
    return {
      outstandingCount: outstanding.n, outstandingCents: outstanding.c,
      receivedCount: received.n, receivedCents: received.c,
      testReceipts: sum("SELECT COUNT(*) AS n FROM receipts WHERE test=1").n,
      voidCount: sum("SELECT COUNT(*) AS n FROM invoices WHERE status='void'").n,
      refundsToArrange: all("SELECT i.number, p.code, i.amount_cents FROM invoices i JOIN parcels p ON p.id=i.parcel_id WHERE i.status='paid' AND p.status='Cancelled shipment' AND NOT EXISTS (SELECT 1 FROM receipts r WHERE r.invoice_id=i.id AND r.test=1)")
    }
  }

  return { issueInvoice, issueReceipt, voidUnpaidInvoice, backfill, listInvoices, getInvoice, getReceipt, invoiceForParcel, latestReceiptForParcel, billingSummary }
}

module.exports = { attachBilling }
