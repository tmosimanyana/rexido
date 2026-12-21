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
  const profile = b => ({ fullName: field(b.fullName, "Full name", 100), phone: phone(b.phone, "Phone number") })
  const publicCustomer = c => c && { id: c.id, email: c.email, full_name: c.full_name, phone: c.phone, created_at: c.created_at }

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
    if (!c || !ok) return null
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
    run("UPDATE customers SET password_hash=? WHERE id=?", hashPassword(next), c.id)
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
    return publicCustomer(get("SELECT c.* FROM customer_sessions s JOIN customers c ON c.id=s.customer_id WHERE s.token_hash=? AND s.expires>?", hashToken(token), Date.now()))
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

  return { registerCustomer, verifyCustomerLogin, updateCustomerProfile, changeCustomerPassword, createCustomerSession, customerSession, revokeCustomerSession, listAddresses, getAddress, addAddress, deleteAddress, customerParcels, customerParcel }
}

module.exports = { attachCustomers }
