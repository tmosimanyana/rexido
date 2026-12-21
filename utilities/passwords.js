const crypto = require("node:crypto")

// scrypt with a per-password random salt. Stored as "scrypt$N$r$p$salt$hash" so parameters can change later.
const N = 16384, R = 8, P = 1, KEYLEN = 64
const MIN_LENGTH = 12, MAX_LENGTH = 200

function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(password, salt, KEYLEN, { N, r: R, p: P })
  return ["scrypt", N, R, P, salt.toString("base64"), hash.toString("base64")].join("$")
}

function verifyPassword(password, stored) {
  if (typeof password !== "string" || typeof stored !== "string") return false
  const [scheme, n, r, p, salt, hash] = stored.split("$")
  if (scheme !== "scrypt" || !salt || !hash) return false
  const expected = Buffer.from(hash, "base64")
  const actual = crypto.scryptSync(password, Buffer.from(salt, "base64"), expected.length, { N: Number(n), r: Number(r), p: Number(p) })
  return crypto.timingSafeEqual(actual, expected)
}

// Used when a username does not exist, so a failed sign-in takes as long either way.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString("hex"))

function checkNewPassword(password) {
  if (typeof password !== "string" || password.length < MIN_LENGTH) throw new Error("Use a password of at least " + MIN_LENGTH + " characters.")
  if (password.length > MAX_LENGTH) throw new Error("That password is too long.")
  return password
}

// A temporary password an administrator passes to a new or reset user, who must replace it at sign-in.
const temporaryPassword = () => crypto.randomBytes(12).toString("base64url")

module.exports = { hashPassword, verifyPassword, DUMMY_HASH, checkNewPassword, temporaryPassword, MIN_LENGTH }
