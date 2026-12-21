const crypto = require("node:crypto")

function cookies(req) {
  const out = Object.create(null)
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i=part.indexOf("=")
    if(i>0) { const key=part.slice(0,i).trim(); try { out[key]=decodeURIComponent(part.slice(i+1).trim()) } catch {} }
  }
  return out
}
function safeCompare(a,b) {
  if(typeof a!=="string" || typeof b!=="string") return false
  const aa=Buffer.from(a), bb=Buffer.from(b)
  return aa.length===bb.length && crypto.timingSafeEqual(aa,bb)
}
function headers(req,res,next) {
  res.set({
    "X-Content-Type-Options":"nosniff", "X-Frame-Options":"DENY",
    "Referrer-Policy":"no-referrer",
    "Content-Security-Policy":"default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'"
  })
  next()
}
function csrf(production) {
  return (req,res,next) => {
    req.cookies=cookies(req)
    const name=production?"__Host-rexido_csrf":"rexido_csrf"
    let token=req.cookies[name]
    if (!/^[a-f0-9]{64}$/.test(token||"")) {
      token=crypto.randomBytes(32).toString("hex")
      res.cookie(name,token,{httpOnly:true,sameSite:"lax",secure:production,path:"/"})
    }
    res.locals.csrf=token
    if (req.method==="POST" && !safeCompare(req.body?._csrf,token)) {
      return res.status(403).render("message",{title:"Request expired",heading:"Your request could not be verified",message:"Please reload the page and try again.",link:"/",linkText:"Return home"})
    }
    next()
  }
}
// With onlyFailures, successful requests (status below 400) do not count, so many staff
// signing in from one office connection are not locked out; repeated wrong passwords still are.
function limiter(max, periodMs, {onlyFailures=false}={}) {
  const attempts=new Map()
  return (req,res,next)=>{
    const now=Date.now(), key=req.ip
    if(attempts.size>2000) for(const [k,v] of attempts) if(v.until<now) attempts.delete(k)
    let a=attempts.get(key)
    if(!a || a.until<now) {a={count:0,until:now+periodMs};attempts.set(key,a)}
    if(a.count>=max) return res.status(429).render("message",{title:"Please wait",heading:"Too many requests",message:"Please try again in a few minutes.",link:"/",linkText:"Return home"})
    a.count++
    if(onlyFailures) res.on("finish",()=>{ if(res.statusCode<400) a.count=Math.max(0,a.count-1) })
    next()
  }
}
function field(value,name,max=200,optional=false) {
  if(typeof value!=="string" || !value.trim()) { if(optional)return ""; throw new Error(name+" is required.") }
  const valueTrimmed=value.trim()
  if(valueTrimmed.length>max) throw new Error(name+" is too long.")
  return valueTrimmed
}
function email(value) {
  const e=field(value,"Email",254)
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error("Enter a valid email address.")
  return e
}
function phone(value,name) {
  const p=field(value,name,30)
  if(!/^[+\d() .-]{7,30}$/.test(p) || p.replace(/\D/g,"").length<7) throw new Error("Enter a valid "+name.toLowerCase()+".")
  return p
}
// Parcel dimensions are optional, but if any is given all three are needed (cm, up to one decimal).
function dimensions(b) {
  const raw=["length","width","height"].map(k=>typeof b[k]==="string"?b[k].trim():"")
  if(raw.every(v=>!v)) return null
  if(raw.some(v=>!v)) throw new Error("Enter length, width and height, or leave all three blank.")
  const [length,width,height]=raw.map(v=>{
    if(!/^\d{1,3}(\.\d)?$/.test(v)) throw new Error("Enter dimensions in centimetres, for example 30 or 30.5.")
    const n=Number(v)
    if(n<1 || n>300) throw new Error("Each dimension must be between 1 and 300 cm.")
    return n
  })
  return {length,width,height}
}
// Today's date in Botswana as YYYY-MM-DD, so the earliest allowed date does not depend on the server's timezone.
const botswanaDate=(d=new Date())=>new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Gaborone",year:"numeric",month:"2-digit",day:"2-digit"}).format(d)
const MAX_DAYS_AHEAD=60
function collectionDate(value,now=new Date()) {
  const v=field(value,"Preferred collection date",10)
  const parsed=new Date(v+"T00:00:00Z")
  if(!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(parsed) || parsed.toISOString().slice(0,10)!==v) throw new Error("Enter a valid preferred collection date.")
  const today=botswanaDate(now), latest=botswanaDate(new Date(now.getTime()+MAX_DAYS_AHEAD*86400000))
  if(v<today) throw new Error("The preferred collection date cannot be in the past.")
  if(v>latest) throw new Error("Choose a preferred collection date within the next "+MAX_DAYS_AHEAD+" days.")
  return v
}
module.exports={cookies,safeCompare,headers,csrf,limiter,field,email,phone,dimensions,collectionDate,botswanaDate,MAX_DAYS_AHEAD}
