/*
  Images arrive as data URLs ("data:image/jpeg;base64,...") made in the browser, so no
  file-upload library is needed. The decoded bytes are checked: only real JPEG or PNG files of
  an allowed size are accepted, whatever the data URL claims to be.
*/
const SIGNATURES = [
  { type: "image/jpeg", bytes: [0xff, 0xd8, 0xff] },
  { type: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }
]
const sniff = buf => SIGNATURES.find(s => buf.length > s.bytes.length && s.bytes.every((b, i) => buf[i] === b))?.type || null

// Returns {type, data} for a valid image, or null when the value is empty. Throws for anything else.
function parseImageDataUrl(value, { name, maxBytes }) {
  if (typeof value !== "string" || value === "") return null
  const match = /^data:image\/(?:jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
  if (!match) throw new Error(name + " must be a JPEG or PNG image.")
  if (match[1].length * 3 / 4 > maxBytes + 3) throw new Error(name + " is too large.")
  const data = Buffer.from(match[1], "base64")
  if (data.length > maxBytes) throw new Error(name + " is too large.")
  const type = sniff(data)
  if (!type) throw new Error(name + " must be a JPEG or PNG image.")
  return { type, data }
}

module.exports = { parseImageDataUrl, sniff }
