const rows = require("../data/rates.json")

function quote(weight, zone) {
  const text = String(weight ?? "").trim()
  if (!/^\d{1,2}(\.\d{1,3})?$/.test(text)) throw new Error("Enter a valid parcel weight.")
  const kg = Number(text)
  if (kg <= 0 || kg > 30) throw new Error("Standard parcels must weigh more than 0 and no more than 30 kg.")
  const z = Number(zone)
  if (![1, 2, 3].includes(z)) throw new Error("Choose a delivery zone.")
  const row = rows[Math.ceil(kg * 2) - 1]
  return { kg, zone: z, billableKg: row.weightKg, cents: row.cents[z - 1] }
}

module.exports = { rows, quote, money: cents => "P" + (cents / 100).toFixed(2) }
