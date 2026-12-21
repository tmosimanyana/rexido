// "Print or save as PDF" buttons on invoices and receipts. Kept in a file because the site's
// Content-Security-Policy does not allow inline scripts.
for (const button of document.querySelectorAll("[data-print]")) button.addEventListener("click", () => window.print())
