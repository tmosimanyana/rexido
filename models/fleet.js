/*
  Fleet records: vehicles, driver allocation, the vehicle log (fuel, service, repair, inspection,
  odometer readings and issues reported by drivers) and driving-licence expiry dates.
  fleetAlerts() lists anything expired or due soon so the Transport Manager can act on it.
*/
const VEHICLE_KINDS = { van: "Van", bakkie: "Bakkie / pickup", truck: "Truck", car: "Car", motorbike: "Motorbike" }
const VEHICLE_STATUS = { active: "Active", maintenance: "In maintenance", retired: "Retired" }
const RECORD_KINDS = { fuel: "Fuel", service: "Service", repair: "Repair", inspection: "Inspection", odometer: "Odometer reading", issue: "Issue reported" }
const DRIVER_RECORD_KINDS = ["fuel", "odometer", "issue"]   // what a driver may log for their own vehicle
const SOON_DAYS = 30, SOON_KM = 500

const str = v => typeof v === "string" ? v.trim() : ""
function date(value, name, { optional = false, notFuture = null } = {}) {
  const v = str(value)
  if (!v) { if (optional) return null; throw new Error(name + " is required.") }
  const d = new Date(v + "T00:00:00Z")
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(d) || d.toISOString().slice(0, 10) !== v) throw new Error("Enter a valid date for " + name.toLowerCase() + ".")
  if (notFuture && v > notFuture) throw new Error(name + " cannot be in the future.")
  return v
}
function whole(value, name, { optional = false, min = 0, max = 2000000 } = {}) {
  const v = str(value).replace(/[\s,]/g, "")
  if (!v) { if (optional) return null; throw new Error(name + " is required.") }
  if (!/^\d{1,7}$/.test(v) || Number(v) < min || Number(v) > max) throw new Error("Enter " + name.toLowerCase() + " as a whole number" + (min ? " of at least " + min : "") + ".")
  return Number(v)
}
function decimal(value, name, { optional = false, max }) {
  const v = str(value).replace(/,/g, "")
  if (!v) { if (optional) return null; throw new Error(name + " is required.") }
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(v) || Number(v) <= 0 || Number(v) > max) throw new Error("Enter a valid amount for " + name.toLowerCase() + ".")
  return Number(v)
}
const toCents = v => v === null ? null : Math.round(v * 100)
const daysBetween = (from, to) => Math.round((new Date(to + "T00:00:00Z") - new Date(from + "T00:00:00Z")) / 86400000)

function attachFleet(db, { run, get, all, tx, stamp }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vehicles (
      id INTEGER PRIMARY KEY, registration TEXT NOT NULL UNIQUE, description TEXT NOT NULL,
      kind TEXT NOT NULL, year INTEGER, status TEXT NOT NULL DEFAULT 'active',
      driver_id INTEGER UNIQUE REFERENCES staff_users(id), odometer_km INTEGER,
      insurance_expiry TEXT, licence_expiry TEXT, service_due_date TEXT, service_due_km INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vehicle_records (
      id INTEGER PRIMARY KEY, vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
      kind TEXT NOT NULL, record_date TEXT NOT NULL, odometer_km INTEGER, litres REAL, cost_cents INTEGER,
      result TEXT, description TEXT NOT NULL DEFAULT '', resolved INTEGER NOT NULL DEFAULT 0,
      recorded_by_id INTEGER, recorded_by TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS driver_licences (
      user_id INTEGER PRIMARY KEY REFERENCES staff_users(id), licence_class TEXT NOT NULL DEFAULT '',
      expiry TEXT NOT NULL, updated_at TEXT NOT NULL
    );
  `)
  const VEHICLE_SELECT = "SELECT v.*, u.full_name AS driver_name FROM vehicles v LEFT JOIN staff_users u ON u.id=v.driver_id"
  const listVehicles = () => all(VEHICLE_SELECT + " ORDER BY v.status='retired', v.registration")
  const getVehicle = id => get(VEHICLE_SELECT + " WHERE v.id=?", Number(id)) || null
  const vehicleForDriver = userId => get(VEHICLE_SELECT + " WHERE v.driver_id=?", Number(userId)) || null

  function vehicleFields(b) {
    const registration = str(b.registration).toUpperCase().replace(/\s+/g, " ")
    if (!/^[A-Z0-9][A-Z0-9 -]{1,14}$/.test(registration)) throw new Error("Enter the registration number, for example B 123 ABC.")
    const description = str(b.description)
    if (!description || description.length > 80) throw new Error("Enter the make and model (up to 80 characters).")
    if (!Object.hasOwn(VEHICLE_KINDS, b.kind)) throw new Error("Choose the vehicle type.")
    if (!Object.hasOwn(VEHICLE_STATUS, b.status || "active")) throw new Error("Choose the vehicle status.")
    return {
      registration, description, kind: b.kind, status: b.status || "active",
      year: whole(b.year, "Year", { optional: true, min: 1950, max: 2100 }),
      insurance_expiry: date(b.insuranceExpiry, "Insurance expiry", { optional: true }),
      licence_expiry: date(b.licenceExpiry, "Licence expiry", { optional: true }),
      service_due_date: date(b.serviceDueDate, "Next service date", { optional: true }),
      service_due_km: whole(b.serviceDueKm, "Next service odometer", { optional: true })
    }
  }
  function addVehicle(b) {
    const v = vehicleFields(b), odometer = whole(b.odometerKm, "Odometer reading", { optional: true })
    return tx(() => {
      if (get("SELECT 1 FROM vehicles WHERE registration=?", v.registration)) throw new Error("A vehicle with this registration already exists.")
      const id = Number(run(`INSERT INTO vehicles(registration,description,kind,year,status,odometer_km,insurance_expiry,licence_expiry,service_due_date,service_due_km,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`, v.registration, v.description, v.kind, v.year, v.status, odometer, v.insurance_expiry, v.licence_expiry, v.service_due_date, v.service_due_km, stamp()).lastInsertRowid)
      return getVehicle(id)
    })
  }
  function updateVehicle(id, b) {
    const v = vehicleFields(b)
    return tx(() => {
      const current = getVehicle(id)
      if (!current) throw new Error("Vehicle not found.")
      if (get("SELECT 1 FROM vehicles WHERE registration=? AND id<>?", v.registration, current.id)) throw new Error("Another vehicle already has this registration.")
      run(`UPDATE vehicles SET registration=?,description=?,kind=?,year=?,status=?,insurance_expiry=?,licence_expiry=?,service_due_date=?,service_due_km=?,
        driver_id=CASE WHEN ?='retired' THEN NULL ELSE driver_id END WHERE id=?`,
        v.registration, v.description, v.kind, v.year, v.status, v.insurance_expiry, v.licence_expiry, v.service_due_date, v.service_due_km, v.status, current.id)
      return getVehicle(current.id)
    })
  }
  // Allocates a vehicle to an active driver (or frees it). A driver has at most one vehicle; allocating moves them.
  function allocateVehicle(id, driverId) {
    return tx(() => {
      const v = getVehicle(id)
      if (!v) throw new Error("Vehicle not found.")
      let driver = null
      if (driverId) {
        if (v.status === "retired") throw new Error("A retired vehicle cannot be allocated.")
        driver = get("SELECT u.id,u.full_name,u.username FROM staff_users u JOIN staff_roles r ON r.user_id=u.id WHERE u.id=? AND u.active=1 AND r.role='driver'", Number(driverId))
        if (!driver) throw new Error("Choose an active driver.")
        run("UPDATE vehicles SET driver_id=NULL WHERE driver_id=? AND id<>?", driver.id, v.id)
      }
      run("UPDATE vehicles SET driver_id=? WHERE id=?", driver ? driver.id : null, v.id)
      return { vehicle: v, driver }
    })
  }
  const releaseVehicle = userId => Number(run("UPDATE vehicles SET driver_id=NULL WHERE driver_id=?", Number(userId)).changes)

  // Adds a log entry. allowedKinds limits what this person may log (drivers: fuel, odometer, issue).
  function addRecord(vehicleId, b, actor, { allowedKinds = Object.keys(RECORD_KINDS), today }) {
    const kind = str(b.kind)
    if (!allowedKinds.includes(kind)) throw new Error("Choose what you are recording.")
    const r = {
      kind, record_date: date(b.recordDate, "Date", { notFuture: today }),
      odometer_km: whole(b.odometerKm, "Odometer reading", { optional: kind !== "odometer" }),
      litres: kind === "fuel" ? decimal(b.litres, "Litres", { max: 1000 }) : null,
      cost_cents: ["fuel", "service", "repair", "inspection"].includes(kind) ? toCents(decimal(b.cost, "Cost", { optional: true, max: 1000000 })) : null,
      result: kind === "inspection" ? (["pass", "fail"].includes(b.result) ? b.result : (() => { throw new Error("Choose whether the inspection passed or failed.") })()) : null,
      description: str(b.description)
    }
    if (r.description.length > 500) throw new Error("Keep the notes under 500 characters.")
    if (["service", "repair", "issue"].includes(kind) && r.description.length < 3) throw new Error("Describe the " + RECORD_KINDS[kind].toLowerCase() + ".")
    return tx(() => {
      const v = getVehicle(vehicleId)
      if (!v) throw new Error("Vehicle not found.")
      if (r.odometer_km !== null && v.odometer_km !== null && r.odometer_km < v.odometer_km)
        throw new Error("The odometer reading cannot be lower than the last reading (" + v.odometer_km.toLocaleString("en-GB") + " km).")
      run(`INSERT INTO vehicle_records(vehicle_id,kind,record_date,odometer_km,litres,cost_cents,result,description,recorded_by_id,recorded_by,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`, v.id, r.kind, r.record_date, r.odometer_km, r.litres, r.cost_cents, r.result, r.description, actor?.id ?? null, actor?.username ?? "unknown", stamp())
      if (r.odometer_km !== null) run("UPDATE vehicles SET odometer_km=? WHERE id=?", r.odometer_km, v.id)
      return { vehicle: v, record: r }
    })
  }
  const listRecords = vehicleId => all("SELECT * FROM vehicle_records WHERE vehicle_id=? ORDER BY record_date DESC, id DESC LIMIT 200", Number(vehicleId))
  function resolveIssue(vehicleId, recordId) {
    if (!Number(run("UPDATE vehicle_records SET resolved=1 WHERE id=? AND vehicle_id=? AND kind='issue' AND resolved=0", Number(recordId), Number(vehicleId)).changes)) throw new Error("Issue not found or already resolved.")
  }
  // Fuel and running costs for one vehicle since a date (YYYY-MM-DD).
  function vehicleCosts(vehicleId, since) {
    return get(`SELECT COALESCE(SUM(CASE WHEN kind='fuel' THEN litres END),0) AS litres,
        COALESCE(SUM(CASE WHEN kind='fuel' THEN cost_cents END),0) AS fuel_cents,
        COALESCE(SUM(CASE WHEN kind<>'fuel' THEN cost_cents END),0) AS other_cents
      FROM vehicle_records WHERE vehicle_id=? AND record_date>=?`, Number(vehicleId), since)
  }

  function setDriverLicence(userId, b) {
    const expiry = date(b.licenceExpiry, "Licence expiry")
    const cls = str(b.licenceClass).toUpperCase()
    if (cls.length > 10) throw new Error("Keep the licence class short, for example B or C1.")
    const driver = get("SELECT u.id FROM staff_users u JOIN staff_roles r ON r.user_id=u.id WHERE u.id=? AND r.role='driver'", Number(userId))
    if (!driver) throw new Error("Choose a driver.")
    run("INSERT INTO driver_licences(user_id,licence_class,expiry,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET licence_class=excluded.licence_class,expiry=excluded.expiry,updated_at=excluded.updated_at", driver.id, cls, expiry, stamp())
  }
  const listDriverLicences = () => all(`SELECT u.id,u.full_name,u.username,l.licence_class,l.expiry, v.registration
    FROM staff_users u JOIN staff_roles r ON r.user_id=u.id AND r.role='driver'
    LEFT JOIN driver_licences l ON l.user_id=u.id LEFT JOIN vehicles v ON v.driver_id=u.id
    WHERE u.active=1 ORDER BY u.full_name`)

  // Everything that is expired, overdue or due soon. level: "overdue" (act now) or "soon".
  function fleetAlerts(today) {
    const alerts = []
    const byDate = (when, text, link) => {
      if (!when) return
      const days = daysBetween(today, when)
      if (days < 0) alerts.push({ level: "overdue", text: text + " expired on " + when, link })
      else if (days <= SOON_DAYS) alerts.push({ level: "soon", text: text + (days === 0 ? " expires today" : " expires in " + days + " day" + (days === 1 ? "" : "s")) + " (" + when + ")", link })
    }
    for (const v of all("SELECT * FROM vehicles WHERE status<>'retired' ORDER BY registration")) {
      const link = "/staff/fleet/" + v.id
      byDate(v.insurance_expiry, v.registration + ": insurance", link)
      byDate(v.licence_expiry, v.registration + ": vehicle licence", link)
      if (v.service_due_date) {
        const days = daysBetween(today, v.service_due_date)
        if (days < 0) alerts.push({ level: "overdue", text: v.registration + ": service was due on " + v.service_due_date, link })
        else if (days <= SOON_DAYS) alerts.push({ level: "soon", text: v.registration + ": service due on " + v.service_due_date, link })
      }
      if (v.service_due_km !== null && v.odometer_km !== null) {
        const left = v.service_due_km - v.odometer_km
        if (left <= 0) alerts.push({ level: "overdue", text: v.registration + ": service was due at " + v.service_due_km.toLocaleString("en-GB") + " km", link })
        else if (left <= SOON_KM) alerts.push({ level: "soon", text: v.registration + ": service due in " + left.toLocaleString("en-GB") + " km", link })
      }
    }
    for (const i of all("SELECT r.*, v.registration FROM vehicle_records r JOIN vehicles v ON v.id=r.vehicle_id WHERE r.kind='issue' AND r.resolved=0 ORDER BY r.id"))
      alerts.push({ level: "overdue", text: i.registration + ": issue reported by " + i.recorded_by + " – " + i.description, link: "/staff/fleet/" + i.vehicle_id })
    for (const d of listDriverLicences()) {
      if (!d.expiry) alerts.push({ level: "soon", text: d.full_name + ": no driving licence expiry on file", link: "/staff/fleet#drivers" })
      else byDate(d.expiry, d.full_name + ": driving licence", "/staff/fleet#drivers")
    }
    return alerts.sort((a, b) => (a.level === b.level ? 0 : a.level === "overdue" ? -1 : 1))
  }

  return { listVehicles, getVehicle, vehicleForDriver, addVehicle, updateVehicle, allocateVehicle, releaseVehicle, addRecord, listRecords, resolveIssue, vehicleCosts, setDriverLicence, listDriverLicences, fleetAlerts }
}

module.exports = { attachFleet, VEHICLE_KINDS, VEHICLE_STATUS, RECORD_KINDS, DRIVER_RECORD_KINDS }
