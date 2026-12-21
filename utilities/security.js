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
function limiter(max, periodMs) {
  const attempts=new Map()
  return (req,res,next)=>{
    const now=Date.now(), key=req.ip
    if(attempts.size>2000) for(const [k,v] of attempts) if(v.until<now) attempts.delete(k)
    let a=attempts.get(key)
    if(!a || a.until<now) {a={count:0,until:now+periodMs};attempts.set(key,a)}
    a.count++
    if(a.count>max) return res.status(429).render("message",{title:"Please wait",heading:"Too many requests",message:"Please try again in a few minutes.",link:"/",linkText:"Return home"})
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
module.exports={cookies,safeCompare,headers,csrf,limiter,field,email,phone}
