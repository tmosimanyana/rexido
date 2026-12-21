const crypto = require("node:crypto")
const { hashPassword, verifyPassword, DUMMY_HASH, checkNewPassword } = require("../utilities/passwords")
const { isRole, permissionsFor } = require("./roles")

const SESSION_MS = 8 * 60 * 60 * 1000
const hashToken = t => crypto.createHash("sha256").update(t).digest("hex")

function checkUsername(value) {
  const u = String(value ?? "").trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(u)) throw new Error("Usernames are 3–32 characters: letters, numbers, dots, dashes or underscores.")
  return u
}
function checkRoles(roles) {
  const list = [...new Set((Array.isArray(roles) ? roles : [roles]).filter(r => typeof r === "string" && r))]
  if (!list.length) throw new Error("Choose at least one role.")
  if (!list.every(isRole)) throw new Error("Choose valid roles.")
  return list
}

/* Staff accounts, roles, sessions and the audit log, stored in the same database as parcels. */
function attachUsers(db, { run, get, all, tx, stamp }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_users (
      id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
      must_change_password INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL, last_login_at TEXT
    );
    CREATE TABLE IF NOT EXISTS staff_roles (
      user_id INTEGER NOT NULL REFERENCES staff_users(id), role TEXT NOT NULL,
      PRIMARY KEY (user_id, role)
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY, user_id INTEGER, username TEXT NOT NULL,
      action TEXT NOT NULL, target TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `)
  // Sessions from the old shared-password sign-in have no user; drop them so everyone signs in again.
  if (!db.prepare("PRAGMA table_info(staff_sessions)").all().some(c => c.name === "user_id")) {
    db.exec("DELETE FROM staff_sessions; ALTER TABLE staff_sessions ADD COLUMN user_id INTEGER REFERENCES staff_users(id)")
  }

  const rolesOf = id => all("SELECT role FROM staff_roles WHERE user_id=? ORDER BY role", id).map(r => r.role)
  const withRoles = u => u && { ...u, roles: rolesOf(u.id) }
  const getUser = id => withRoles(get("SELECT * FROM staff_users WHERE id=?", Number(id)))
  const listUsers = () => all("SELECT * FROM staff_users ORDER BY active DESC, username").map(withRoles)
  const countUsers = () => get("SELECT COUNT(*) AS n FROM staff_users").n
  // Unassigns a driver's parcels (returns how many) and frees their allocated vehicle, so managers can reassign them.
  const releaseJobs = id => {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='vehicles'").get()) run("UPDATE vehicles SET driver_id=NULL WHERE driver_id=?", id)
    return Number(run("UPDATE parcels SET assigned_driver_id=NULL WHERE assigned_driver_id=?", id).changes)
  }
  const activeAdmins = () => all("SELECT u.id FROM staff_users u JOIN staff_roles r ON r.user_id=u.id WHERE u.active=1 AND r.role='administrator'").map(r => r.id)

  function createUser({ username, fullName, roles, password, mustChange = true }) {
    const u = checkUsername(username), list = checkRoles(roles)
    const name = String(fullName ?? "").trim()
    if (!name || name.length > 100) throw new Error("Enter the person's full name (up to 100 characters).")
    checkNewPassword(password)
    return tx(() => {
      if (get("SELECT 1 FROM staff_users WHERE username=?", u)) throw new Error("That username is already taken.")
      const id = Number(run("INSERT INTO staff_users(username,full_name,password_hash,must_change_password,created_at) VALUES(?,?,?,?,?)", u, name, hashPassword(password), mustChange ? 1 : 0, stamp()).lastInsertRowid)
      for (const r of list) run("INSERT INTO staff_roles(user_id,role) VALUES(?,?)", id, r)
      return getUser(id)
    })
  }
  function setRoles(id, roles) {
    const list = checkRoles(roles)
    return tx(() => {
      const u = getUser(id)
      if (!u) throw new Error("Staff member not found.")
      if (u.active && u.roles.includes("administrator") && !list.includes("administrator") && activeAdmins().length <= 1)
        throw new Error("At least one active administrator is needed. Give someone else the Administrator role first.")
      run("DELETE FROM staff_roles WHERE user_id=?", u.id)
      for (const r of list) run("INSERT INTO staff_roles(user_id,role) VALUES(?,?)", u.id, r)
      // Someone who is no longer a driver keeps no driver jobs.
      const released = list.includes("driver") ? 0 : releaseJobs(u.id)
      return { before: u.roles, after: list, released }
    })
  }
  function setActive(id, active, actorId) {
    return tx(() => {
      const u = getUser(id)
      if (!u) throw new Error("Staff member not found.")
      if (!active && u.id === Number(actorId)) throw new Error("You cannot deactivate your own account.")
      if (!active && u.roles.includes("administrator") && activeAdmins().length <= 1) throw new Error("At least one active administrator is needed.")
      run("UPDATE staff_users SET active=? WHERE id=?", active ? 1 : 0, u.id)
      let released = 0
      if (!active) { run("DELETE FROM staff_sessions WHERE user_id=?", u.id); released = releaseJobs(u.id) }
      return { ...u, released }
    })
  }
  // Sets a new password. With mustChange (an admin reset) the user must replace it at their next sign-in.
  function setPassword(id, password, mustChange) {
    checkNewPassword(password)
    run("UPDATE staff_users SET password_hash=?,must_change_password=? WHERE id=?", hashPassword(password), mustChange ? 1 : 0, Number(id))
    run("DELETE FROM staff_sessions WHERE user_id=?", Number(id))
  }
  function changeOwnPassword(id, current, next) {
    const u = get("SELECT * FROM staff_users WHERE id=?", Number(id))
    if (!u || !verifyPassword(current, u.password_hash)) throw new Error("Your current password is not correct.")
    if (current === next) throw new Error("Choose a new password that is different from the current one.")
    setPassword(u.id, next, false)
  }
  // Returns the user for a correct, active username and password; otherwise null. Takes similar time either way.
  function verifyLogin(username, password) {
    const u = get("SELECT * FROM staff_users WHERE username=?", String(username ?? "").trim().toLowerCase())
    const ok = verifyPassword(String(password ?? ""), u ? u.password_hash : DUMMY_HASH)
    if (!u || !ok || !u.active) return null
    run("UPDATE staff_users SET last_login_at=? WHERE id=?", stamp(), u.id)
    return getUser(u.id)
  }

  function createSession(userId) {
    const token = crypto.randomBytes(32).toString("hex")
    run("DELETE FROM staff_sessions WHERE expires<?", Date.now())
    run("INSERT INTO staff_sessions(token_hash,expires,user_id) VALUES(?,?,?)", hashToken(token), Date.now() + SESSION_MS, userId)
    return token
  }
  // The signed-in user for a session token, with roles and permissions, or null.
  function sessionUser(token) {
    if (!/^[a-f0-9]{64}$/.test(token || "")) return null
    const row = get("SELECT u.* FROM staff_sessions s JOIN staff_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires>? AND u.active=1", hashToken(token), Date.now())
    if (!row) return null
    const u = withRoles(row)
    return { ...u, perms: permissionsFor(u.roles) }
  }
  function revokeSession(token) { if (token) run("DELETE FROM staff_sessions WHERE token_hash=?", hashToken(token)) }

  function audit(actor, action, target = "", detail = "") {
    run("INSERT INTO audit_log(user_id,username,action,target,detail,created_at) VALUES(?,?,?,?,?,?)",
      actor?.id ?? null, String(actor?.username ?? "unknown").slice(0, 64), action, String(target).slice(0, 120), String(detail).slice(0, 300), stamp())
  }
  const listAudit = (limit = 300) => all("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", limit)

  return { getUser, listUsers, countUsers, createUser, setRoles, setActive, setPassword, changeOwnPassword, verifyLogin, createSession, sessionUser, revokeSession, audit, listAudit }
}

module.exports = { attachUsers, checkUsername }
