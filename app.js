const express=require("express")
const expressLayouts=require("express-ejs-layouts")
const path=require("node:path")
const {createStore,STAGES,EXCEPTIONS,OUTCOMES,COLLECTED}=require("./models/store")
const {money}=require("./models/rates")
const company=require("./models/company")
const {headers,csrf}=require("./utilities/security")
const {makePublic}=require("./controllers/publicController")
const {makeStaff}=require("./controllers/staffController")
const {makeAccount}=require("./controllers/accountController")
const accountRoute=require("./routes/accountRoute")
const pageRoute=require("./routes/pageRoute")
const staffRoute=require("./routes/staffRoute")

function createApp(options={}) {
  const production=options.production ?? process.env.NODE_ENV==="production"
  const paymentMode=options.paymentMode||process.env.PAYMENT_MODE||(production?"disabled":"demo")
  const merchantCode=options.merchantCode||process.env.ORANGE_MERCHANT_CODE||""
  const adminPassword=options.adminPassword||process.env.ADMIN_PASSWORD||""
  if(!["demo","manual","disabled"].includes(paymentMode)) throw new Error("Invalid PAYMENT_MODE")
  if(production && paymentMode==="demo") throw new Error("Demo payments cannot run in production.")
  if(paymentMode==="manual" && !/^[A-Za-z0-9-]{1,32}$/.test(merchantCode)) throw new Error("Set your official Orange Money merchant code before enabling manual payments.")
  const config={production,paymentMode,merchantCode,adminPassword}
  const store=options.store||createStore()
  if(store.countUsers()===0 && adminPassword.length<12) console.log("No staff accounts yet. Set ADMIN_PASSWORD (at least 12 characters) in .env and restart to create the first administrator, username \"admin\".")
  const app=express()
  app.disable("x-powered-by")
  app.set("view engine","ejs")
  app.set("views",path.join(__dirname,"views"))
  app.set("layout","layouts/layout")
  app.use(expressLayouts)
  app.use(headers)
  app.use(express.static(path.join(__dirname,"public"),{index:false}))
  app.use((req,res,next)=>{
    res.locals.money=money
    res.locals.company=company
    res.locals.stages=STAGES
    res.locals.milestones=STAGES.slice(COLLECTED)
    res.locals.issueLabels={...EXCEPTIONS,...OUTCOMES}
    res.locals.path=req.path
    res.locals.year=new Date().getFullYear()
    res.locals.date=(iso)=>new Intl.DateTimeFormat("en-GB",{dateStyle:"medium",timeStyle:"short",timeZone:"Africa/Gaborone"}).format(new Date(iso))
    res.locals.paymentMode=paymentMode
    res.locals.customer=null   // replaced by the signed-in customer, if any, once cookies are read
    next()
  })
  // Forms are small, except proof of delivery, which carries a photo and signature. The larger limit
  // applies only to that form and only when a staff sign-in cookie is present.
  const smallForms=express.urlencoded({extended:false,limit:"15kb"})
  const deliveryForm=express.urlencoded({extended:false,limit:"2500kb"})
  const staffCookie=production?"__Host-rexido_staff=":"rexido_staff="
  app.use((req,res,next)=>/^\/staff\/parcel\/[^/]+\/deliver$/.test(req.path) && String(req.headers.cookie||"").includes(staffCookie) ? deliveryForm(req,res,next) : smallForms(req,res,next))
  app.use(csrf(production))
  const account=makeAccount(store,config)
  app.use(account.loadCustomer)
  app.use("/account",accountRoute(account))
  app.use("/",pageRoute(makePublic(store,config)))
  app.use("/staff",staffRoute(makeStaff(store,config)))
  app.use((req,res)=>res.status(404).render("message",{title:"Not found",heading:"Page not found",message:"The page you requested could not be found.",link:"/",linkText:"Return home"}))
  app.use((err,req,res,next)=>{
    if(res.headersSent)return next(err)
    if(err.type==="entity.too.large") return res.status(413).render("message",{title:"Too large",heading:"That form was too large to send",message:"Please go back and try again with less text or a smaller photo.",link:"/",linkText:"Return home"})
    console.error("Request failed:",err.message)
    res.status(500).render("message",{title:"Something went wrong",heading:"Something went wrong",message:"Please try again later.",link:"/",linkText:"Return home"})
  })
  return {app,store}
}
module.exports={createApp}
