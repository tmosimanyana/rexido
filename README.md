# Rexido Couriers (Pty) Ltd

A mobile-first Express/EJS website for Rexido Couriers, based on the structure used in the CSE Motors assignment. It includes an actual parcel rate calculator, booking and tracking database, staff operations, sponsored advertisements and an Orange Money payment workflow.

## 1. Run on Windows (VS Code)

Extract the ZIP into a new project folder, separate from cse340. In the VS Code terminal (PowerShell):

```powershell
node --version
npm install
Copy-Item .env.example .env
notepad .env
```

Use Node.js 24 (or a supported Node version 22.13+ with the built-in `node:sqlite` module). In your new `.env`, set ADMIN_PASSWORD to a strong, unique password of at least 12 characters. On the first start with no staff accounts, it creates the first administrator, username `admin`, who must choose a new password at first sign-in. After that, ADMIN_PASSWORD is not used. Never commit the .env file or share that password.

```text
PORT=5500
NODE_ENV=development
ADMIN_PASSWORD=YOUR_OWN_STRONG_PASSWORD
PAYMENT_MODE=demo
ORANGE_MERCHANT_CODE=
DB_PATH=./data/rexido.sqlite
```

If another assignment is running on port 5500, stop it first with Ctrl+C or set PORT=5501. Save the .env file, then run:

```powershell
npm start
```

Open http://localhost:5500 (or the port you selected). For automatic reload while editing, run `npm run dev` instead.

Run automated tests with:
```powershell
npm test
```

## 2. Project structure

- server.js: entry point and .env settings.
- app.js: Express configuration, static public files, EJS layout, middleware and routing.
- views/layouts/layout.ejs: single HTML5 document wrapper.
- views/partials: head, header, navigation, and footer, just like the CSE Motors project.
- views/account: customer registration, sign-in, shipments, saved addresses, settings, invoices and receipts.
- views: home, about, services, rates calculator (/rates), delivery zones, branches, business accounts, contact, international, careers, FAQs, complaints & claims, policies, booking, tracking, payment, enquiries, and staff views. Content marked "to be confirmed" or "being finalised" is waiting on Rexido's approved details.
- models/company.js: the public address, phone numbers and email, used by the footer, contact and branches pages.
- public/css/styles.css: all external CSS, default mobile styles with one larger-screen media query, plus media="screen" in the head link.
- public/images/rexido-logo.webp and public/images/rexido-hero.webp: the supplied official-style Rexido artwork, preserved without cropping or editing. The hero displays the entire billboard and repeats its advertised phone, WhatsApp, email and location in selectable text. The artwork is promotional and does not independently establish ownership of the illustrated aircraft or van.
- routes, controllers, models: separate request routes, application logic and data access.
- data/rates.json: all 60 half-kilogram rows and three zone rates, transcribed from the provided Rexido Couriers domestic price list without changing values.
- data/rexido.sqlite: generated on first start. It contains booking, customer details, tracking events, payment references, ads, enquiries, staff accounts (passwords stored as scrypt hashes), staff sessions, the audit log, invoices and receipts, proof-of-delivery photos and signatures, and fleet records. Keep it private and backed up.
- utilities: input validation, CSRF protection and simple request limiting.
- tests: end-to-end HTTP and model tests.

The local database uses SQLite through Node so no separate PostgreSQL account is required. To deploy on multiple servers later, migrate to a managed database such as PostgreSQL with a persistent volume/backup plan. Do not publish the SQLite database or the original company documents.

## 3. Customer workflow

1. Open Services & rates. Choose a zone and weight to calculate the price in BWP. Weight is rounded upward to the next 0.5 kg bracket. Standard parcels must be greater than 0 kg and no more than 30 kg.
2. Book a parcel. Enter sender, recipient, collection and delivery information, what is being sent, a preferred collection date (today up to 60 days ahead, Botswana time) and, optionally, the parcel's size in cm. Description, size and date are shown to staff only. A unique random tracking number is immediately created and saved.
3. In the staff dashboard, review the address information, confirm the delivery zone and correct the quote before payment. The source price list does not define zone boundaries, so the selected zone is an estimate and a staff decision is required.
4. Return to the tracking page with the tracking number. The payment button becomes available after the quote is confirmed.
5. Choose Orange Money. In test mode, simulate a payment. No actual funds are moved.
6. Staff advance the parcel one step at a time: Ready for collection, Parcel collected, Received at sorting centre, Sorted and dispatched, In transit, Received at destination hub, Out for delivery, Delivered. Staff can also record a problem that pauses the parcel until marked resolved (delivery attempted, recipient unavailable or incorrect address while out for delivery; held at branch or damage investigation after collection), or close it as Returned to sender (after collection) or Cancelled shipment (before collection; arrange any refund separately). The tracking page shows a milestone list and, for open problems, asks the customer to get in touch. Customers see a real event history from the database, but not names, addresses or contact information.

Keep tracking codes private. They are bearer identifiers for public status and payment references and are deliberately hard to guess. No live GPS positioning is claimed; tracking records staff-entered status events.

## 4. Staff accounts, roles and the audit log

- Each employee has their own username and password. Administrators create accounts at /staff/users; the system generates a temporary password, shown once, that the person must replace at first sign-in. Administrators can change roles, reset passwords and deactivate accounts. The last active administrator cannot be removed or deactivated, and nobody can deactivate themselves.
- The 10 roles from the brief are defined in models/roles.js: Director, Administrator, Operations Manager, Branch Manager, Sorting Centre Manager, Finance Department, Customer Service, Transport Manager, Driver and Warehouse Staff. A person can hold several roles. /staff/roles shows the full permission table. Each parcel step needs a specific permission, for example drivers record collection and delivery but not sorting scans, and only Finance verifies payments.
- The dashboard shows each person only the sections and buttons their roles allow; the server checks the same permissions on every action.
- The audit log (/staff/audit, Director and Administrator) records sign-ins, failed sign-ins, password changes, account and role changes, and every action on parcels, payments, advertisements and enquiries.
- Sign-in allows 10 failed attempts per address per 15 minutes; successful sign-ins do not count. Changing a password, resetting it or deactivating an account ends that person's sessions. Existing shared-password sessions are cleared when upgrading.
- Driver jobs: Operations Managers, Branch Managers and Transport Managers assign a parcel to an active driver from its card on the dashboard. Drivers see only their own jobs ("My jobs"), with the collection or delivery address, the contact's phone number and an "Open in maps" link, and can update only those parcels. A job ends automatically when the parcel reaches the sorting centre, is delivered, or is returned or cancelled; the next leg needs a new assignment. Removing someone's Driver role or deactivating them unassigns their jobs.
- Not built yet: fleet records and branch-level data separation (Branch Managers see every branch's parcels).

## 5. Proof of delivery

- A parcel can only be marked Delivered with proof of delivery. On the dashboard, the last step is a form: the name of the person who received the parcel and who they are (recipient, family member, colleague or reception, neighbour, other), plus an optional signature drawn on screen and an optional photo. Without JavaScript the signature and photo are hidden and the name alone is recorded.
- Photos are shrunk in the browser to a JPEG of at most 1280 px before upload. The server accepts only real JPEG or PNG files (checked by their contents), up to 1.5 MB for a photo and 300 KB for a signature. Only this form, from a signed-in staff member, may be larger than the usual 15 KB.
- Proof of delivery is stored in the database (so it is in every backup) and shown as a printable page to staff with parcel access and to the customer, in My shipments, if they booked while signed in. Images are served only to them and are never cached. The public tracking page only says that proof of delivery was recorded.

## 6. Invoices and receipts

- An invoice (INV-000001, INV-000002, …) is issued automatically when staff confirm a parcel's price. Its amount and wording are fixed at that moment. A receipt (RCT-000001, …) is issued when a payment is verified and marks the invoice paid. Cancelling a booking before payment voids its invoice. Numbers are sequential and never reused.
- Staff with the invoices permission (Director, Finance, Operations Manager, Branch Manager, Customer Service) see /staff/invoices: outstanding and received totals, void invoices, refunds to arrange for shipments cancelled after payment, and every invoice. Invoices and receipts open as printable pages; "Print or save as PDF" uses the browser's print dialog.
- Customers see a "View payment receipt" link on the tracking page once paid. Because anyone with the tracking number can open it, the public receipt shows no names or addresses and only the last 4 characters of the payment reference.
- Test-mode payments produce receipts marked TEST RECEIPT, which are never counted as money received.
- On upgrade, parcels already priced or paid get invoices and receipts dated from their history.
- Not printed until Rexido confirms them: VAT registration and rate, and the company registration number. Invoices show no VAT.

## 7. Customer accounts

- Customers can register at /account/register with name, email, phone and a password (at least 12 characters, scrypt-hashed). Customer accounts and sessions are separate from staff accounts.
- Signed in, the booking form is pre-filled with their details, and they can tick boxes to save the collection and delivery addresses. "My shipments" (/account) lists their parcels with status, price, tracking, payment, the full invoice and receipt, and "Book again". Saved addresses (/account/addresses) have "Send from here" and "Send to here" links that pre-fill the booking form. Settings change name, phone and password; changing the password signs out other devices.
- Only bookings made while signed in are linked to an account. Earlier bookings are never matched by email address, because without email verification anyone could register someone else's address and see their parcels.
- Customers can open only their own invoices, receipts, addresses and previous bookings; anything else shows "not found".
- Customer Service tools (/staff/customers): staff search by name, email, phone number (any format) or tracking number, and open the customer's account with their shipments, invoices and proof of delivery. Customer Service and Operations Managers can also do the following. Each action except deactivating needs a ticked "I have checked I am speaking to the account holder" box:
  - reset a forgotten password: a temporary password is shown once, the customer is signed out everywhere, and they must choose their own password before using their account
  - change the email address they sign in with
  - link earlier guest bookings, but only ones made with the account's own email address
  - deactivate or reactivate the account (bookings and tracking are not affected)
- Directors and Branch Managers can look customers up but not change anything. Opening a customer record and every change is written to the audit log; temporary passwords are not.
- Not built yet, because they need an email service: email verification and password reset by email. The sign-in page asks customers to contact Rexido if they forget their password. Corporate accounts (business rates, several users, monthly statements) are also not built yet.

## 8. Fleet records

- /staff/fleet lists every vehicle (registration, type, status, driver, odometer, insurance, licence disc and next service), drivers' licence details, and a "Needs attention" list. That list shows anything expired, overdue or due within 30 days or 500 km, plus open issues reported by drivers and drivers with no licence expiry on file. The dashboard shows a one-line summary with a link.
- Each vehicle has a log of fuel (litres and cost), services, repairs, inspections (pass or fail), odometer readings and reported issues. Odometer readings cannot go down or be dated in the future, and the page totals fuel and running costs since 1 January.
- A driver has at most one vehicle. Allocating a vehicle to a driver who already has one moves them. Retiring a vehicle, removing someone's Driver role or deactivating their account releases their vehicle.
- Who can do what: Transport and Operations Managers add and edit vehicles, allocate drivers, record anything, resolve issues and update driving licences. Directors and Finance can view the fleet. Drivers see only their own vehicle ("My vehicle"), where they can log fuel, odometer readings and problems. Every change is in the audit log.
- Not built yet: fuel cards or receipts as photos, trip logs per job, and service intervals that reset automatically. After a service, set the next service date or kilometres on the vehicle.

## 9. Reports

- /staff/reports is for staff with the reports permission (Director, Operations Manager, Branch Manager and Finance). Choose this month, last month, the last 30 days, this year, or any range up to two years. Dates use Botswana time.
- It shows:
  - bookings: count, charged weight and value (cancelled parcels have no value), by zone, by current status and per day
  - problems and returns recorded in the period, and any still open
  - deliveries: how many, the average time from booking to delivery, and how many took the same day, next day, 2–3 days, 4–7 days or longer
  - work per person: collections and deliveries recorded by each staff member, and each driver's jobs today
  - money (needs invoices permission): invoices and real receipts by month, and today's outstanding total. Void invoices and test receipts are not counted.
  - fleet costs (needs fleet permission): fuel litres and cost, and other running costs, per vehicle
- "Download parcels as a spreadsheet" gives a CSV that opens in Excel: tracking number, booking date, zone, weights, price, status, payment, open issue, driver, invoice and delivery date. It has no customer names, phone numbers or addresses. Each download is written to the audit log.
- There is no on-time delivery rate yet, because Rexido has not set delivery time targets per zone.

## 10. Advertisements

The home page includes Rexido's bulk and business service promotion. Customers can submit advertisements through Advertise. Staff can review enquiries and publish their own promotions or third-party sponsored advertisements, with an optional HTTPS destination link. All sponsored ads are clearly labelled. Staff may hide/show previously published ads. Advertising charges and payment terms are not supplied, so no invented ad prices or automatic ad billing are included.

## 11. Orange Money: test mode versus real payments

Default PAYMENT_MODE=demo demonstrates the workflow and marks test payment records as such. It does **not** make any Orange Money API call or transfer funds. The app refuses demo mode when NODE_ENV=production.

Real merchant payments:
- Obtain an official Orange Money DuelaEasy merchant account and merchant code from Orange Botswana.
- Set PAYMENT_MODE=manual and ORANGE_MERCHANT_CODE to the actual merchant code in .env.
- Customers receive the confirmed BWP amount and use the official wallet merchant payment menu to pay on their phone, then submit the payment reference on this site.
- Staff must check the merchant transaction records for the exact reference, amount and receipt before marking a payment verified. Duplicate references are rejected. A reference alone does not prove payment.
- The site never collects wallet PINs, OTPs, or card details. Do not ask customers to share these secrets.
- Use a separate clean production database (do not carry demo bookings into live operations), configure HTTPS and a strong ADMIN_PASSWORD, and set NODE_ENV=production.

If you want fully automated Orange Money Web Payment (provider-hosted online checkout with verified server-side status/callbacks), apply for Web Payment API access; Orange requires merchant onboarding. Implementation of the live API requires the merchant-specific documentation, sandbox credentials, callback verification method and approved endpoint/currency details. Those were not supplied, so the packaged workflow is manual merchant payment + staff verification, not a live automated API integration.

Official sources:
- Orange Botswana developer services: https://www.orange.co.bw/business/en/orange-developer.html
- Orange Money Web Payment: https://developer.orange.com/apis/om-webpay/
- Merchant payment / DuelaEasy instructions: https://www.orange.co.bw/en/merchant-payment-duelaeasy.html
- Request Web Payment merchant access: https://developer.orange.com/products/payment/apply-orange-money/

## 12. Before going live

The project is a working development MVP, not a full production compliance or security audit. Confirm business service area, public contact details, merchant code, zone mapping, payment reconciliation procedures and terms with the business. Add notifications, privacy/retention policies, backups, monitoring and robust deployment security before public use. Use HTTPS and ensure the database is not accessible through the web server; persist data outside the ephemeral deployment filesystem. Only public-facing business facts were used; share certificates, constitution, private shareholders, bank address letter and business registration identifiers were not published. The business contact details and address are now reproduced from the supplied public promotional billboard.

Source documents used: Rexido Couriers domestic courier and parcel price list (all rates, terms and service offerings), incorporation certificate (company name and incorporation date), and proof of business address (town / country only). Statutory records are not bundled.

## 13. Visual and usability tests

Test the actual site on mobile and desktop browser widths, and use WAVE in your own browser for the final accessibility check. The project includes semantic page headings, labelled forms, alternative text, keyboard focus, external mobile-first CSS and accessible foreground/background choices. The test suite checks core workflow and input constraints.

Development checks completed in the build environment:
- All 12 automated Node test cases pass, including the complete HTTP booking, staff accounts and permissions, payment simulation, tracking and ad flow.
- All 6 public pages rendered at 320, 390, 768 and 1280px without horizontal overflow or broken images.
- axe-core WCAG 2/2.1 A and AA checks returned zero violations on the public pages at 390/1280px and on populated tracking, payment and staff dashboard pages at 320/1280px. This does not replace manual WAVE testing or an accessibility audit.
- The real merchant payment flow was tested only with an in-memory simulated reference, not with a real Orange Money account.

Branding update: the original generic courier illustration has been replaced by the supplied Rexido artwork; all backend functions and configuration are unchanged. Use pnpm install, pnpm run dev and pnpm test if you prefer pnpm.
