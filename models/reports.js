/*
  Management reports for a date range (Botswana dates, inclusive): bookings by zone and status,
  problems recorded, deliveries and delivery time, work per driver, money by month and fleet costs.
  Timestamps are stored in UTC; Botswana is UTC+2 all year (no daylight saving).
*/
const OFFSET = "+2 hours"
const MAX_DAYS = 731
const isDate = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10)
// Start of a Botswana day as a UTC timestamp string, comparable with stored created_at values.
const utcStart = d => new Date(d + "T00:00:00+02:00").toISOString()

// Named ranges for the report page, relative to today's Botswana date.
function presets(today) {
  const [y, m] = today.split("-").map(Number)
  const monthStart = today.slice(0, 8) + "01"
  const lastMonthEnd = addDays(monthStart, -1)
  return {
    month: { label: "This month", from: monthStart, to: today },
    last_month: { label: "Last month", from: lastMonthEnd.slice(0, 8) + "01", to: lastMonthEnd },
    days30: { label: "Last 30 days", from: addDays(today, -29), to: today },
    year: { label: "This year", from: y + "-01-01", to: today }
  }
}

// Reads ?range= or ?from=&to= and returns a checked range (defaults to this month).
function parseRange(query, today) {
  const p = presets(today)
  if (Object.hasOwn(p, query.range)) return { ...p[query.range], key: query.range, error: null }
  const from = typeof query.from === "string" ? query.from.trim() : "", to = typeof query.to === "string" ? query.to.trim() : ""
  if (!from && !to) return { ...p.month, key: "month", error: null }
  let error = null
  if (!isDate(from) || !isDate(to)) error = "Enter both dates, for example 2026-01-31."
  else if (from > to) error = "The start date must be on or before the end date."
  else if ((Date.parse(to) - Date.parse(from)) / 86400000 >= MAX_DAYS) error = "Choose a range of at most two years."
  return error ? { ...p.month, key: "month", error } : { label: from + " to " + to, from, to, key: "", error: null }
}

function attachReports(db, { get, all }, { EXCEPTIONS, OUTCOMES }) {
  const problemLabels = [...Object.values(EXCEPTIONS), ...Object.values(OUTCOMES)]

  function report({ from, to }) {
    const start = utcStart(from), end = utcStart(addDays(to, 1))
    const inRange = "created_at>=? AND created_at<?"

    const bookings = get(`SELECT COUNT(*) AS n, COALESCE(SUM(kg),0) AS kg, COALESCE(SUM(billable_kg),0) AS billable_kg,
      COALESCE(SUM(CASE WHEN status<>? THEN amount_cents END),0) AS value_cents FROM parcels WHERE ${inRange}`, OUTCOMES.cancelled, start, end)
    const byZone = all(`SELECT zone, COUNT(*) AS n, COALESCE(SUM(billable_kg),0) AS billable_kg,
      COALESCE(SUM(CASE WHEN status<>? THEN amount_cents END),0) AS value_cents FROM parcels WHERE ${inRange} GROUP BY zone ORDER BY zone`, OUTCOMES.cancelled, start, end)
    const byStatus = Object.fromEntries(all(`SELECT status, COUNT(*) AS n FROM parcels WHERE ${inRange} GROUP BY status`, start, end).map(r => [r.status, r.n]))
    const openIssues = all(`SELECT exception, COUNT(*) AS n FROM parcels WHERE exception IS NOT NULL AND ${inRange} GROUP BY exception`, start, end)
      .map(r => ({ label: EXCEPTIONS[r.exception] || r.exception, n: r.n }))
    const byDay = all(`SELECT date(created_at,'${OFFSET}') AS day, COUNT(*) AS n FROM parcels WHERE ${inRange} GROUP BY day ORDER BY day`, start, end)

    // Problems and outcomes recorded in the range (an event each time one was recorded).
    const problems = all(`SELECT label, COUNT(*) AS n FROM events WHERE label IN (${problemLabels.map(() => "?").join(",")}) AND ${inRange} GROUP BY label ORDER BY n DESC, label`, ...problemLabels, start, end)

    const deliveries = get(`SELECT COUNT(*) AS n, AVG(julianday(d.recorded_at)-julianday(p.created_at)) AS avg_days
      FROM deliveries d JOIN parcels p ON p.id=d.parcel_id WHERE d.recorded_at>=? AND d.recorded_at<?`, start, end)
    const deliveryTimes = all(`SELECT CASE WHEN days<1 THEN 'Same day' WHEN days<2 THEN 'Next day' WHEN days<4 THEN '2–3 days' WHEN days<8 THEN '4–7 days' ELSE 'More than 7 days' END AS bucket, COUNT(*) AS n
      FROM (SELECT julianday(date(d.recorded_at,'${OFFSET}'))-julianday(date(p.created_at,'${OFFSET}')) AS days FROM deliveries d JOIN parcels p ON p.id=d.parcel_id WHERE d.recorded_at>=? AND d.recorded_at<?)
      GROUP BY bucket`, start, end)

    // Work per staff member: collections (from the audit log) and deliveries (from proof of delivery),
    // plus jobs assigned to each active driver right now.
    const people = new Map()
    const person = (id, name, username) => {
      const key = id ?? "u:" + username
      if (!people.has(key)) people.set(key, { name: name || username, username, collections: 0, deliveries: 0, openJobs: 0 })
      return people.get(key)
    }
    for (const r of all(`SELECT a.user_id, a.username, u.full_name, COUNT(*) AS n FROM audit_log a LEFT JOIN staff_users u ON u.id=a.user_id
      WHERE a.action='Status updated' AND a.detail='Parcel collected' AND a.created_at>=? AND a.created_at<? GROUP BY a.user_id, a.username`, start, end))
      person(r.user_id, r.full_name, r.username).collections = r.n
    for (const r of all(`SELECT d.recorded_by_id AS user_id, d.recorded_by AS username, u.full_name, COUNT(*) AS n FROM deliveries d LEFT JOIN staff_users u ON u.id=d.recorded_by_id
      WHERE d.recorded_at>=? AND d.recorded_at<? GROUP BY d.recorded_by_id, d.recorded_by`, start, end))
      person(r.user_id, r.full_name, r.username).deliveries = r.n
    for (const r of all(`SELECT u.id, u.username, u.full_name, COUNT(p.id) AS n FROM staff_users u JOIN staff_roles s ON s.user_id=u.id AND s.role='driver'
      LEFT JOIN parcels p ON p.assigned_driver_id=u.id WHERE u.active=1 GROUP BY u.id`))
      person(r.id, r.full_name, r.username).openJobs = r.n
    const staffWork = [...people.values()].sort((a, b) => b.deliveries - a.deliveries || b.collections - a.collections || a.name.localeCompare(b.name))

    // Money by month: invoices issued (not void) and real receipts (test receipts excluded).
    const months = new Map()
    const month = m => { if (!months.has(m)) months.set(m, { month: m, invoiced_cents: 0, invoices: 0, received_cents: 0, receipts: 0 }); return months.get(m) }
    for (const r of all(`SELECT strftime('%Y-%m',issued_at,'${OFFSET}') AS m, COUNT(*) AS n, SUM(amount_cents) AS c FROM invoices WHERE status<>'void' AND issued_at>=? AND issued_at<? GROUP BY m`, start, end))
      Object.assign(month(r.m), { invoices: r.n, invoiced_cents: r.c })
    for (const r of all(`SELECT strftime('%Y-%m',issued_at,'${OFFSET}') AS m, COUNT(*) AS n, SUM(amount_cents) AS c FROM receipts WHERE test=0 AND issued_at>=? AND issued_at<? GROUP BY m`, start, end))
      Object.assign(month(r.m), { receipts: r.n, received_cents: r.c })
    const money = [...months.values()].sort((a, b) => a.month.localeCompare(b.month))
    const outstanding = get("SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents),0) AS c FROM invoices WHERE status='unpaid'")

    const fleet = all(`SELECT v.id, v.registration, v.description, COUNT(r.id) AS entries,
        COALESCE(SUM(CASE WHEN r.kind='fuel' THEN r.litres END),0) AS litres,
        COALESCE(SUM(CASE WHEN r.kind='fuel' THEN r.cost_cents END),0) AS fuel_cents,
        COALESCE(SUM(CASE WHEN r.kind<>'fuel' THEN r.cost_cents END),0) AS other_cents
      FROM vehicles v JOIN vehicle_records r ON r.vehicle_id=v.id AND r.record_date>=? AND r.record_date<=?
      GROUP BY v.id ORDER BY v.registration`, from, to)

    return { bookings, byZone, byStatus, openIssues, byDay, problems, deliveries, deliveryTimes, staffWork, money, outstanding, fleet }
  }

  // Parcels booked in the range for a spreadsheet. No names, phone numbers or addresses.
  function reportRows({ from, to }) {
    return all(`SELECT p.code, date(p.created_at,'${OFFSET}') AS booked, p.zone, p.kg, p.billable_kg, p.amount_cents, p.status,
        p.payment_state, p.exception, u.full_name AS driver, i.number AS invoice, i.status AS invoice_status,
        date(d.recorded_at,'${OFFSET}') AS delivered
      FROM parcels p LEFT JOIN staff_users u ON u.id=p.assigned_driver_id LEFT JOIN invoices i ON i.parcel_id=p.id
      LEFT JOIN deliveries d ON d.parcel_id=p.id
      WHERE p.created_at>=? AND p.created_at<? ORDER BY p.created_at, p.id`, utcStart(from), utcStart(addDays(to, 1)))
      .map(r => ({ ...r, exception: r.exception ? EXCEPTIONS[r.exception] || r.exception : "" }))
  }

  return { report, reportRows }
}

// CSV with every cell quoted, and spreadsheet formulas neutralised.
function toCsv(header, rows) {
  const cell = v => {
    let s = v === null || v === undefined ? "" : String(v)
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s
    return '"' + s.replace(/"/g, '""') + '"'
  }
  return [header, ...rows].map(r => r.map(cell).join(",")).join("\r\n") + "\r\n"
}

module.exports = { attachReports, parseRange, presets, toCsv, addDays }
