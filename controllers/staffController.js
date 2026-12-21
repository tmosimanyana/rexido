const {field,botswanaDate}=require("../utilities/security")
const {VEHICLE_KINDS,VEHICLE_STATUS,RECORD_KINDS,DRIVER_RECORD_KINDS}=require("../models/fleet")
const {parseRange,presets,toCsv}=require("../models/reports")
const {temporaryPassword,MIN_LENGTH}=require("../utilities/passwords")
const {ROLES,PERMISSIONS,STAGE_PERMISSION,ISSUE_PERMISSION}=require("../models/roles")
const {parseImageDataUrl}=require("../utilities/images")

class Forbidden extends Error { constructor(){super("Your role does not allow this action.");this.status=403} }
const str=v=>typeof v==="string"?v:""
const roleList=roles=>roles.map(r=>ROLES[r]?.label||r).join(", ")

function makeStaff(store,config) {
  const cookieName=config.production?"__Host-rexido_staff":"rexido_staff"
  const cookieOptions={httpOnly:true,sameSite:"strict",secure:config.production,path:"/"}
  const system={id:null,username:"system"}

  // First start: with no staff accounts, create "admin" from ADMIN_PASSWORD. It must be changed at first sign-in.
  if(store.countUsers()===0 && config.adminPassword.length>=MIN_LENGTH) {
    store.createUser({username:"admin",fullName:"Administrator",roles:["administrator"],password:config.adminPassword,mustChange:true})
    store.audit(system,"Account created","admin","First administrator created from ADMIN_PASSWORD")
  }
  const signInEnabled=()=>store.countUsers()>0

  function ensureStaff(req,res,next) {
    res.set("Cache-Control","no-store")
    const staff=store.sessionUser(req.cookies?.[cookieName])
    if(!staff) return res.redirect(303,"/staff/login")
    req.staff=staff
    res.locals.staff=staff
    res.locals.can=p=>staff.perms.has(p)
    res.locals.roleList=roleList
    // A new or reset password must be replaced before anything else.
    if(staff.must_change_password && !["/password","/logout"].includes(req.path)) return res.redirect(303,"/staff/password")
    next()
  }
  const need=perm=>(req,res,next)=>req.staff.perms.has(perm)?next():forbidden(res)
  const forbidden=res=>res.status(403).render("message",{title:"Not allowed",heading:"You do not have access to this",message:"Your role does not include this action. Ask an administrator if you need it.",link:"/staff",linkText:"Back to dashboard"})
  const check=(req,perm)=>{if(!req.staff.perms.has(perm))throw new Forbidden()}
  // Staff who may only see their assigned parcels (drivers) may only act on those parcels.
  const scope=(req,p)=>{
    if(req.staff.perms.has("parcels.view")) return
    if(req.staff.perms.has("parcels.view_assigned") && p.assigned_driver_id===req.staff.id) return
    throw new Forbidden()
  }

  function dashboard(req,res,error=null,status=200) {
    const can=p=>req.staff.perms.has(p)
    return res.status(status).render("staff/dashboard",{title:"Staff dashboard",
      parcels:can("parcels.view")?store.listParcels():can("parcels.view_assigned")?store.listParcels({driverId:req.staff.id}):[],
      ownJobs:!can("parcels.view") && can("parcels.view_assigned"),
      relationships:store.RELATIONSHIPS,
      drivers:can("assignments.manage")?store.listDrivers():[],
      summary:can("reports.view")?store.summary():null,
      ads:can("ads.manage")?store.listAds():[],
      inquiries:can("enquiries.view")?store.listInquiries():[],
      stagePermission:STAGE_PERMISSION,issuePermission:ISSUE_PERMISSION,
      fleetAlerts:can("fleet.view")?store.fleetAlerts(botswanaDate()):[],
      myVehicle:can("fleet.report")?store.vehicleForDriver(req.staff.id):null,
      mode:config.paymentMode,error})
  }
  // Runs a staff action, records it in the audit log, and returns to the dashboard (or shows the error there).
  function action(req,res,fn) {
    try { fn(); return res.redirect(303,"/staff") }
    catch(e) { return e.status===403 ? forbidden(res) : dashboard(req,res,e.message,400) }
  }
  const log=(req,action,target,detail)=>store.audit(req.staff,action,target,detail)

  function usersPage(req,res,{error=null,notice=null,status=200}={}) {
    res.status(status).render("staff/users",{title:"Staff accounts",users:store.listUsers(),roles:ROLES,error,notice,minLength:MIN_LENGTH})
  }
  function userAction(req,res,fn) {
    try { const notice=fn(); return notice?usersPage(req,res,{notice,status:200}):res.redirect(303,"/staff/users") }
    catch(e) { return usersPage(req,res,{error:e.message,status:400}) }
  }
  // Fleet: managers see every vehicle; a driver with fleet.report sees only the vehicle allocated to them.
  const fleetLabels={kinds:VEHICLE_KINDS,statuses:VEHICLE_STATUS,recordKinds:RECORD_KINDS}
  function fleetPage(req,res,{error=null,form={},status=200}={}) {
    res.status(status).render("staff/fleet",{title:"Fleet",vehicles:store.listVehicles(),alerts:store.fleetAlerts(botswanaDate()),
      licences:store.listDriverLicences(),...fleetLabels,error,form})
  }
  function vehicleAccess(req) {
    const v=store.getVehicle(req.params.id)
    if(!v) return null
    if(req.staff.perms.has("fleet.view")) return v
    if(req.staff.perms.has("fleet.report") && v.driver_id===req.staff.id) return v
    throw new Forbidden()
  }
  function vehiclePage(req,res,v,{error=null,form={},status=200}={}) {
    const today=botswanaDate(), manage=req.staff.perms.has("fleet.manage")
    const yearStart=today.slice(0,4)+"-01-01"
    res.status(status).render("staff/vehicle",{title:"Vehicle "+v.registration,vehicle:v,records:store.listRecords(v.id),
      costs:store.vehicleCosts(v.id,yearStart),costsSince:yearStart,today,manage,
      drivers:manage?store.listDrivers():[],
      logKinds:manage?Object.keys(RECORD_KINDS):DRIVER_RECORD_KINDS,...fleetLabels,error,form})
  }
  function vehicleAction(req,res,next,fn) {
    let v
    try { v=vehicleAccess(req) } catch(e) { return forbidden(res) }
    if(!v) return next()
    try { fn(v); return res.redirect(303,"/staff/fleet/"+v.id) }
    catch(e) { return e.status===403 ? forbidden(res) : vehiclePage(req,res,store.getVehicle(v.id),{error:e.message,form:req.body,status:400}) }
  }
  // Customer Service: find a customer, see their account and shipments, and help them get back in.
  const customerLabel=c=>"Customer #"+c.id+" ("+c.email+")"
  function customerPage(req,res,c,{error=null,notice=null,status=200}={}) {
    const manage=req.staff.perms.has("customers.manage")
    res.status(status).render("staff/customer",{title:"Customer "+c.full_name,cust:store.getCustomerForStaff(c.id),
      parcels:store.customerParcels(c.id),addresses:store.listAddresses(c.id).length,
      unlinked:manage?store.unlinkedBookings(c):[],manage,error,notice})
  }
  // Actions that give someone access to the account (password, email, linking) need the identity check ticked.
  function customerAction(req,res,next,fn,{identity=true}={}) {
    const c=store.getCustomerForStaff(req.params.id)
    if(!c) return next()
    try {
      if(identity && req.body.identityChecked!=="yes") throw new Error("Confirm that you have checked you are speaking to the account holder.")
      const notice=fn(c)
      return notice?customerPage(req,res,c,{notice}):res.redirect(303,"/staff/customers/"+c.id)
    } catch(e) { return customerPage(req,res,c,{error:e.message,status:400}) }
  }
  const targetUser=req=>{const u=store.getUser(req.params.id);if(!u)throw new Error("Staff member not found.");return u}

  return {
    ensureStaff,need,
    login(req,res) {
      res.set("Cache-Control","no-store")
      if(store.sessionUser(req.cookies?.[cookieName]))return res.redirect("/staff")
      res.render("staff/login",{title:"Staff sign in",error:null,enabled:signInEnabled(),username:""})
    },
    authenticate(req,res) {
      res.set("Cache-Control","no-store")
      const username=str(req.body.username).trim().toLowerCase().slice(0,64)
      const user=signInEnabled()?store.verifyLogin(username,str(req.body.password)):null
      if(!user) {
        if(username) store.audit({id:null,username},"Sign-in failed",username)
        return res.status(401).render("staff/login",{title:"Staff sign in",error:"Sign-in failed. Check your username and password.",enabled:signInEnabled(),username})
      }
      store.revokeSession(req.cookies?.[cookieName])
      res.cookie(cookieName,store.createSession(user.id),{...cookieOptions,maxAge:8*60*60*1000})
      store.audit(user,"Signed in")
      res.redirect(303,user.must_change_password?"/staff/password":"/staff")
    },
    logout(req,res){log(req,"Signed out");store.revokeSession(req.cookies?.[cookieName]);res.clearCookie(cookieName,cookieOptions);res.redirect(303,"/")},
    passwordForm(req,res){res.render("staff/password",{title:"Change password",error:null,minLength:MIN_LENGTH})},
    changePassword(req,res) {
      try {
        const next=str(req.body.newPassword)
        if(next!==str(req.body.confirmPassword)) throw new Error("The new passwords do not match.")
        store.changeOwnPassword(req.staff.id,str(req.body.currentPassword),next)
        log(req,"Password changed",req.staff.username)
        // Changing the password ends every session, including this one; start a fresh one.
        res.cookie(cookieName,store.createSession(req.staff.id),{...cookieOptions,maxAge:8*60*60*1000})
        res.redirect(303,"/staff")
      } catch(e) { res.status(400).render("staff/password",{title:"Change password",error:e.message,minLength:MIN_LENGTH}) }
    },
    home(req,res){dashboard(req,res)},
    confirm(req,res){action(req,res,()=>{check(req,"quotes.confirm");store.confirmQuote(req.params.code,req.body.zone);log(req,"Quote confirmed",req.params.code,"Zone "+str(req.body.zone))})},
    verify(req,res){
      action(req,res,()=>{
        check(req,"payments.verify")
        if(!["approve","reject"].includes(req.body.decision))throw new Error("Choose a payment decision.")
        if(req.body.decision==="approve" && req.body.checked!=="yes")throw new Error("Verify the reference and exact amount in the Orange Money merchant records before approving.")
        store.verifyPayment(req.params.code,req.body.decision==="approve")
        log(req,req.body.decision==="approve"?"Payment verified":"Payment rejected",req.params.code)
      })
    },
    progress(req,res){action(req,res,()=>{
      const stage=store.progress(req.params.code,config.paymentMode,(next,p)=>{scope(req,p);check(req,STAGE_PERMISSION[next])})
      log(req,"Status updated",req.params.code,stage)
    })},
    deliver(req,res){action(req,res,()=>{
      const pod={receivedBy:str(req.body.receivedBy),relationship:str(req.body.relationship),recordedBy:req.staff,
        photo:parseImageDataUrl(req.body.photo,{name:"The delivery photo",maxBytes:1500*1024}),
        signature:parseImageDataUrl(req.body.signature,{name:"The signature",maxBytes:300*1024})}
      const d=store.deliver(req.params.code,config.paymentMode,pod,(next,p)=>{scope(req,p);check(req,STAGE_PERMISSION[next])})
      log(req,"Delivered",req.params.code,"Received by "+d.receivedBy+" ("+d.relationship+")"+(d.signature?"; signature":"")+(d.photo?"; photo":""))
    })},
    delivery(req,res,next){
      const p=store.findParcel(req.params.code), d=p&&store.getDelivery(p.id)
      if(!d) return next()
      res.render("staff/delivery",{title:"Proof of delivery "+p.code,parcel:p,delivery:d,imageBase:"/staff/parcel/"+p.code+"/delivery",backLink:"/staff",backText:"Dashboard"})
    },
    deliveryImage(req,res,next){
      const p=store.findParcel(req.params.code), img=p&&store.getDeliveryImage(p.id,req.params.kind)
      if(!img) return next()
      res.set({"Content-Type":img.type,"Cache-Control":"private, no-store","Content-Disposition":"inline"}).send(img.data)
    },
    recordIssue(req,res){action(req,res,()=>{
      const label=store.recordIssue(req.params.code,str(req.body.issue),(key,p)=>{scope(req,p);check(req,ISSUE_PERMISSION[key])})
      log(req,"Issue recorded",req.params.code,label)
    })},
    clearIssue(req,res){action(req,res,()=>{check(req,"issues.clear");log(req,"Issue resolved",req.params.code,store.clearIssue(req.params.code,p=>scope(req,p)))})},
    assign(req,res){action(req,res,()=>{
      check(req,"assignments.manage")
      const {driver}=store.assignDriver(req.params.code,str(req.body.driver))
      log(req,driver?"Driver assigned":"Driver unassigned",req.params.code,driver?driver.full_name+" ("+driver.username+")":"")
    })},
    addAd(req,res){action(req,res,()=>{
      const ad={kind:field(req.body.kind,"Ad type",15),title:field(req.body.title,"Ad title",90),description:field(req.body.description,"Ad description",260),url:field(req.body.url,"Ad link",400,true)}
      store.createAd(ad);log(req,"Advertisement published",ad.title,ad.kind)
    })},
    toggleAd(req,res){action(req,res,()=>{const ad=store.toggleAd(req.params.id);log(req,ad.active?"Advertisement shown":"Advertisement hidden",ad.title)})},
    resolve(req,res){action(req,res,()=>{const i=store.resolveInquiry(req.params.id);log(req,"Enquiry reviewed","#"+i.id,i.kind)})},

    users(req,res){usersPage(req,res)},
    createUser(req,res){userAction(req,res,()=>{
      const password=temporaryPassword()
      const u=store.createUser({username:str(req.body.username),fullName:str(req.body.fullName),roles:req.body.roles,password,mustChange:true})
      log(req,"Account created",u.username,roleList(u.roles))
      return {username:u.username,password,text:"Account created for "+u.full_name+"."}
    })},
    updateRoles(req,res){userAction(req,res,()=>{
      const u=targetUser(req),{before,after,released}=store.setRoles(u.id,req.body.roles)
      log(req,"Roles changed",u.username,roleList(before)+" → "+roleList(after)+(released?"; "+released+" driver job(s) unassigned":""))
    })},
    setActive(req,res){userAction(req,res,()=>{
      const u=targetUser(req),active=req.body.active==="1"
      const {released}=store.setActive(u.id,active,req.staff.id)
      log(req,active?"Account reactivated":"Account deactivated",u.username,released?released+" driver job(s) unassigned":"")
    })},
    resetPassword(req,res){userAction(req,res,()=>{
      const u=targetUser(req),password=temporaryPassword()
      store.setPassword(u.id,password,true)
      log(req,"Password reset",u.username)
      return {username:u.username,password,text:"Password reset for "+u.full_name+"."}
    })},
    audit(req,res){res.render("staff/audit",{title:"Audit log",entries:store.listAudit()})},
    invoices(req,res){
      const status=["unpaid","paid","void"].includes(req.query.status)?req.query.status:""
      res.render("staff/invoices",{title:"Invoices",invoices:store.listInvoices(status),status,totals:store.billingSummary()})
    },
    invoice(req,res,next){
      const invoice=store.getInvoice(req.params.number)
      if(!invoice) return next()
      res.render("staff/invoice",{title:"Invoice "+invoice.number,invoice})
    },
    receipt(req,res,next){
      const receipt=store.getReceipt(req.params.number)
      if(!receipt) return next()
      res.render("staff/receipt",{title:"Receipt "+receipt.number,receipt})
    },
    customers(req,res){
      const q=typeof req.query.q==="string"?req.query.q.trim().slice(0,100):""
      res.render("staff/customers",{title:"Customers",q,results:q?store.searchCustomers(q):null})
    },
    customer(req,res,next){
      const c=store.getCustomerForStaff(req.params.id)
      if(!c) return next()
      log(req,"Customer record opened",customerLabel(c))
      customerPage(req,res,c)
    },
    resetCustomerPassword(req,res,next){customerAction(req,res,next,c=>{
      const password=temporaryPassword()
      store.resetCustomerPassword(c.id,password)
      log(req,"Customer password reset",customerLabel(c))
      return {password,text:"Temporary password set for "+c.full_name+". They have been signed out everywhere."}
    })},
    changeCustomerEmail(req,res,next){customerAction(req,res,next,c=>{
      const {before,after}=store.changeCustomerEmail(c.id,str(req.body.email))
      log(req,"Customer email changed","Customer #"+c.id,before+" → "+after)
    })},
    setCustomerActive(req,res,next){customerAction(req,res,next,c=>{
      const active=req.body.active==="1"
      store.setCustomerActive(c.id,active)
      log(req,active?"Customer account reactivated":"Customer account deactivated",customerLabel(c))
    },{identity:false})},
    linkCustomerBooking(req,res,next){customerAction(req,res,next,c=>{
      const {code}=store.linkBooking(c.id,str(req.body.code))
      log(req,"Booking linked to customer",code,customerLabel(c))
    })},
    reports(req,res){
      const today=botswanaDate(), range=parseRange(req.query,today)
      res.status(range.error?400:200).render("staff/reports",{title:"Reports",range,presets:presets(today),today,report:store.report(range)})
    },
    reportsCsv(req,res){
      const range=parseRange(req.query,botswanaDate())
      if(range.error) return res.status(400).type("text/plain").send(range.error)
      const rows=store.reportRows(range).map(r=>[r.code,r.booked,r.zone,r.kg,r.billable_kg,(r.amount_cents/100).toFixed(2),r.status,r.payment_state,r.exception,r.driver,r.invoice,r.invoice_status,r.delivered])
      log(req,"Report downloaded","Parcels "+range.from+" to "+range.to,rows.length+" row(s)")
      res.set({"Content-Type":"text/csv; charset=utf-8","Content-Disposition":`attachment; filename="rexido-parcels-${range.from}-to-${range.to}.csv"`})
        .send("\ufeff"+toCsv(["Tracking number","Booked","Zone","Actual kg","Charged kg","Price (BWP)","Status","Payment","Open issue","Driver","Invoice","Invoice status","Delivered"],rows))
    },
    fleet(req,res){fleetPage(req,res)},
    myVehicle(req,res){
      const v=store.vehicleForDriver(req.staff.id)
      if(v) return res.redirect(303,"/staff/fleet/"+v.id)
      res.render("message",{title:"My vehicle",heading:"No vehicle allocated",message:"No vehicle is allocated to you at the moment. Ask the Transport Manager.",link:"/staff",linkText:"Back to dashboard"})
    },
    addVehicle(req,res){
      try { const v=store.addVehicle(req.body);log(req,"Vehicle added",v.registration,VEHICLE_KINDS[v.kind]+", "+v.description);res.redirect(303,"/staff/fleet/"+v.id) }
      catch(e) { fleetPage(req,res,{error:e.message,form:req.body,status:400}) }
    },
    setLicence(req,res){
      try {
        store.setDriverLicence(req.params.id,req.body)
        const u=store.getUser(req.params.id)
        log(req,"Driving licence updated",u.username,"Expires "+str(req.body.licenceExpiry).trim())
        res.redirect(303,"/staff/fleet#drivers")
      } catch(e) { fleetPage(req,res,{error:e.message,status:400}) }
    },
    vehicle(req,res,next){
      let v
      try { v=vehicleAccess(req) } catch(e) { return forbidden(res) }
      if(!v) return next()
      vehiclePage(req,res,v)
    },
    updateVehicle(req,res,next){vehicleAction(req,res,next,v=>{
      const after=store.updateVehicle(v.id,req.body)
      log(req,"Vehicle updated",after.registration,VEHICLE_STATUS[after.status]+(v.driver_id&&!after.driver_id?"; driver released":""))
    })},
    allocateVehicle(req,res,next){vehicleAction(req,res,next,v=>{
      const {driver}=store.allocateVehicle(v.id,str(req.body.driver))
      log(req,driver?"Vehicle allocated":"Vehicle released",v.registration,driver?driver.full_name+" ("+driver.username+")":"")
    })},
    addRecord(req,res,next){vehicleAction(req,res,next,v=>{
      const manage=req.staff.perms.has("fleet.manage")
      if(!manage && !req.staff.perms.has("fleet.report")) throw new Forbidden()
      const {record}=store.addRecord(v.id,req.body,req.staff,{allowedKinds:manage?Object.keys(RECORD_KINDS):DRIVER_RECORD_KINDS,today:botswanaDate()})
      log(req,"Fleet record added",v.registration,RECORD_KINDS[record.kind]+" on "+record.record_date+(record.odometer_km!==null?"; "+record.odometer_km+" km":""))
    })},
    resolveVehicleIssue(req,res,next){vehicleAction(req,res,next,v=>{
      check(req,"fleet.manage")
      store.resolveIssue(v.id,req.params.record)
      log(req,"Vehicle issue resolved",v.registration,"Record #"+Number(req.params.record))
    })},
    roles(req,res){res.render("staff/roles",{title:"Roles and permissions",roles:ROLES,permissions:PERMISSIONS})}
  }
}
module.exports={makeStaff}
