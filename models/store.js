const { DatabaseSync } = require("node:sqlite")
const path = require("node:path")
const fs = require("node:fs")
const crypto = require("node:crypto")
const { quote } = require("./rates")
const { attachUsers } = require("./users")
const { attachBilling } = require("./billing")
const { attachCustomers } = require("./customers")
const { attachFleet } = require("./fleet")
const { attachReports } = require("./reports")

// Main parcel journey. Indexes 0-2 are the booking and payment steps; 3 onward follow the parcel itself.
const STAGES = ["Booking received", "Awaiting payment", "Ready for collection", "Parcel collected", "Received at sorting centre", "Sorted and dispatched", "In transit", "Received at destination hub", "Out for delivery", "Delivered"]
const COLLECTED = 3, OUT_FOR_DELIVERY = 8
// Problems that pause a parcel until staff resolve them or close the shipment.
const EXCEPTIONS = { attempted: "Delivery attempted", unavailable: "Recipient unavailable", address: "Incorrect address", held: "Held at branch", damage: "Parcel under damage investigation" }
// Final outcomes: the parcel's status becomes this label and it cannot move again.
const OUTCOMES = { returned: "Returned to sender", cancelled: "Cancelled shipment" }
// Which problems and outcomes staff may record at a given point in the journey.
function allowedIssues(p) {
  const i = STAGES.indexOf(p?.status)
  if (i < 0 || i === STAGES.length - 1) return []
  if (i < COLLECTED) return ["cancelled"]
  const before = p.exception ? [] : [...(i === OUT_FOR_DELIVERY ? ["attempted","unavailable","address"] : []), "held", "damage"]
  return [...before, "returned"]
}
const stamp = () => new Date().toISOString()
const code = () => "RX-" + crypto.randomBytes(9).toString("hex").toUpperCase()

function createStore(file = process.env.DB_PATH || path.join(__dirname, "../data/rexido.sqlite")) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS parcels (
      id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL,
      sender_name TEXT NOT NULL, sender_email TEXT NOT NULL, sender_phone TEXT NOT NULL,
      recipient_name TEXT NOT NULL, recipient_phone TEXT NOT NULL,
      pickup TEXT NOT NULL, destination TEXT NOT NULL,
      kg REAL NOT NULL, billable_kg REAL NOT NULL, zone INTEGER NOT NULL,
      amount_cents INTEGER NOT NULL, status TEXT NOT NULL,
      payment_state TEXT NOT NULL DEFAULT 'unpaid',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY, parcel_id INTEGER NOT NULL REFERENCES parcels(id),
      label TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY, parcel_id INTEGER NOT NULL REFERENCES parcels(id),
      reference TEXT NOT NULL UNIQUE, amount_cents INTEGER NOT NULL,
      method TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL,
      verified_at TEXT
    );
    CREATE TABLE IF NOT EXISTS ads (
      id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('promotion','sponsored')),
      title TEXT NOT NULL, description TEXT NOT NULL, url TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS inquiries (
      id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL,
      business TEXT NOT NULL, email TEXT NOT NULL, message TEXT NOT NULL,
      created_at TEXT NOT NULL, resolved INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS staff_sessions (
      token_hash TEXT PRIMARY KEY, expires INTEGER NOT NULL
    );
  `)
  // Columns added after the first release; ALTER existing databases so older data files keep working.
  const parcelColumns = new Set(db.prepare("PRAGMA table_info(parcels)").all().map(c => c.name))
  for (const [name, type] of [["description","TEXT NOT NULL DEFAULT ''"],["length_cm","REAL"],["width_cm","REAL"],["height_cm","REAL"],["collection_date","TEXT"],["exception","TEXT"],["assigned_driver_id","INTEGER"],["customer_id","INTEGER"]])
    if (!parcelColumns.has(name)) db.exec(`ALTER TABLE parcels ADD COLUMN ${name} ${type}`)
  // "Collected" was renamed to match the brief's wording.
  db.prepare("UPDATE parcels SET status=? WHERE status='Collected'").run(STAGES[COLLECTED])
  const run = (sql, ...values) => db.prepare(sql).run(...values)
  const get = (sql, ...values) => db.prepare(sql).get(...values)
  const all = (sql, ...values) => db.prepare(sql).all(...values)
  function tx(fn) {
    db.exec("BEGIN IMMEDIATE")
    try { const v = fn(); db.exec("COMMIT"); return v }
    catch (e) { db.exec("ROLLBACK"); throw e }
  }
  // Proof of delivery: one per delivered parcel. Images are kept in the database (so they are in every backup)
  // and are only ever served to signed-in staff or the parcel's account owner.
  db.exec(`CREATE TABLE IF NOT EXISTS deliveries (
    id INTEGER PRIMARY KEY, parcel_id INTEGER NOT NULL UNIQUE REFERENCES parcels(id),
    received_by TEXT NOT NULL, relationship TEXT NOT NULL,
    recorded_by_id INTEGER, recorded_by TEXT NOT NULL, recorded_at TEXT NOT NULL,
    photo BLOB, photo_type TEXT, signature BLOB, signature_type TEXT
  )`)
  const billing = attachBilling(db, { run, get, all, stamp })
  billing.backfill()
  function addEvent(id, label) { run("INSERT INTO events(parcel_id,label,created_at) VALUES(?,?,?)", id,label,stamp()) }
  function findParcel(ref) {
    if (!/^RX-[A-F0-9]{18}$/.test(String(ref || "").trim().toUpperCase())) return null
    return get("SELECT * FROM parcels WHERE code=?", String(ref).trim().toUpperCase()) || null
  }
  function createParcel(b) {
    return tx(() => {
      const q = quote(b.weight,b.zone), ref = code()
      const d = b.dimensions || {}
      // customerId links the booking to the signed-in customer's account, when there is one.
      const r = run(`INSERT INTO parcels(code,sender_name,sender_email,sender_phone,recipient_name,recipient_phone,pickup,destination,description,length_cm,width_cm,height_cm,collection_date,kg,billable_kg,zone,amount_cents,status,created_at,customer_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ref,b.senderName,b.email,b.phone,b.recipientName,b.recipientPhone,b.pickup,b.destination,b.description||"",d.length??null,d.width??null,d.height??null,b.collectionDate||null,q.kg,q.billableKg,q.zone,q.cents,STAGES[0],stamp(),b.customerId??null)
      addEvent(Number(r.lastInsertRowid),STAGES[0])
      return findParcel(ref)
    })
  }
  function publicParcel(ref) {
    const p = findParcel(ref)
    if (!p) return null
    // Public result intentionally excludes customer names, addresses and contact details.
    const { code, kg, billable_kg, zone, amount_cents, status, payment_state, created_at, exception } = p
    return { code, kg, billable_kg, zone, amount_cents, status, payment_state, created_at, exception,
      receipt: billing.latestReceiptForParcel(p.id) || null,
      delivered_with_proof: !!get("SELECT 1 FROM deliveries WHERE parcel_id=?", p.id),
      events: all("SELECT label,created_at FROM events WHERE parcel_id=? ORDER BY id DESC", p.id) }
  }
  function confirmQuote(ref, zone) {
    return tx(() => {
      const p = findParcel(ref)
      if (!p || p.status !== STAGES[0] || p.payment_state !== "unpaid") throw new Error("This booking cannot be confirmed.")
      const q = quote(p.kg, zone)
      run("UPDATE parcels SET zone=?,billable_kg=?,amount_cents=?,status=? WHERE id=?",q.zone,q.billableKg,q.cents,STAGES[1],p.id)
      addEvent(p.id,"Delivery quote confirmed")
      return billing.issueInvoice(findParcel(ref))
    })
  }
  function submitPayment(ref, reference, mode) {
    return tx(() => {
      const p = findParcel(ref)
      if (!p || p.status !== STAGES[1] || !["unpaid","rejected"].includes(p.payment_state)) throw new Error("Payment is not available for this booking.")
      const demo = mode === "demo"
      if (!demo && mode !== "manual") throw new Error("Payments are disabled.")
      const paymentRef = demo ? "DEMO-" + crypto.randomBytes(10).toString("hex").toUpperCase() : String(reference || "").trim().toUpperCase()
      if (!demo && !/^[A-Z0-9-]{4,80}$/.test(paymentRef)) throw new Error("Enter the transaction reference shown by Orange Money.")
      if (get("SELECT id FROM payments WHERE reference=?",paymentRef)) throw new Error("That reference has already been submitted.")
      const state = demo ? "test_paid" : "submitted"
      run("INSERT INTO payments(parcel_id,reference,amount_cents,method,state,created_at,verified_at) VALUES(?,?,?,?,?,?,?)",
        p.id,paymentRef,p.amount_cents,demo ? "Orange Money test" : "Orange Money DuelaEasy",state,stamp(),demo ? stamp() : null)
      run("UPDATE parcels SET payment_state=?,status=? WHERE id=?", state,demo ? STAGES[2] : STAGES[1],p.id)
      addEvent(p.id,demo ? "Test payment completed (no funds transferred)" : "Payment reference submitted for verification")
      if (demo) billing.issueReceipt(p, get("SELECT * FROM payments WHERE reference=?", paymentRef))
      return state
    })
  }
  function verifyPayment(ref, approved) {
    return tx(() => {
      const p = findParcel(ref)
      if (!p || p.payment_state !== "submitted" || p.status !== STAGES[1]) throw new Error("No pending payment to review.")
      const payment = get("SELECT * FROM payments WHERE parcel_id=? AND state='submitted' ORDER BY id DESC LIMIT 1",p.id)
      if (!payment || payment.amount_cents !== p.amount_cents) throw new Error("Payment record does not match quote.")
      const state = approved ? "verified" : "rejected"
      run("UPDATE payments SET state=?,verified_at=? WHERE id=?",state,stamp(),payment.id)
      run("UPDATE parcels SET payment_state=?,status=? WHERE id=?",state,approved ? STAGES[2] : STAGES[1],p.id)
      addEvent(p.id,approved ? "Orange Money payment verified" : "Payment reference rejected; submit the correct reference")
      if (approved) billing.issueReceipt(p, get("SELECT * FROM payments WHERE id=?", payment.id))
    })
  }
  function nextStage(p) {
    if (!p || STAGES.indexOf(p.status)<2 || p.status === STAGES.at(-1)) return null
    return STAGES[STAGES.indexOf(p.status)+1]
  }
  // A driver's job ends when they hand the parcel in at the sorting centre, or when it is delivered.
  const ENDS_DRIVER_JOB = new Set(["Received at sorting centre", "Delivered"])
  // guard(nextStage, parcel) may throw to refuse the move, e.g. when the signed-in role may not record that stage.
  // Moves a parcel to its next stage. The final step, Delivered, needs proof of delivery (see deliver).
  function advance(ref, mode, guard, pod) {
    const p = findParcel(ref)
    if (p?.exception) throw new Error("Resolve the open issue before moving this parcel on.")
    const next = nextStage(p)
    if (!next ||(p.payment_state !== "verified" && !(mode === "demo" && p.payment_state === "test_paid"))) throw new Error("Confirm the payment before progressing this parcel.")
    if (next === "Delivered" && !pod) throw new Error("Record proof of delivery to mark this parcel delivered.")
    if (pod && next !== "Delivered") throw new Error("This parcel is not out for delivery.")
    guard?.(next, p)
    run("UPDATE parcels SET status=?,assigned_driver_id=? WHERE id=?",next,ENDS_DRIVER_JOB.has(next)?null:p.assigned_driver_id,p.id)
    addEvent(p.id,next)
    return { next, p }
  }
  function progress(ref, mode, guard) { return tx(() => advance(ref, mode, guard).next) }
  const RELATIONSHIPS = { recipient: "Recipient", family: "Family member", colleague: "Colleague or reception", neighbour: "Neighbour", other: "Other" }
  // pod: { receivedBy, relationship, photo: {type,data}|null, signature: {type,data}|null, recordedBy: {id, username} }
  function deliver(ref, mode, pod, guard) {
    const receivedBy = String(pod?.receivedBy ?? "").trim()
    if (receivedBy.length < 2 || receivedBy.length > 100) throw new Error("Enter the name of the person who received the parcel.")
    if (!Object.hasOwn(RELATIONSHIPS, pod.relationship)) throw new Error("Choose who received the parcel.")
    return tx(() => {
      const { p } = advance(ref, mode, guard, pod)
      run("INSERT INTO deliveries(parcel_id,received_by,relationship,recorded_by_id,recorded_by,recorded_at,photo,photo_type,signature,signature_type) VALUES(?,?,?,?,?,?,?,?,?,?)",
        p.id, receivedBy, pod.relationship, pod.recordedBy?.id ?? null, pod.recordedBy?.username ?? "unknown", stamp(),
        pod.photo?.data ?? null, pod.photo?.type ?? null, pod.signature?.data ?? null, pod.signature?.type ?? null)
      addEvent(p.id, "Proof of delivery recorded")
      return { receivedBy, relationship: RELATIONSHIPS[pod.relationship], photo: !!pod.photo, signature: !!pod.signature }
    })
  }
  // Proof-of-delivery details for a parcel, without the image bytes.
  function getDelivery(parcelId) {
    const d = get("SELECT id,parcel_id,received_by,relationship,recorded_by,recorded_at,photo IS NOT NULL AS has_photo,signature IS NOT NULL AS has_signature FROM deliveries WHERE parcel_id=?", parcelId)
    return d ? { ...d, relationship_label: RELATIONSHIPS[d.relationship] || d.relationship } : null
  }
  function getDeliveryImage(parcelId, kind) {
    if (!["photo", "signature"].includes(kind)) return null
    const row = get(`SELECT ${kind} AS data, ${kind}_type AS type FROM deliveries WHERE parcel_id=?`, parcelId)
    return row?.data ? { data: Buffer.from(row.data), type: row.type } : null
  }
  function recordIssue(ref, key, guard) {
    return tx(() => {
      const p = findParcel(ref)
      if (!p) throw new Error("Parcel not found.")
      if (!allowedIssues(p).includes(key)) throw new Error("That update is not available for this parcel at its current stage.")
      guard?.(key, p)
      if (Object.hasOwn(OUTCOMES, key)) run("UPDATE parcels SET status=?,exception=NULL,assigned_driver_id=NULL WHERE id=?", OUTCOMES[key], p.id)
      else run("UPDATE parcels SET exception=? WHERE id=?", key, p.id)
      if (key === "cancelled") billing.voidUnpaidInvoice(p.id)
      addEvent(p.id, OUTCOMES[key] || EXCEPTIONS[key])
      return OUTCOMES[key] || EXCEPTIONS[key]
    })
  }
  function clearIssue(ref, guard) {
    return tx(() => {
      const p = findParcel(ref)
      if (!p?.exception) throw new Error("This parcel has no open issue.")
      guard?.(p)
      run("UPDATE parcels SET exception=NULL WHERE id=?", p.id)
      addEvent(p.id, "Issue resolved: " + EXCEPTIONS[p.exception].toLowerCase())
      return EXCEPTIONS[p.exception]
    })
  }
  // Figures for the operations overview. Test payments are excluded from money totals.
  function summary() {
    const byStatus = all("SELECT status, COUNT(*) AS n FROM parcels GROUP BY status")
    return {
      total: byStatus.reduce((t, r) => t + r.n, 0),
      byStatus: Object.fromEntries(byStatus.map(r => [r.status, r.n])),
      openIssues: get("SELECT COUNT(*) AS n FROM parcels WHERE exception IS NOT NULL").n,
      awaitingVerification: get("SELECT COUNT(*) AS n FROM payments WHERE state='submitted'").n,
      verifiedCents: get("SELECT COALESCE(SUM(amount_cents),0) AS c FROM payments WHERE state='verified'").c,
      openEnquiries: get("SELECT COUNT(*) AS n FROM inquiries WHERE resolved=0").n
    }
  }
  // Active staff who hold the Driver role, for the assignment list.
  function listDrivers() {
    return all("SELECT u.id,u.username,u.full_name FROM staff_users u JOIN staff_roles r ON r.user_id=u.id WHERE u.active=1 AND r.role='driver' ORDER BY u.full_name")
  }
  // Assigns a parcel to a driver, or unassigns it when driverId is empty. Returns the driver (or null).
  function assignDriver(ref, driverId, guard) {
    return tx(() => {
      const p = findParcel(ref)
      if (!p) throw new Error("Parcel not found.")
      if (!STAGES.includes(p.status) || p.status === STAGES.at(-1)) throw new Error("This parcel is closed and cannot be assigned.")
      guard?.(p)
      let driver = null
      if (driverId) {
        driver = listDrivers().find(d => d.id === Number(driverId))
        if (!driver) throw new Error("Choose an active driver.")
      }
      run("UPDATE parcels SET assigned_driver_id=? WHERE id=?", driver ? driver.id : null, p.id)
      return { driver, previous: p.assigned_driver_id }
    })
  }
  // All parcels, or with driverId only those assigned to that driver.
  function listParcels({ driverId } = {}) {
    const rows = driverId
      ? all("SELECT p.*,u.full_name AS driver_name,i.number AS invoice_number,i.status AS invoice_status,EXISTS(SELECT 1 FROM deliveries d WHERE d.parcel_id=p.id) AS has_delivery FROM parcels p LEFT JOIN staff_users u ON u.id=p.assigned_driver_id LEFT JOIN invoices i ON i.parcel_id=p.id WHERE p.assigned_driver_id=? ORDER BY p.collection_date, p.id", Number(driverId))
      : all("SELECT p.*,u.full_name AS driver_name,i.number AS invoice_number,i.status AS invoice_status,EXISTS(SELECT 1 FROM deliveries d WHERE d.parcel_id=p.id) AS has_delivery FROM parcels p LEFT JOIN staff_users u ON u.id=p.assigned_driver_id LEFT JOIN invoices i ON i.parcel_id=p.id ORDER BY p.id DESC LIMIT 150")
    return rows.map(p => ({...p,next:p.exception?null:nextStage(p),issues:allowedIssues(p),latestPayment:get("SELECT * FROM payments WHERE parcel_id=? ORDER BY id DESC LIMIT 1",p.id)}))
  }
  function activeAds() { return all("SELECT id,kind,title,description,url FROM ads WHERE active=1 ORDER BY id DESC LIMIT 12") }
  function listAds() { return all("SELECT * FROM ads ORDER BY id DESC LIMIT 100") }
  function createAd({kind,title,description,url}) {
    if (!["promotion","sponsored"].includes(kind)) throw new Error("Select a valid advertisement type.")
    if (url && !/^https:\/\/[^\s]+$/i.test(url)) throw new Error("Use an HTTPS website address, or leave it blank.")
    if (url) { const parsed=new URL(url); if (parsed.username || parsed.password || parsed.protocol!=="https:") throw new Error("Invalid ad link.") }
    run("INSERT INTO ads(kind,title,description,url,active,created_at) VALUES(?,?,?,?,1,?)",kind,title,description,url,stamp())
  }
  function toggleAd(id) {
    const ad = get("SELECT * FROM ads WHERE id=?", Number(id))
    if (!ad) throw new Error("Advertisement not found.")
    run("UPDATE ads SET active=1-active WHERE id=?", ad.id)
    return { ...ad, active: 1 - ad.active }
  }
  function createInquiry(b) { run("INSERT INTO inquiries(kind,name,business,email,message,created_at) VALUES(?,?,?,?,?,?)",b.kind,b.name,b.business,b.email,b.message,stamp()) }
  function listInquiries() { return all("SELECT * FROM inquiries ORDER BY id DESC LIMIT 150") }
  function resolveInquiry(id) {
    const i = get("SELECT * FROM inquiries WHERE id=?", Number(id))
    if (!i) throw new Error("Enquiry not found.")
    run("UPDATE inquiries SET resolved=1 WHERE id=?", i.id)
    return i
  }
  const users = attachUsers(db, { run, get, all, tx, stamp })
  const customers = attachCustomers(db, { run, get, all, tx, stamp })
  const fleet = attachFleet(db, { run, get, all, tx, stamp })
  const reports = attachReports(db, { get, all }, { EXCEPTIONS, OUTCOMES })
  // Only the read functions are exposed; documents are issued by the parcel and payment steps above.
  const { issueInvoice, issueReceipt, voidUnpaidInvoice, backfill, ...billingQueries } = billing
  return {db,...users,...customers,...fleet,...reports,...billingQueries,createParcel,findParcel,publicParcel,confirmQuote,submitPayment,verifyPayment,progress,recordIssue,clearIssue,deliver,getDelivery,getDeliveryImage,RELATIONSHIPS,summary,listDrivers,assignDriver,listParcels,activeAds,listAds,createAd,toggleAd,createInquiry,listInquiries,resolveInquiry}
}
module.exports = { createStore, STAGES, EXCEPTIONS, OUTCOMES, COLLECTED }
