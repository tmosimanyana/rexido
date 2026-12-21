/*
  Staff roles from the website brief (section 4) and what each may do.
  A person can hold several roles; their permissions are the union.
  Features the site does not have yet (fleet records, invoices, branch reports) get their
  permissions when they are built.
*/
const PERMISSIONS = {
  "parcels.view": "See all parcel bookings",
  "parcels.view_assigned": "See parcels assigned to them",
  "assignments.manage": "Assign parcels to drivers",
  "reports.view": "See the operations overview",
  "quotes.confirm": "Confirm delivery zone and price",
  "payments.verify": "Verify or reject payments",
  "invoices.view": "See invoices, receipts and outstanding balances",
  "stage.collect": "Mark parcels collected",
  "stage.sort": "Record sorting centre and hub scans",
  "stage.transit": "Mark parcels in transit",
  "stage.deliver": "Mark parcels out for delivery and delivered",
  "issues.delivery": "Record failed delivery reasons",
  "issues.hold": "Hold parcels at a branch",
  "issues.damage": "Open a damage investigation",
  "issues.clear": "Mark parcel issues resolved",
  "shipments.close": "Return to sender or cancel shipments",
  "enquiries.view": "Read customer enquiries and complaints",
  "enquiries.resolve": "Mark enquiries reviewed",
  "ads.manage": "Publish and hide advertisements",
  "fleet.view": "See vehicles, fleet records and fleet warnings",
  "fleet.manage": "Add vehicles, allocate drivers and keep fleet records",
  "fleet.report": "Log fuel, odometer readings and issues for their own vehicle",
  "customers.view": "Find customer accounts and see their details and shipments",
  "customers.manage": "Reset a customer's password, change their email, link their bookings and deactivate accounts",
  "users.manage": "Create staff accounts and assign roles",
  "audit.view": "Read the audit log"
}

const STAGE_WORK = ["stage.collect", "stage.sort", "stage.transit", "stage.deliver"]
const ALL_ISSUES = ["issues.delivery", "issues.hold", "issues.damage", "issues.clear", "shipments.close"]

const ROLES = {
  director: { label: "Director", description: "Company-wide overview, financial summaries, reports and oversight.",
    perms: ["parcels.view", "reports.view", "invoices.view", "fleet.view", "customers.view", "enquiries.view", "audit.view"] },
  administrator: { label: "Administrator", description: "Staff accounts, permissions, website content and the audit log.",
    perms: ["parcels.view", "enquiries.view", "enquiries.resolve", "ads.manage", "users.manage", "audit.view"] },
  operations_manager: { label: "Operations Manager", description: "Courier operations, routes and service performance.",
    perms: ["parcels.view", "reports.view", "invoices.view", "fleet.view", "fleet.manage", "customers.view", "customers.manage", "quotes.confirm", "assignments.manage", ...STAGE_WORK, ...ALL_ISSUES, "enquiries.view"] },
  branch_manager: { label: "Branch Manager", description: "Branch bookings, parcel records and local customer issues.",
    perms: ["parcels.view", "reports.view", "invoices.view", "customers.view", "quotes.confirm", "assignments.manage", ...STAGE_WORK, ...ALL_ISSUES, "enquiries.view", "enquiries.resolve"] },
  sorting_manager: { label: "Sorting Centre Manager", description: "Inbound scans, sorting, dispatch and exception handling.",
    perms: ["parcels.view", "stage.sort", "stage.transit", "issues.hold", "issues.damage", "issues.clear"] },
  finance: { label: "Finance Department", description: "Invoices, receipts, payment verification, balances and reconciliation.",
    perms: ["parcels.view", "reports.view", "payments.verify", "invoices.view", "fleet.view"] },
  customer_service: { label: "Customer Service", description: "Customer enquiries, complaints, claims and shipment assistance.",
    perms: ["parcels.view", "invoices.view", "customers.view", "customers.manage", "enquiries.view", "enquiries.resolve", "issues.damage"] },
  transport_manager: { label: "Transport Manager", description: "Vehicles, drivers, driver allocation and movement between hubs.",
    perms: ["parcels.view", "assignments.manage", "stage.transit", "fleet.view", "fleet.manage"] },
  driver: { label: "Driver", description: "Their assigned collections and deliveries, status updates and failed delivery reasons.",
    perms: ["parcels.view_assigned", "fleet.report", "stage.collect", "stage.transit", "stage.deliver", "issues.delivery"] },
  warehouse: { label: "Warehouse Staff", description: "Receiving, scanning, sorting and storage.",
    perms: ["parcels.view", "stage.sort", "issues.hold", "issues.damage"] }
}

// The permission needed to move a parcel INTO each stage of the journey.
const STAGE_PERMISSION = {
  "Parcel collected": "stage.collect",
  "Received at sorting centre": "stage.sort",
  "Sorted and dispatched": "stage.sort",
  "In transit": "stage.transit",
  "Received at destination hub": "stage.sort",
  "Out for delivery": "stage.deliver",
  "Delivered": "stage.deliver"
}
const ISSUE_PERMISSION = {
  attempted: "issues.delivery", unavailable: "issues.delivery", address: "issues.delivery",
  held: "issues.hold", damage: "issues.damage",
  returned: "shipments.close", cancelled: "shipments.close"
}

function permissionsFor(roles) {
  const set = new Set()
  for (const r of roles) for (const p of ROLES[r]?.perms || []) set.add(p)
  return set
}
const isRole = r => Object.hasOwn(ROLES, r)

module.exports = { PERMISSIONS, ROLES, STAGE_PERMISSION, ISSUE_PERMISSION, permissionsFor, isRole }
