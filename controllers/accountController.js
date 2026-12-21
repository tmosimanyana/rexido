const {MIN_LENGTH}=require("../utilities/passwords")

const str=v=>typeof v==="string"?v:""
// Only same-site paths are allowed as a destination after signing in.
const safeNext=v=>{const s=str(v);return s.startsWith("/") && !s.startsWith("//") && !s.startsWith("/\\") && s.length<=300 ? s : "/account"}

function makeAccount(store,config) {
  const cookieName=config.production?"__Host-rexido_customer":"rexido_customer"
  const cookieOptions={httpOnly:true,sameSite:"lax",secure:config.production,path:"/"}
  const SESSION_MAX_AGE=14*24*60*60*1000
  const startSession=(res,customerId)=>res.cookie(cookieName,store.createCustomerSession(customerId),{...cookieOptions,maxAge:SESSION_MAX_AGE})

  // Runs on every request: makes the signed-in customer (if any) available to pages and the header.
  function loadCustomer(req,res,next) {
    req.customer=store.customerSession(req.cookies?.[cookieName])
    res.locals.customer=req.customer
    next()
  }
  function ensureCustomer(req,res,next) {
    res.set("Cache-Control","no-store")
    if(!req.customer) return res.redirect(303,"/account/login?next="+encodeURIComponent(req.originalUrl))
    // After Customer Service resets a password, the temporary one must be replaced first.
    if(req.customer.must_change_password && !["/settings","/password"].includes(req.path)) return res.redirect(303,"/account/settings")
    next()
  }
  const noStore=res=>res.set("Cache-Control","no-store")
  const withoutPasswords=b=>({fullName:str(b.fullName),email:str(b.email),phone:str(b.phone)})
  const settingsPage=(req,res,{error=null,notice=null,status=200}={})=>res.status(status).render("account/settings",{title:"Account settings",error,notice,saved:req.query.saved==="1",minLength:MIN_LENGTH})
  const addressesPage=(req,res,{error=null,values={},status=200}={})=>res.status(status).render("account/addresses",{title:"Saved addresses",addresses:store.listAddresses(req.customer.id),error,values})

  return {
    loadCustomer,ensureCustomer,
    registerForm(req,res){noStore(res);if(req.customer)return res.redirect("/account");res.render("account/register",{title:"Create an account",values:{},error:null,next:safeNext(req.query.next),minLength:MIN_LENGTH})},
    register(req,res){
      noStore(res)
      try {
        const c=store.registerCustomer(req.body)
        startSession(res,c.id)
        res.redirect(303,safeNext(req.body.next))
      } catch(e) { res.status(400).render("account/register",{title:"Create an account",values:withoutPasswords(req.body),error:e.message,next:safeNext(req.body.next),minLength:MIN_LENGTH}) }
    },
    loginForm(req,res){noStore(res);if(req.customer)return res.redirect("/account");res.render("account/login",{title:"Sign in",email:"",error:null,next:safeNext(req.query.next)})},
    login(req,res){
      noStore(res)
      const c=store.verifyCustomerLogin(str(req.body.email),str(req.body.password))
      if(!c) return res.status(401).render("account/login",{title:"Sign in",email:str(req.body.email).slice(0,254),error:"Sign-in failed. Check your email address and password.",next:safeNext(req.body.next)})
      store.revokeCustomerSession(req.cookies?.[cookieName])
      startSession(res,c.id)
      res.redirect(303,safeNext(req.body.next))
    },
    logout(req,res){store.revokeCustomerSession(req.cookies?.[cookieName]);res.clearCookie(cookieName,cookieOptions);res.redirect(303,"/")},
    home(req,res){res.render("account/home",{title:"My shipments",parcels:store.customerParcels(req.customer.id)})},
    addresses(req,res){addressesPage(req,res)},
    addAddress(req,res){
      try { store.addAddress(req.customer.id,req.body); res.redirect(303,"/account/addresses") }
      catch(e) { addressesPage(req,res,{error:e.message,values:req.body,status:400}) }
    },
    deleteAddress(req,res,next){
      try { store.deleteAddress(req.customer.id,req.params.id); res.redirect(303,"/account/addresses") }
      catch { next() }
    },
    settings(req,res){settingsPage(req,res)},
    updateProfile(req,res){
      try { store.updateCustomerProfile(req.customer.id,req.body); res.redirect(303,"/account/settings?saved=1") }
      catch(e) { settingsPage(req,res,{error:e.message,status:400}) }
    },
    changePassword(req,res){
      try {
        store.changeCustomerPassword(req.customer.id,str(req.body.currentPassword),str(req.body.newPassword),str(req.body.confirmPassword))
        startSession(res,req.customer.id)
        settingsPage(req,res,{notice:"Your password has been changed. You have been signed out on other devices."})
      } catch(e) { settingsPage(req,res,{error:e.message,status:400}) }
    },
    // Proof of delivery for the customer's own delivered parcel.
    delivery(req,res,next){
      const p=store.customerParcel(req.customer.id,req.params.code), d=p&&store.getDelivery(p.id)
      if(!d) return next()
      res.render("account/delivery",{title:"Proof of delivery "+p.code,parcel:p,delivery:d,imageBase:"/account/shipments/"+p.code+"/delivery",backLink:"/account",backText:"My shipments"})
    },
    deliveryImage(req,res,next){
      const p=store.customerParcel(req.customer.id,req.params.code), img=p&&store.getDeliveryImage(p.id,req.params.kind)
      if(!img) return next()
      res.set({"Content-Type":img.type,"Cache-Control":"private, no-store","Content-Disposition":"inline"}).send(img.data)
    },
    // Invoices and receipts are shown only for the customer's own parcels; anything else is "not found".
    invoice(req,res,next){
      const invoice=store.getInvoice(req.params.number)
      if(!invoice || invoice.customer_id!==req.customer.id) return next()
      res.render("account/invoice",{title:"Invoice "+invoice.number,invoice})
    },
    receipt(req,res,next){
      const receipt=store.getReceipt(req.params.number)
      if(!receipt || receipt.customer_id!==req.customer.id) return next()
      res.render("account/receipt",{title:"Receipt "+receipt.number,receipt})
    }
  }
}
module.exports={makeAccount,safeNext}
