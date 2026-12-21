const crypto = require("node:crypto")
const { hashPassword, verifyPassword, DUMMY_HASH, checkNewPassword } = require("../utilities/passwords")
const { field, email, phone } = require("../utilities/security")

/*
  Customer accounts, kept separate from staff accounts.
  Bookings are linked to an account only when made while signed in. Earlier bookings are never
  matched by email address: without email verification, anyone could register someone else's
  address and see their parcels.
*/
const SESSION_MS = 14 * 24 * 60 * 60 * 1000
const MAX_ADDRESSES = 50
const hashToken = t => crypto.createHash("sha256").update(t).digest("hex")

function attachCustomers(db, { run, get, all, tx, stamp }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, full_name TEXT NOT NULL, phone TEXT NOT NULL,
      password_hash TEXT NOT NULL, created_at TEXT NOT NULL, last_login_at TEXT
    );
    CREATE TABLE IF NOT EXISTS customer_sessions (
      token_hash TEXT PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id), expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS customer_addresses (
      id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id),
      label TEXT NOT NULL, contact_name TEXT NOT NULL, contact_phone TEXT NOT NULL, address TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `)
  // Columns added after the first release.
  const customerColumns = new Set(db.prepare("PRAGMA table_info(customers)").all().map(c => c.name))
  for (const [name, type] of [["must_change_password", "INTEGER NOT NULL DEFAULT 0"], ["active", "INTEGER NOT NULL DEFAULT 1"]])
    if (!customerColumns.has(name)) db.exec(`ALTER TABLE customers ADD COLUMN ${name} ${type}`)

  const profile = b => ({ fullName: field(b.fullName, "Full name", 100), phone: phone(b.phone, "Phone number") })
  const publicCustomer = c => c && { id: c.id, email: c.email, full_name: c.full_name, phone: c.phone, created_at: c.created_at, must_change_password: !!c.must_change_password }

  function registerCustomer(b) {
    const e = email(b.email).toLowerCase(), p = profile(b)
    checkNewPassword(b.password)
    if (b.password !== b.confirmPassword) throw new Error("The passwords do not match.")
    return tx(() => {
      if (get("SELECT 1 FROM customers WHERE email=?", e)) throw new Error("An account with this email already exists. Sign in instead.")
      const id = Number(run("INSERT INTO customers(email,full_name,phone,password_hash,created_at) VALUES(?,?,?,?,?)", e, p.fullName, p.phone, hashPassword(b.password), stamp()).lastInsertRowid)
      return publicCustomer(get("SELECT * FROM customers WHERE id=?", id))
    })
  }
  // The customer for a correct email and password, or null. Takes similar time whether or not the email exists.
  function verifyCustomerLogin(emailAddress, password) {
    const c = get("SELECT * FROM customers WHERE email=?", String(emailAddress ?? "").trim().toLowerCase())
    const ok = verifyPassword(String(password ?? ""), c ? c.password_hash : DUMMY_HASH)
    if (!c || !ok || !c.active) return null
    run("UPDATE customers SET last_login_at=? WHERE id=?", stamp(), c.id)
    return publicCustomer(c)
  }
  function updateCustomerProfile(id, b) {
    const p = profile(b)
    run("UPDATE customers SET full_name=?,phone=? WHERE id=?", p.fullName, p.phone, Number(id))
  }
  // Changing the password signs the customer out everywhere; the caller starts a new session.
  function changeCustomerPassword(id, current, next, confirm) {
    const c = get("SELECT * FROM customers WHERE id=?", Number(id))
    if (!c || !verifyPassword(String(current ?? ""), c.password_hash)) throw new Error("Your current password is not correct.")
    checkNewPassword(next)
    if (next !== confirm) throw new Error("The new passwords do not match.")
    if (next === current) throw new Error("Choose a new password that is different from the current one.")
    run("UPDATE customers SET password_hash=?,must_change_password=0 WHERE id=?", hashPassword(next), c.id)
    run("DELETE FROM customer_sessions WHERE customer_id=?", c.id)
  }

  function createCustomerSession(customerId) {
    const token = crypto.randomBytes(32).toString("hex")
    run("DELETE FROM customer_sessions WHERE expires<?", Date.now())
    run("INSERT INTO customer_sessions(token_hash,customer_id,expires) VALUES(?,?,?)", hashToken(token), customerId, Date.now() + SESSION_MS)
    return token
  }
  function customerSession(token) {
    if (!/^[a-f0-9]{64}$/.test(token || "")) return null
    return publicCustomer(get("SELECT c.* FROM customer_sessions s JOIN customers c ON c.id=s.customer_id WHERE s.token_hash=? AND s.expires>? AND c.active=1", hashToken(token), Date.now())) || null
  }
  function revokeCustomerSession(token) { if (token) run("DELETE FROM customer_sessions WHERE token_hash=?", hashToken(token)) }

  const listAddresses = customerId => all("SELECT * FROM customer_addresses WHERE customer_id=? ORDER BY label, id", Number(customerId))
  const getAddress = (customerId, id) => get("SELECT * FROM customer_addresses WHERE customer_id=? AND id=?", Number(customerId), Number(id)) || null
  function addAddress(customerId, b) {
    const a = {
      label: field(b.label, "Address name", 60),
      contactName: field(b.contactName, "Contact name", 100),
      contactPhone: phone(b.contactPhone, "Contact phone"),
      address: field(b.address, "Address", 300)
    }
    return tx(() => {
      if (get("SELECT COUNT(*) AS n FROM customer_addresses WHERE customer_id=?", Number(customerId)).n >= MAX_ADDRESSES) throw new Error("You can save up to " + MAX_ADDRESSES + " addresses. Delete one first.")
      // Saving the same address twice keeps one copy.
      const same = get("SELECT id FROM customer_addresses WHERE customer_id=? AND contact_name=? AND contact_phone=? AND address=?", Number(customerId), a.contactName, a.contactPhone, a.address)
      if (same) return same.id
      return Number(run("INSERT INTO customer_addresses(customer_id,label,contact_name,contact_phone,address,created_at) VALUES(?,?,?,?,?,?)", Number(customerId), a.label, a.contactName, a.contactPhone, a.address, stamp()).lastInsertRowid)
    })
  }
  function deleteAddress(customerId, id) {
    if (!Number(run("DELETE FROM customer_addresses WHERE customer_id=? AND id=?", Number(customerId), Number(id)).changes)) throw new Error("Address not found.")
  }

  // The customer's own parcels, newest first, with their invoice and latest receipt.
  function customerParcels(customerId) {
    return all(`SELECT p.*, i.number AS invoice_number, i.status AS invoice_status,
        (SELECT r.number FROM receipts r WHERE r.invoice_id=i.id ORDER BY r.id DESC LIMIT 1) AS receipt_number,
        EXISTS(SELECT 1 FROM deliveries d WHERE d.parcel_id=p.id) AS has_delivery
      FROM parcels p LEFT JOIN invoices i ON i.parcel_id=p.id WHERE p.customer_id=? ORDER BY p.id DESC LIMIT 200`, Number(customerId))
  }
  const customerParcel = (customerId, code) => get("SELECT * FROM parcels WHERE customer_id=? AND code=?", Number(customerId), String(code || "").trim().toUpperCase()) || null

  /* Customer Service tools. Staff never see password hashes or session data. */
  const STAFF_SELECT = `SELECT c.id,c.email,c.full_name,c.phone,c.created_at,c.last_login_at,c.active,c.must_change_password,
      (SELECT COUNT(*) FROM parcels p WHERE p.customer_id=c.id) AS parcels FROM customers c`
  // Finds customers by name, email, phone number or a tracking number. Returns matches and,
  // for a tracking number of a guest booking, that booking.
  function searchCustomers(query) {
    const q = String(query ?? "").trim().slice(0, 100)
    if (q.length < 2) return { customers: [], guestParcel: null }
    const code = q.toUpperCase()
    if (/^RX-[A-F0-9]{18}$/.test(code)) {
      const p = get("SELECT id,code,customer_id,sender_name,sender_email,status,created_at FROM parcels WHERE code=?", code)
      if (!p) return { customers: [], guestParcel: null }
      return p.customer_id ? { customers: all(STAFF_SELECT + " WHERE c.id=?", p.customer_id), guestParcel: null } : { customers: [], guestParcel: p }
    }
    const like = "%" + q.toLowerCase().replace(/[\\%_]/g, m => "\\" + m) + "%"
    const digits = q.replace(/\D/g, "")
    // Phone numbers are matched on their last 8 digits, so "+267 71 234 567" finds "71234567".
    const phoneLike = digits.length >= 4 ? "%" + digits.slice(-8) + "%" : null
    return {
      customers: all(STAFF_SELECT + ` WHERE lower(c.email) LIKE ? ESCAPE '\\' OR lower(c.full_name) LIKE ? ESCAPE '\\'
        OR (? IS NOT NULL AND replace(replace(replace(replace(c.phone,' ',''),'+',''),'-',''),'(','') LIKE ?) ORDER BY c.full_name LIMIT 50`, like, like, phoneLike, phoneLike),
      guestParcel: null
    }
  }
  const getCustomerForStaff = id => get(STAFF_SELECT + " WHERE c.id=?", Number(id)) || null
  // Guest bookings made with this customer's email address that are not linked to any account.
  const unlinkedBookings = customer => all("SELECT id,code,sender_name,status,amount_cents,created_at FROM parcels WHERE customer_id IS NULL AND lower(sender_email)=? ORDER BY id DESC LIMIT 100", customer.email.toLowerCase())
  function requireCustomer(id) { const c = getCustomerForStaff(id); if (!c) throw new Error("Customer not found."); return c }

  // Sets a temporary password the customer must change, and signs them out everywhere.
  function resetCustomerPassword(id, temporary) {
    const c = requireCustomer(id)
    run("UPDATE customers SET password_hash=?,must_change_password=1 WHERE id=?", hashPassword(temporary), c.id)
    run("DELETE FROM customer_sessions WHERE customer_id=?", c.id)
    return c
  }
  function setCustomerActive(id, active) {
    const c = requireCustomer(id)
    run("UPDATE customers SET active=? WHERE id=?", active ? 1 : 0, c.id)
    if (!active) run("DELETE FROM customer_sessions WHERE customer_id=?", c.id)
    return c
  }
  // Changes the sign-in email (after staff have checked who they are speaking to). Signs them out everywhere.
  function changeCustomerEmail(id, newEmail) {
    const e = email(newEmail).toLowerCase()
    return tx(() => {
      const c = requireCustomer(id)
      if (e === c.email) throw new Error("That is already the customer's email address.")
      if (get("SELECT 1 FROM customers WHERE email=? AND id<>?", e, c.id)) throw new Error("Another account already uses this email address.")
      run("UPDATE customers SET email=? WHERE id=?", e, c.id)
      run("DELETE FROM customer_sessions WHERE customer_id=?", c.id)
      return { before: c.email, after: e }
    })
  }
  // Links a guest booking to the account. Only bookings made with the account's email address qualify.
  function linkBooking(id, code) {
    return tx(() => {
      const c = requireCustomer(id)
      const p = get("SELECT id,code,customer_id,sender_email FROM parcels WHERE code=?", String(code ?? "").trim().toUpperCase())
      if (!p) throw new Error("Booking not found.")
      if (p.customer_id) throw new Error("This booking is already linked to an account.")
      if (String(p.sender_email).toLowerCase() !== c.email.toLowerCase()) throw new Error("Only bookings made with the customer's account email address can be linked.")
      run("UPDATE parcels SET customer_id=? WHERE id=?", c.id, p.id)
      return { customer: c, code: p.code }
    })
  }

  return { searchCustomers, getCustomerForStaff, unlinkedBookings, resetCustomerPassword, setCustomerActive, changeCustomerEmail, linkBooking, registerCustomer, verifyCustomerLogin, updateCustomerProfile, changeCustomerPassword, createCustomerSession, customerSession, revokeCustomerSession, listAddresses, getAddress, addAddress, deleteAddress, customerParcels, customerParcel }
}

module.exports = { attachCustomers }
