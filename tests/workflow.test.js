const { test } = require("node:test")
const assert=require("node:assert/strict")
const {createStore}=require("../models/store")
const {createApp}=require("../app")
const {quote,rows}=require("../models/rates")
const {dimensions,collectionDate,botswanaDate}=require("../utilities/security")
const {DatabaseSync}=require("node:sqlite")
const fs=require("node:fs"),os=require("node:os"),path=require("node:path")
const inDays=n=>botswanaDate(new Date(Date.now()+n*86400000))
const sample={senderName:"Sample Sender",email:"sender@example.test",phone:"71234567",recipientName:"Sample Recipient",recipientPhone:"72345678",pickup:"Collection test address",destination:"Destination test address",description:"Boxed test documents",collectionDate:inDays(1),weight:"2.3",zone:"1"}

test("booking details: dimensions are all-or-none within limits; collection date is real, not past, at most 60 days ahead",()=>{
  assert.equal(dimensions({}),null)
  assert.deepEqual(dimensions({length:"30",width:"20.5",height:"10"}),{length:30,width:20.5,height:10})
  for(const d of [{length:"30"},{length:"0",width:"1",height:"1"},{length:"301",width:"1",height:"1"},{length:"1e2",width:"1",height:"1"},{length:"-5",width:"1",height:"1"}])assert.throws(()=>dimensions(d))
  const now=new Date("2026-06-15T12:00:00Z")
  assert.equal(collectionDate("2026-06-15",now),"2026-06-15")
  assert.equal(collectionDate("2026-08-14",now),"2026-08-14")
  for(const v of ["2026-06-14","2026-08-15","2026-02-30","15/06/2026","",undefined])assert.throws(()=>collectionDate(v,now))
  // 23:30 UTC is already the next day in Botswana (UTC+2).
  assert.throws(()=>collectionDate("2026-06-15",new Date("2026-06-15T23:30:00Z")),/past/)
})
test("parcel journey follows the brief's stages; problems pause it; outcomes end it",()=>{
  const store=createStore(":memory:")
  try{
    const pay=p=>{store.confirmQuote(p.code,1);store.submitPayment(p.code,"OM-"+p.code.slice(3,12),"manual");store.verifyPayment(p.code,true)}
    const p=store.createParcel(sample);pay(p)
    const seen=[]
    for(let i=0;i<6;i++){store.progress(p.code,"manual");seen.push(store.findParcel(p.code).status)}
    assert.throws(()=>store.progress(p.code,"manual"),/proof of delivery/)                // Delivered needs proof
    assert.throws(()=>store.deliver(p.code,"manual",{receivedBy:"X",relationship:"recipient"}),/name of the person/)
    assert.throws(()=>store.deliver(p.code,"manual",{receivedBy:"Kago Molefe",relationship:"stranger"}),/who received/)
    store.deliver(p.code,"manual",{receivedBy:"Kago Molefe",relationship:"family",recordedBy:{id:null,username:"tester"}})
    seen.push(store.findParcel(p.code).status)
    assert.deepEqual(seen,["Parcel collected","Received at sorting centre","Sorted and dispatched","In transit","Received at destination hub","Out for delivery","Delivered"])
    assert.throws(()=>store.progress(p.code,"manual"))
    assert.throws(()=>store.recordIssue(p.code,"held"),/not available/)

    const q=store.createParcel(sample)
    assert.throws(()=>store.recordIssue(q.code,"held"),/not available/)   // not collected yet
    pay(q);store.progress(q.code,"manual")
    assert.throws(()=>store.recordIssue(q.code,"attempted"),/not available/) // only when out for delivery
    assert.throws(()=>store.recordIssue(q.code,"cancelled"),/not available/) // already collected
    assert.throws(()=>store.recordIssue(q.code,"bogus"),/not available/)
    store.recordIssue(q.code,"damage")
    assert.equal(store.publicParcel(q.code).exception,"damage")
    assert.throws(()=>store.progress(q.code,"manual"),/open issue/)
    assert.throws(()=>store.recordIssue(q.code,"held"),/not available/)     // one open issue at a time
    store.recordIssue(q.code,"returned")
    const returned=store.publicParcel(q.code)
    assert.equal(returned.status,"Returned to sender");assert.equal(returned.exception,null)
    assert.throws(()=>store.progress(q.code,"manual"));assert.throws(()=>store.clearIssue(q.code))
    assert.deepEqual(returned.events.slice(0,2).map(e=>e.label),["Returned to sender","Parcel under damage investigation"])

    const r=store.createParcel(sample)
    store.recordIssue(r.code,"cancelled")
    assert.equal(store.findParcel(r.code).status,"Cancelled shipment")
    assert.throws(()=>store.confirmQuote(r.code,1));assert.throws(()=>store.submitPayment(r.code,"OM-X1234","manual"))
  } finally {store.db.close()}
})
test("all 10 roles from the brief exist, and every parcel step and issue is covered by some role",()=>{
  const {ROLES,PERMISSIONS,STAGE_PERMISSION,ISSUE_PERMISSION,permissionsFor}=require("../models/roles")
  const {STAGES,EXCEPTIONS,OUTCOMES,COLLECTED}=require("../models/store")
  assert.deepEqual(Object.values(ROLES).map(r=>r.label),["Director","Administrator","Operations Manager","Branch Manager","Sorting Centre Manager","Finance Department","Customer Service","Transport Manager","Driver","Warehouse Staff"])
  for(const r of Object.values(ROLES))for(const p of r.perms)assert.ok(Object.hasOwn(PERMISSIONS,p),r.label+": "+p)
  const everyone=permissionsFor(Object.keys(ROLES))
  for(const p of Object.keys(PERMISSIONS))assert.ok(everyone.has(p),"no role has "+p)
  for(const s of STAGES.slice(COLLECTED))assert.ok(STAGE_PERMISSION[s],s)
  for(const k of [...Object.keys(EXCEPTIONS),...Object.keys(OUTCOMES)])assert.ok(ISSUE_PERMISSION[k],k)
  assert.deepEqual([...permissionsFor(["driver","warehouse"])].filter(p=>p.startsWith("stage.")).sort(),["stage.collect","stage.deliver","stage.sort","stage.transit"])
  assert.ok(!permissionsFor(["director"]).has("payments.verify"))
})
test("staff accounts: hashed passwords, unique usernames, inactive accounts and last-administrator protection",()=>{
  const store=createStore(":memory:")
  try{
    const admin=store.createUser({username:"Boss",fullName:"Boss",roles:["administrator"],password:"a-long-password-1"})
    assert.equal(admin.username,"boss");assert.equal(admin.must_change_password,1)
    assert.doesNotMatch(store.db.prepare("SELECT password_hash FROM staff_users").get().password_hash,/a-long-password-1/)
    assert.throws(()=>store.createUser({username:"boss",fullName:"X",roles:["driver"],password:"a-long-password-2"}),/taken/)
    assert.throws(()=>store.createUser({username:"x",fullName:"X",roles:["driver"],password:"a-long-password-2"}),/3–32/)
    assert.throws(()=>store.createUser({username:"xyz",fullName:"X",roles:["pilot"],password:"a-long-password-2"}),/valid roles/)
    assert.throws(()=>store.createUser({username:"xyz",fullName:"X",roles:["driver"],password:"short"}),/at least 12/)
    assert.equal(store.verifyLogin("boss","wrong-password-x"),null)
    assert.equal(store.verifyLogin("nobody","a-long-password-1"),null)
    assert.equal(store.verifyLogin(" BOSS ","a-long-password-1").id,admin.id)
    const token=store.createSession(admin.id)
    assert.ok(store.sessionUser(token).perms.has("users.manage"))
    assert.throws(()=>store.setRoles(admin.id,["driver"]),/active administrator/)
    assert.throws(()=>store.setActive(admin.id,false,admin.id),/own account/)
    const d=store.createUser({username:"drv",fullName:"Driver",roles:["driver"],password:"a-long-password-3"})
    const dToken=store.createSession(d.id)
    store.setActive(d.id,false,admin.id)
    assert.equal(store.sessionUser(dToken),null);assert.equal(store.verifyLogin("drv","a-long-password-3"),null)
    store.changeOwnPassword(admin.id,"a-long-password-1","a-new-long-password")
    assert.equal(store.sessionUser(token),null)   // changing the password ends existing sessions
    assert.equal(store.verifyLogin("boss","a-new-long-password").must_change_password,0)
  } finally {store.db.close()}
})
test("driver jobs: only active drivers; jobs end at drop-off, delivery, closure, role removal or deactivation",()=>{
  const store=createStore(":memory:")
  try{
    const admin=store.createUser({username:"boss",fullName:"Boss",roles:["administrator"],password:"a-long-password-1"})
    const d=store.createUser({username:"drv",fullName:"Driver One",roles:["driver"],password:"a-long-password-2"})
    const w=store.createUser({username:"wh1",fullName:"Warehouse",roles:["warehouse"],password:"a-long-password-3"})
    assert.deepEqual(store.listDrivers().map(x=>x.username),["drv"])
    const paid=()=>{const p=store.createParcel(sample);store.confirmQuote(p.code,1);store.submitPayment(p.code,"","demo");return p}
    const p=paid()
    assert.throws(()=>store.assignDriver(p.code,w.id),/active driver/)
    store.assignDriver(p.code,d.id)
    assert.deepEqual(store.listParcels({driverId:d.id}).map(x=>x.code),[p.code])
    store.progress(p.code,"demo");assert.equal(store.findParcel(p.code).assigned_driver_id,d.id)      // collected: still theirs
    store.progress(p.code,"demo");assert.equal(store.findParcel(p.code).assigned_driver_id,null)      // dropped at sorting centre
    for(let i=0;i<4;i++)store.progress(p.code,"demo")                                                  // ... out for delivery
    store.assignDriver(p.code,d.id);store.deliver(p.code,"demo",{receivedBy:"Gran",relationship:"recipient"})
    assert.equal(store.findParcel(p.code).status,"Delivered");assert.equal(store.findParcel(p.code).assigned_driver_id,null)
    assert.throws(()=>store.assignDriver(p.code,d.id),/closed/)

    const q=paid();store.assignDriver(q.code,d.id);store.progress(q.code,"demo");store.recordIssue(q.code,"returned")
    assert.equal(store.findParcel(q.code).assigned_driver_id,null)
    const r=paid();store.assignDriver(r.code,d.id)
    assert.equal(store.setRoles(d.id,["warehouse"]).released,1);assert.equal(store.findParcel(r.code).assigned_driver_id,null)
    store.setRoles(d.id,["driver"]);store.assignDriver(r.code,d.id)
    assert.equal(store.setActive(d.id,false,admin.id).released,1);assert.equal(store.findParcel(r.code).assigned_driver_id,null)
    assert.deepEqual(store.listDrivers(),[])
  } finally {store.db.close()}
})
test("invoices and receipts: issued at pricing and payment, numbered in order, voided on cancellation, test money excluded",()=>{
  const store=createStore(":memory:")
  try{
    const book=()=>store.createParcel(sample)
    const a=book();assert.equal(store.listInvoices().length,0)                    // nothing until the price is confirmed
    store.confirmQuote(a.code,2)
    const invA=store.getInvoice("inv-000001")
    assert.equal(invA.status,"unpaid");assert.equal(invA.amount_cents,10900);assert.match(invA.description,/Zone 2, 2\.5 kg charged \(2\.3 kg actual\)/)
    store.submitPayment(a.code,"OM-REF-1","manual")
    assert.equal(store.getInvoice("INV-000001").status,"unpaid")                  // a submitted reference is not yet money
    store.verifyPayment(a.code,true)
    const paidA=store.getInvoice("INV-000001")
    assert.equal(paidA.status,"paid");assert.equal(paidA.receipts[0].number,"RCT-000001");assert.equal(paidA.receipts[0].test,0)
    assert.equal(store.publicParcel(a.code).receipt.number,"RCT-000001")

    const b=book();store.confirmQuote(b.code,1);store.submitPayment(b.code,"OM-REF-2","manual");store.verifyPayment(b.code,false)
    assert.equal(store.getInvoice("INV-000002").status,"unpaid");assert.equal(store.getInvoice("INV-000002").receipts.length,0)
    store.recordIssue(b.code,"cancelled")
    assert.equal(store.getInvoice("INV-000002").status,"void")

    const c=book();store.confirmQuote(c.code,1);store.submitPayment(c.code,"","demo")
    assert.equal(store.getReceipt("RCT-000002").test,1)

    store.recordIssue(a.code,"cancelled")                                            // cancelled after a real payment
    const t=store.billingSummary()
    assert.equal(t.receivedCents,10900);assert.equal(t.receivedCount,1);assert.equal(t.testReceipts,1)
    assert.equal(t.outstandingCount,0);assert.equal(t.voidCount,1)
    assert.deepEqual(t.refundsToArrange.map(r=>r.number),["INV-000001"])
    assert.deepEqual(store.listInvoices("void").map(i=>i.number),["INV-000002"])
    assert.equal(store.listParcels().find(p=>p.code===c.code).invoice_number,"INV-000003")
  } finally {store.db.close()}
})
test("existing databases gain the new booking columns without losing parcels",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"rexido-")),file=path.join(dir,"old.sqlite")
  const old=new DatabaseSync(file)
  old.exec(`CREATE TABLE parcels (id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, sender_name TEXT NOT NULL, sender_email TEXT NOT NULL, sender_phone TEXT NOT NULL, recipient_name TEXT NOT NULL, recipient_phone TEXT NOT NULL, pickup TEXT NOT NULL, destination TEXT NOT NULL, kg REAL NOT NULL, billable_kg REAL NOT NULL, zone INTEGER NOT NULL, amount_cents INTEGER NOT NULL, status TEXT NOT NULL, payment_state TEXT NOT NULL DEFAULT 'unpaid', created_at TEXT NOT NULL);
    INSERT INTO parcels(code,sender_name,sender_email,sender_phone,recipient_name,recipient_phone,pickup,destination,kg,billable_kg,zone,amount_cents,status,created_at) VALUES('RX-AAAAAAAAAAAAAAAAAA','a','a@b.c','7123456','b','7234567','x','y',1,1,1,6800,'Booking received','2026-01-01T00:00:00Z'),
      ('RX-BBBBBBBBBBBBBBBBBB','a','a@b.c','7123456','b','7234567','x','y',1,1,1,6800,'Collected','2026-01-01T00:00:00Z');
    CREATE TABLE payments (id INTEGER PRIMARY KEY, parcel_id INTEGER NOT NULL, reference TEXT NOT NULL UNIQUE, amount_cents INTEGER NOT NULL, method TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL, verified_at TEXT);
    INSERT INTO payments(parcel_id,reference,amount_cents,method,state,created_at,verified_at) VALUES(2,'OM-OLD-1',6800,'Orange Money DuelaEasy','verified','2026-01-02T08:00:00Z','2026-01-02T09:00:00Z');`)
  old.close()
  const store=createStore(file)
  try{
    assert.equal(store.findParcel("RX-AAAAAAAAAAAAAAAAAA").description,"")
    assert.equal(store.findParcel("RX-BBBBBBBBBBBBBBBBBB").status,"Parcel collected")
    // Invoices and receipts are created for parcels priced or paid before invoicing existed, dated from their history.
    assert.equal(store.listInvoices().length,1)
    const oldInvoice=store.getInvoice("INV-000001")
    assert.equal(oldInvoice.code,"RX-BBBBBBBBBBBBBBBBBB");assert.equal(oldInvoice.status,"paid");assert.equal(oldInvoice.paid_at,"2026-01-02T09:00:00Z")
    assert.equal(store.getReceipt("RCT-000001").reference,"OM-OLD-1")
    const p=store.createParcel({...sample,dimensions:{length:10,width:20,height:30}})
    assert.equal(p.description,"Boxed test documents");assert.equal(p.height_cm,30);assert.equal(p.collection_date,sample.collectionDate)
  } finally {store.db.close();fs.rmSync(dir,{recursive:true,force:true})}
})

test("published rates: 60 exact half-kilo rows; round up, reject invalid weights/zones",()=>{
  assert.equal(rows.length,60)
  assert.equal(quote("0.5","1").cents,6300)
  assert.equal(quote("2.3","1").billableKg,2.5)
  assert.equal(quote("2.3","1").cents,8300)
  assert.equal(quote("30","3").cents,51100)
  for(const s of ["0","31","NaN","-2",""])assert.throws(()=>quote(s,"1"))
  assert.throws(()=>quote("1","4"))
})
test("confirmed quote, manual payment verification, duplicate reference prevention, status updates and privacy",()=>{
  const store=createStore(":memory:")
  try{
    const p=store.createParcel(sample)
    assert.throws(()=>store.submitPayment(p.code,"OM-TEST-001","manual"))
    store.confirmQuote(p.code,2)
    assert.equal(store.publicParcel(p.code).amount_cents,10900)
    store.submitPayment(p.code,"OM-TEST-001","manual")
    assert.equal(store.publicParcel(p.code).payment_state,"submitted")
    assert.throws(()=>store.progress(p.code,"manual"))
    store.verifyPayment(p.code,true)
    assert.equal(store.publicParcel(p.code).status,"Ready for collection")
    store.progress(p.code,"manual")
    assert.equal(store.publicParcel(p.code).status,"Parcel collected")
    assert.equal(store.publicParcel(p.code).sender_email,undefined)
    const q=store.createParcel(sample)
    store.confirmQuote(q.code,1)
    assert.throws(()=>store.submitPayment(q.code,"OM-TEST-001","manual"),/already/)
    store.submitPayment(q.code,"OM-TEST-002","manual")
    store.verifyPayment(q.code,false)
    assert.equal(store.publicParcel(q.code).payment_state,"rejected")
  } finally {store.db.close()}
})
test("full Express EJS flow: browse, book, sign in, confirm, demo payment, track, publish ad, inquiry", async()=>{
  const store=createStore(":memory:")
  const {app}=createApp({store,paymentMode:"demo",adminPassword:"test-password-long"})
  const server=app.listen(0,"127.0.0.1")
  await new Promise(resolve=>server.on("listening",resolve))
  const base="http://127.0.0.1:"+server.address().port
  const jar={}
  async function request(url,{method="GET",data,includeCsrf=true}={}) {
    const headers={Cookie:Object.entries(jar).map(([k,v])=>k+"="+v).join("; ")}
    let body
    if(method==="POST"){
      headers["Content-Type"]="application/x-www-form-urlencoded"
      body=new URLSearchParams()
      for(const [k,v] of Object.entries({...data,...(includeCsrf?{_csrf:jar.rexido_csrf}:{})})) for(const one of [].concat(v)) body.append(k,one)
    }
    const response=await fetch(base+url,{method,headers,body,redirect:"manual"})
    for(const cookie of response.headers.getSetCookie()){
      const first=cookie.split(";")[0];const i=first.indexOf("=");jar[first.slice(0,i)]=first.slice(i+1)
    }
    return {response,html:await response.text()}
  }
  const get=url=>request(url)
  const post=(url,data,extra={})=>request(url,{method:"POST",data,...extra})
  const passwords={}
  // Signs in; a first sign-in with a temporary password is followed by choosing a permanent one.
  async function signIn(username,password) {
    const r=await post("/staff/login",{username,password});assert.equal(r.response.status,303,"sign in "+username)
    if(r.response.headers.get("location")==="/staff/password"){
      assert.equal((await get("/staff")).response.status,303)   // nothing else until the password is changed
      const next=username+"-chosen-password"
      assert.equal((await post("/staff/password",{currentPassword:password,newPassword:next,confirmPassword:next})).response.status,303)
      password=next
    }
    passwords[username]=password
  }
  async function createAccount(username,roles) {
    const r=await post("/staff/users",{fullName:"Test "+username,username,roles});assert.equal(r.response.status,200)
    return r.html.match(/class="temp-password">([^<]+)</)[1]
  }
  try {
    for(const url of ["/","/about","/services","/rates","/zones","/branches","/business","/contact","/international","/careers","/faqs","/claims","/policies","/book","/track","/advertise","/special-quote","/staff/login"]){
      const {response,html}=await get(url);assert.equal(response.status,200,url);assert.match(html,/media="screen"/);assert.match(html,/<h1[ >]/)
      assert.match(html,/href="\/rates"[^>]*>Calculate Delivery Costs/,url);assert.match(html,/Plot 16981, Molepolole/,url)
    }
    assert.equal((await get("/rates?weight=2.3&zone=2")).response.status,200)
    assert.match((await get("/rates?weight=2.3&zone=2")).html,/P109\.00/)
    const oldQuote=await get("/services?weight=2.3&zone=2")
    assert.equal(oldQuote.response.status,301);assert.equal(oldQuote.response.headers.get("location"),"/rates?weight=2.3&zone=2")
    const enquiry={name:"Example customer",business:"",email:"person@example.test"}
    assert.equal((await post("/inquiry/contact",{...enquiry,message:"General contact question"})).response.status,201)
    assert.equal((await post("/inquiry/complaint",{...enquiry,message:"Damaged parcel report"})).response.status,201)
    const badClaim=await post("/inquiry/complaint",{...enquiry,email:"not-an-email",message:"x"})
    assert.equal(badClaim.response.status,400);assert.match(badClaim.html,/Submit a complaint or claim/)
    assert.equal((await post("/inquiry/unknown",{...enquiry,message:"x"})).response.status,404)
    assert.equal((await get("/staff")).response.status,303)
    assert.equal((await post("/book",sample,{includeCsrf:false})).response.status,403)
    const pastDate=await post("/book",{...sample,collectionDate:inDays(-1)})
    assert.equal(pastDate.response.status,400);assert.match(pastDate.html,/cannot be in the past/);assert.match(pastDate.html,/Boxed test documents/)
    assert.match((await post("/book",{...sample,length:"10"})).html,/length, width and height/)
    assert.match((await post("/book",{...sample,description:""})).html,/Parcel description is required/)
    const booked=await post("/book",{...sample,length:"40",width:"30",height:"20.5"})
    assert.equal(booked.response.status,303)
    const ref=new URL(booked.response.headers.get("location"),base).searchParams.get("code")
    assert.match(ref,/^RX-[A-F0-9]{18}$/)
    const tracking=await get("/track?code="+ref)
    assert.match(tracking.html,/Booking received/); assert.doesNotMatch(tracking.html,/sender@example\.test|Collection test address/)
    // Accounts: the first administrator comes from ADMIN_PASSWORD and must choose a new password.
    assert.equal((await post("/staff/login",{username:"admin",password:"wrong-password-here"})).response.status,401)
    const firstLogin=await post("/staff/login",{username:"Admin",password:"test-password-long"})
    assert.equal(firstLogin.response.headers.get("location"),"/staff/password")
    assert.match((await post("/staff/password",{currentPassword:"nope",newPassword:"another-long-one",confirmPassword:"another-long-one"})).html,/current password is not correct/)
    assert.match((await post("/staff/password",{currentPassword:"test-password-long",newPassword:"another-long-one",confirmPassword:"different-long-one"})).html,/do not match/)
    assert.match((await post("/staff/password",{currentPassword:"test-password-long",newPassword:"short",confirmPassword:"short"})).html,/at least 12/)
    assert.equal((await post("/staff/password",{currentPassword:"test-password-long",newPassword:"admin-chosen-password",confirmPassword:"admin-chosen-password"})).response.status,303)
    passwords.admin="admin-chosen-password"
    assert.equal((await get("/staff/users")).response.status,200)
    const branchTemp=await createAccount("branch.mgr",["branch_manager"])
    const driverTemp=await createAccount("driver1",["driver"])
    const financeTemp=await createAccount("cash.fin",["finance","customer_service"])
    assert.match((await post("/staff/users",{fullName:"Dup",username:"driver1",roles:["driver"]})).html,/already taken/)
    assert.match((await post("/staff/users",{fullName:"No role",username:"norole"})).html,/at least one role/)
    assert.match((await post("/staff/users/1/roles",{roles:["director"]})).html,/At least one active administrator/)
    assert.equal((await post("/staff/parcel/"+ref+"/confirm",{zone:"2"})).response.status,403)   // administrators do not price parcels

    await signIn("branch.mgr",branchTemp)
    assert.equal((await get("/staff/users")).response.status,403)
    const dash=await get("/staff")
    assert.equal(dash.response.status,200)
    assert.match(dash.html,/Boxed test documents/);assert.match(dash.html,new RegExp("Collect on <strong>"+sample.collectionDate));assert.match(dash.html,/40 × 30 × 20\.5 cm/)
    assert.doesNotMatch(tracking.html,/Boxed test documents/)
    assert.equal((await post("/staff/parcel/"+ref+"/confirm",{zone:"2"})).response.status,303)
    const checkout=await get("/payment/"+ref);assert.equal(checkout.response.status,200);assert.match(checkout.html,/no real money/);assert.match(checkout.html,/P109\.00/)
    assert.equal((await post("/payment/"+ref,{})).response.status,303)
    const paidTracking=(await get("/track?code="+ref)).html
    assert.match(paidTracking,/Test payment only/);assert.match(paidTracking,new RegExp('href="/receipt/'+ref+'"'))
    const publicReceipt=await get("/receipt/"+ref)
    assert.equal(publicReceipt.response.status,200);assert.match(publicReceipt.html,/TEST RECEIPT/);assert.match(publicReceipt.html,/P109\.00/)
    assert.doesNotMatch(publicReceipt.html,/Sample Sender|sender@example|Collection test address|DEMO-/)   // no personal data or full reference
    assert.match(publicReceipt.html,/media="print"/);assert.match(publicReceipt.html,/\/js\/print\.js/)
    assert.equal((await get("/receipt/RX-000000000000000000")).response.status,404)
    assert.equal((await get("/receipt/not-a-code")).response.status,404)
    assert.equal((await post("/payment/"+ref,{})).response.status,400)
    // Driver jobs: a manager assigns the parcel; the driver sees and updates only their own jobs.
    const driverId=store.listUsers().find(u=>u.username==="driver1").id
    const other=store.createParcel({...sample,pickup:"Other parcel pickup"});store.confirmQuote(other.code,1);store.submitPayment(other.code,"","demo")
    assert.match((await post("/staff/parcel/"+ref+"/assign",{driver:String(store.listUsers().find(u=>u.username==="cash.fin").id)})).html,/Choose an active driver/)
    assert.equal((await post("/staff/parcel/"+ref+"/assign",{driver:String(driverId)})).response.status,303)
    assert.match((await get("/staff")).html,/Driver: <strong>Test driver1<\/strong>/)
    await signIn("driver1",driverTemp)
    const driverDash=(await get("/staff")).html
    assert.match(driverDash,/My jobs \(1\)/);assert.match(driverDash,/Collection test address/);assert.match(driverDash,/Open in maps/)
    assert.doesNotMatch(driverDash,/Other parcel pickup/)
    assert.match(driverDash,/Mark as Parcel collected/);assert.doesNotMatch(driverDash,/Confirm quote|Record a problem|Save driver/)
    assert.equal((await post("/staff/parcel/"+other.code+"/progress",{})).response.status,403)   // not their job
    assert.equal((await post("/staff/parcel/"+ref+"/assign",{driver:""})).response.status,403)    // drivers cannot assign
    assert.equal((await post("/staff/parcel/"+ref+"/progress",{})).response.status,303)        // driver collects
    assert.equal((await post("/staff/parcel/"+ref+"/progress",{})).response.status,403)        // but cannot record sorting
    assert.equal((await post("/staff/parcel/"+ref+"/issue",{issue:"held"})).response.status,403)
    assert.equal((await post("/staff/inquiries/1/resolve",{})).response.status,403)
    assert.equal((await get("/staff/audit")).response.status,403)
    assert.equal((await get("/staff/invoices")).response.status,403)                  // drivers do not see billing
    assert.equal(store.findParcel(ref).status,"Parcel collected")
    await signIn("branch.mgr",passwords["branch.mgr"])
    assert.equal((await post("/staff/parcel/"+ref+"/progress",{})).response.status,303)   // received at sorting centre
    assert.equal(store.findParcel(ref).assigned_driver_id,null)                              // which ends the collection job
    for(let i=0;i<4;i++)assert.equal((await post("/staff/parcel/"+ref+"/progress",{})).response.status,303)
    const outForDelivery=await get("/track?code="+ref)
    assert.match(outForDelivery.html,/aria-current="step">Out for delivery/)
    assert.equal((await post("/staff/parcel/"+ref+"/issue",{issue:"unavailable"})).response.status,303)
    assert.match((await get("/track?code="+ref)).html,/Recipient unavailable\.<\/strong>/)
    assert.match((await post("/staff/parcel/"+ref+"/progress",{})).html,/Resolve the open issue/)
    assert.equal((await post("/staff/parcel/"+ref+"/issue",{issue:"cancelled"})).response.status,400)
    assert.equal((await post("/staff/parcel/"+ref+"/issue/clear",{})).response.status,303)
    // Delivering: the dashboard shows the proof-of-delivery form; images are checked by their contents.
    const podDash=(await get("/staff")).html
    assert.match(podDash,/action="\/staff\/parcel\/[A-Z0-9-]+\/deliver"/);assert.match(podDash,/\/js\/pod\.js/)
    assert.match((await post("/staff/parcel/"+ref+"/progress",{})).html,/Record proof of delivery/)
    assert.match((await post("/staff/parcel/"+ref+"/deliver",{receivedBy:"Gran Example",relationship:"family",photo:"data:image/jpeg;base64,"+Buffer.from("<script>alert(1)</script>").toString("base64")})).html,/must be a JPEG or PNG/)
    assert.match((await post("/staff/parcel/"+ref+"/deliver",{receivedBy:"Gran Example",relationship:"family",signature:"data:image/png;base64,"+"A".repeat(500*1024)})).html,/too large/)
    assert.equal((await post("/staff/parcel/"+ref+"/deliver",{receivedBy:"Gran Example",relationship:"family",signature:"data:image/png;base64,iVBORw0KGgoBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB",photo:"data:image/jpeg;base64,/9j/4AICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAg=="})).response.status,303)
    const podPage=await get("/staff/parcel/"+ref+"/delivery")
    assert.equal(podPage.response.status,200);assert.match(podPage.html,/Gran Example/);assert.match(podPage.html,/Family member/);assert.match(podPage.html,/delivery\/signature"/)
    const sig=await fetch(base+"/staff/parcel/"+ref+"/delivery/signature",{headers:{Cookie:Object.entries(jar).map(([k,v])=>k+"="+v).join("; ")}})
    assert.equal(sig.status,200);assert.equal(sig.headers.get("content-type"),"image/png");assert.match(sig.headers.get("cache-control"),/no-store/)
    assert.equal((await fetch(base+"/staff/parcel/"+ref+"/delivery/photo",{redirect:"manual"})).status,303)   // signed-out visitors are sent to sign in
    assert.equal((await get("/staff/parcel/"+ref+"/delivery/other")).response.status,404)
    const delivered=await get("/track?code="+ref)
    assert.match(delivered.html,/Proof of delivery was recorded/);assert.doesNotMatch(delivered.html,/Gran Example/)   // no name on the public page
    assert.match(delivered.html,/Delivered/);assert.match(delivered.html,/Issue resolved: recipient unavailable/);assert.doesNotMatch(delivered.html,/class="notice" role="status"/)
    assert.equal((await post("/staff/ads",{kind:"sponsored",title:"Blocked",description:"Branch managers cannot publish ads",url:""})).response.status,403)
    await signIn("cash.fin",financeTemp)
    const finDash=(await get("/staff")).html
    assert.match(finDash,/Verified payments/);assert.match(finDash,/Damaged parcel report/);assert.doesNotMatch(finDash,/Mark as /)
    const invoiceList=(await get("/staff/invoices")).html
    assert.match(invoiceList,/Test receipts \(not counted\)/)
    const invoiceNumber=store.listParcels().find(p=>p.code===ref).invoice_number
    const invoicePage=await get("/staff/invoices/"+invoiceNumber)
    assert.equal(invoicePage.response.status,200);assert.match(invoicePage.html,/Sample Sender/);assert.match(invoicePage.html,/PAID/);assert.match(invoicePage.html,/Amount due<\/th><td class="num">P0\.00/)
    assert.equal((await get("/staff/invoices/INV-999999")).response.status,404)
    assert.equal((await get("/staff/receipts/RCT-000001")).response.status,200)
    await signIn("admin",passwords.admin)
    assert.equal((await post("/staff/ads",{kind:"sponsored",title:"Sample sponsor",description:"Example test listing",url:"https://example.com"})).response.status,303)
    assert.match((await get("/")).html,/Sample sponsor/)
    assert.equal((await post("/staff/ads",{kind:"sponsored",title:"Unsafe link",description:"Must not publish",url:"javascript:alert(1)"})).response.status,400)
    assert.equal((await post("/inquiry/advertising",{name:"Example customer",business:"Test business",email:"person@example.test",message:"Request a sponsored placement"})).response.status,201)
    const staffView=(await get("/staff")).html
    assert.match(staffView,/Request a sponsored placement/);assert.match(staffView,/complaint or claim/);assert.match(staffView,/Damaged parcel report/)
    const log=(await get("/staff/audit")).html
    for(const s of ["Driver assigned","Sign-in failed","Password changed","Account created","Quote confirmed","Status updated","Issue recorded","Issue resolved","Advertisement published"])assert.match(log,new RegExp(s),s)
    assert.match(log,/driver1<\/td><td>Status updated<\/td><td class="tracking-code">RX-[A-F0-9]{18}<\/td><td>Parcel collected/)
    // Deactivated staff can no longer sign in; resetting a password issues a new temporary one.
    assert.equal((await post("/staff/users/"+driverId+"/active",{active:"0"})).response.status,303)
    assert.match((await post("/staff/users/1/active",{active:"0"})).html,/cannot deactivate your own account/)
    const resetTemp=(await post("/staff/users/"+store.listUsers().find(u=>u.username==="branch.mgr").id+"/reset",{})).html.match(/class="temp-password">([^<]+)</)[1]
    assert.equal((await post("/staff/login",{username:"driver1",password:passwords.driver1})).response.status,401)
    assert.equal((await post("/staff/login",{username:"branch.mgr",password:passwords["branch.mgr"]})).response.status,401)
    assert.equal((await post("/staff/login",{username:"branch.mgr",password:resetTemp})).response.headers.get("location"),"/staff/password")
    // Many successful sign-ins above did not count; repeated wrong passwords from one address are blocked.
    const statuses=[];for(let i=0;i<10;i++)statuses.push((await post("/staff/login",{username:"admin",password:"guess-"+i+"-password"})).response.status)
    assert.ok(statuses.includes(401) && statuses.at(-1)===429,statuses.join(","))
    assert.equal((await post("/staff/logout",{})).response.status,303)
    assert.equal((await get("/staff")).response.status,303)
  } finally {await new Promise(resolve=>server.close(resolve));store.db.close()}
})
test("production refuses demo and manual mode without actual merchant code",()=>{
  assert.throws(()=>createApp({production:true,paymentMode:"demo"}),/cannot run/)
  assert.throws(()=>createApp({paymentMode:"manual"}),/merchant code/)
})
// A minimal browser: keeps its own cookies and sends the CSRF token with every form.
function client(base) {
  const jar={}
  async function request(url,{method="GET",data}={}) {
    const headers={Cookie:Object.entries(jar).map(([k,v])=>k+"="+v).join("; ")}
    let body
    if(method==="POST"){
      headers["Content-Type"]="application/x-www-form-urlencoded"
      body=new URLSearchParams()
      for(const [k,v] of Object.entries({...data,_csrf:jar.rexido_csrf})) for(const one of [].concat(v)) body.append(k,one)
    }
    const response=await fetch(base+url,{method,headers,body,redirect:"manual"})
    for(const cookie of response.headers.getSetCookie()){const first=cookie.split(";")[0];const i=first.indexOf("=");jar[first.slice(0,i)]=first.slice(i+1)}
    return {status:response.status,location:response.headers.get("location"),html:await response.text()}
  }
  return {jar,get:url=>request(url),post:(url,data)=>request(url,{method:"POST",data}),start:()=>request("/")}
}
test("customer accounts: register, book while signed in, saved addresses, own shipments and invoices only", async()=>{
  const store=createStore(":memory:")
  const {app}=createApp({store,paymentMode:"demo",adminPassword:"test-password-long"})
  const server=app.listen(0,"127.0.0.1")
  await new Promise(resolve=>server.on("listening",resolve))
  const base="http://127.0.0.1:"+server.address().port
  try {
    const alice=client(base),bob=client(base),guest=client(base)
    await alice.start();await bob.start();await guest.start()
    const reg={fullName:"Alice Example",email:"Alice@Example.test",phone:"71111111",password:"alice-long-password",confirmPassword:"alice-long-password"}
    assert.match((await alice.post("/account/register",{...reg,confirmPassword:"different-password"})).html,/do not match/)
    assert.match((await alice.post("/account/register",{...reg,password:"short",confirmPassword:"short"})).html,/at least 12/)
    const registered=await alice.post("/account/register",{...reg,next:"//evil.example/steal"})
    assert.equal(registered.status,303);assert.equal(registered.location,"/account")   // off-site destinations are ignored
    assert.match((await bob.post("/account/register",{...reg,email:"alice@example.test"})).html,/already exists/)
    assert.equal((await bob.post("/account/register",{...reg,fullName:"Bob Example",email:"bob@example.test"})).status,303)

    assert.match((await alice.get("/")).html,/href="\/account">My account/)
    const loginRedirect=await guest.get("/account")
    assert.equal(loginRedirect.status,303);assert.equal(loginRedirect.location,"/account/login?next=%2Faccount")

    // Booking while signed in: details pre-filled, booking linked, addresses saved.
    const form=(await alice.get("/book")).html
    assert.match(form,/value="Alice Example"/);assert.match(form,/value="alice@example.test"/);assert.match(form,/Save this delivery address/)
    const booking={...sample,senderName:"Alice Example",email:"alice@example.test",recipientName:"Gran",recipientPhone:"72222222",pickup:"Plot 1, Molepolole",destination:"Plot 9, Thamaga",saveFrom:"yes",saveTo:"yes"}
    const booked=await alice.post("/book",booking)
    const code=new URL(booked.location,base).searchParams.get("code")
    const aliceId=store.findParcel(code).customer_id
    assert.ok(aliceId)
    const saved=store.listAddresses(aliceId)
    assert.deepEqual(saved.map(a=>a.label).sort(),["Plot 1","Plot 9"])
    await alice.post("/book",booking)                                                    // saving the same addresses again keeps one copy
    assert.equal(store.listAddresses(aliceId).length,2)

    // A guest booking with Alice's email is NOT linked to her account.
    const guestBooked=await guest.post("/book",{...sample,email:"alice@example.test",pickup:"Guest pickup place"})
    const guestCode=new URL(guestBooked.location,base).searchParams.get("code")
    assert.equal(store.findParcel(guestCode).customer_id,null)
    const home=(await alice.get("/account")).html
    assert.match(home,new RegExp(code));assert.doesNotMatch(home,new RegExp(guestCode))
    assert.doesNotMatch((await bob.get("/account")).html,new RegExp(code))

    // Repeat a booking and use saved addresses; other people's records are ignored.
    assert.match((await alice.get("/book?repeat="+code)).html,/Plot 9, Thamaga/)
    assert.doesNotMatch((await bob.get("/book?repeat="+code)).html,/Plot 9, Thamaga/)
    const gran=saved.find(a=>a.label==="Plot 9")
    assert.match((await alice.get("/book?to="+gran.id)).html,/value="Gran"/)
    assert.doesNotMatch((await bob.get("/book?to="+gran.id)).html,/value="Gran"/)
    assert.equal((await bob.post("/account/addresses/"+gran.id+"/delete",{})).status,404)
    assert.match((await alice.post("/account/addresses",{label:"Office",contactName:"Alice",contactPhone:"bad",address:"Main Mall"})).html,/valid contact phone/)
    assert.equal((await alice.post("/account/addresses",{label:"Office",contactName:"Alice",contactPhone:"71111111",address:"Main Mall"})).status,303)
    assert.equal((await alice.post("/account/addresses/"+gran.id+"/delete",{})).status,303)
    assert.deepEqual(store.listAddresses(aliceId).map(a=>a.label).sort(),["Office","Plot 1"])

    // Invoices and receipts: visible to their owner only.
    store.confirmQuote(code,1);store.submitPayment(code,"","demo")
    const parcelRow=store.customerParcels(aliceId).find(p=>p.code===code)
    const invoice=await alice.get("/account/invoices/"+parcelRow.invoice_number)
    assert.equal(invoice.status,200);assert.match(invoice.html,/Alice Example/);assert.match(invoice.html,/href="\/account\/receipts\/RCT-/)
    assert.equal((await alice.get("/account/receipts/"+parcelRow.receipt_number)).status,200)
    assert.equal((await bob.get("/account/invoices/"+parcelRow.invoice_number)).status,404)
    assert.equal((await bob.get("/account/receipts/"+parcelRow.receipt_number)).status,404)
    assert.match((await alice.get("/account")).html,/Receipt<\/a>/)

    // Proof of delivery: the account owner can open it and its images; nobody else can.
    for(let i=0;i<6;i++)store.progress(code,"demo")
    store.deliver(code,"demo",{receivedBy:"Gran Example",relationship:"recipient",signature:{type:"image/png",data:Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),Buffer.alloc(20)])}})
    assert.match((await alice.get("/account")).html,new RegExp('href="/account/shipments/'+code+'/delivery"'))
    const pod=await alice.get("/account/shipments/"+code+"/delivery")
    assert.equal(pod.status,200);assert.match(pod.html,/Gran Example/);assert.match(pod.html,/PROOF OF DELIVERY/)
    assert.equal((await alice.get("/account/shipments/"+code+"/delivery/signature")).status,200)
    assert.equal((await alice.get("/account/shipments/"+code+"/delivery/photo")).status,404)   // none was taken
    assert.equal((await bob.get("/account/shipments/"+code+"/delivery")).status,404)
    assert.equal((await bob.get("/account/shipments/"+code+"/delivery/signature")).status,404)
    // Only signed-in staff may send a large proof-of-delivery form.
    assert.equal((await guest.post("/staff/parcel/"+code+"/deliver",{receivedBy:"x".repeat(40*1024)})).status,413)

    // Settings, password change (signs out other sessions), sign-in and sign-out.
    assert.equal((await alice.post("/account/settings",{fullName:"Alice B. Example",phone:"73333333"})).status,303)
    assert.match((await alice.get("/account/settings?saved=1")).html,/details have been saved/)
    const aliceLaptop=client(base);await aliceLaptop.start()
    assert.equal((await aliceLaptop.post("/account/login",{email:"ALICE@example.test",password:"wrong-password-x"})).status,401)
    const laptopLogin=await aliceLaptop.post("/account/login",{email:"ALICE@example.test",password:"alice-long-password",next:"/book"})
    assert.equal(laptopLogin.location,"/book")
    assert.match((await alice.post("/account/password",{currentPassword:"alice-long-password",newPassword:"alice-new-password",confirmPassword:"alice-new-password"})).html,/password has been changed/)
    assert.equal((await aliceLaptop.get("/account")).status,303)                       // signed out on the other device
    assert.equal((await alice.get("/account")).status,200)                             // still signed in here
    assert.equal((await alice.post("/account/logout",{})).status,303)
    assert.equal((await alice.get("/account")).status,303)
    // Staff and customer sign-ins are separate.
    assert.equal((await alice.post("/staff/login",{username:"alice@example.test",password:"alice-new-password"})).status,401)
  } finally {await new Promise(resolve=>server.close(resolve));store.db.close()}
})
test("fleet records: vehicles, one vehicle per driver, odometer only goes up, alerts for expiry and service", ()=>{
  const store=createStore(":memory:")
  const today="2026-06-01"
  const drv=store.createUser({username:"driver1",fullName:"Driver One",roles:["driver"],password:"driver-password-1"})
  const drv2=store.createUser({username:"driver2",fullName:"Driver Two",roles:["driver"],password:"driver-password-2"})
  const clerk=store.createUser({username:"clerk1",fullName:"Clerk One",roles:["customer_service"],password:"clerk-password-1"})
  assert.throws(()=>store.addVehicle({registration:"",description:"Van",kind:"van"}),/registration/)
  assert.throws(()=>store.addVehicle({registration:"B 1 AAA",description:"Van",kind:"boat"}),/vehicle type/)
  assert.throws(()=>store.addVehicle({registration:"B 1 AAA",description:"Van",kind:"van",insuranceExpiry:"2026-02-30"}),/valid date/)
  const van=store.addVehicle({registration:"b 1  aaa",description:"Toyota Quantum",kind:"van",odometerKm:"10,000",insuranceExpiry:"2026-06-20",licenceExpiry:"2026-05-01",serviceDueKm:"10400"})
  assert.equal(van.registration,"B 1 AAA");assert.equal(van.odometer_km,10000)
  assert.throws(()=>store.addVehicle({registration:"B 1 AAA",description:"Other",kind:"car"}),/already exists/)
  const bakkie=store.addVehicle({registration:"B 2 BBB",description:"Isuzu D-Max",kind:"bakkie"})

  // Only active drivers; one vehicle per driver (allocating moves them).
  assert.throws(()=>store.allocateVehicle(van.id,clerk.id),/active driver/)
  store.allocateVehicle(van.id,drv.id)
  assert.equal(store.vehicleForDriver(drv.id).id,van.id)
  store.allocateVehicle(bakkie.id,drv.id)
  assert.equal(store.getVehicle(van.id).driver_id,null);assert.equal(store.vehicleForDriver(drv.id).id,bakkie.id)
  // Retiring frees the driver; retired vehicles cannot be allocated and give no alerts.
  store.allocateVehicle(van.id,drv2.id)
  store.updateVehicle(bakkie.id,{registration:"B 2 BBB",description:"Isuzu D-Max",kind:"bakkie",status:"retired"})
  assert.equal(store.vehicleForDriver(drv.id),null)
  assert.throws(()=>store.allocateVehicle(bakkie.id,drv.id),/retired/)

  // Log: drivers may only log fuel, odometer and issues; readings cannot go backwards or be in the future.
  const opts={allowedKinds:["fuel","odometer","issue"],today}
  assert.throws(()=>store.addRecord(van.id,{kind:"repair",recordDate:today,description:"Brakes"},drv2,opts),/Choose what/)
  assert.throws(()=>store.addRecord(van.id,{kind:"odometer",recordDate:today,odometerKm:"9999"},drv2,opts),/cannot be lower/)
  assert.throws(()=>store.addRecord(van.id,{kind:"odometer",recordDate:"2026-06-02",odometerKm:"10100"},drv2,opts),/future/)
  assert.throws(()=>store.addRecord(van.id,{kind:"fuel",recordDate:today},drv2,opts),/Litres is required/)
  assert.throws(()=>store.addRecord(van.id,{kind:"issue",recordDate:today},drv2,opts),/Describe/)
  store.addRecord(van.id,{kind:"fuel",recordDate:today,litres:"45.5",cost:"700.50",odometerKm:"10150"},drv2,opts)
  store.addRecord(van.id,{kind:"issue",recordDate:today,description:"Left mirror cracked"},drv2,opts)
  assert.throws(()=>store.addRecord(van.id,{kind:"inspection",recordDate:today},drv2,{today}),/passed or failed/)
  store.addRecord(van.id,{kind:"service",recordDate:today,cost:"1200",description:"Oil and filters"},clerk,{today})
  assert.equal(store.getVehicle(van.id).odometer_km,10150)
  const costs=store.vehicleCosts(van.id,"2026-01-01")
  assert.deepEqual([costs.litres,costs.fuel_cents,costs.other_cents],[45.5,70050,120000])

  // Alerts: expired disc, insurance soon, service within 500 km, open issue, missing driver licence.
  store.setDriverLicence(drv2.id,{licenceClass:"c1",licenceExpiry:"2026-06-10"})
  assert.throws(()=>store.setDriverLicence(clerk.id,{licenceExpiry:"2027-01-01"}),/Choose a driver/)
  const alerts=store.fleetAlerts(today).map(a=>a.level+": "+a.text)
  assert.ok(alerts.includes("overdue: B 1 AAA: vehicle licence expired on 2026-05-01"))
  assert.ok(alerts.includes("soon: B 1 AAA: insurance expires in 19 days (2026-06-20)"))
  assert.ok(alerts.includes("soon: B 1 AAA: service due in 250 km"))
  assert.ok(alerts.includes("overdue: B 1 AAA: issue reported by driver2 – Left mirror cracked"))
  assert.ok(alerts.includes("soon: Driver One: no driving licence expiry on file"))
  assert.ok(alerts.includes("soon: Driver Two: driving licence expires in 9 days (2026-06-10)"))
  assert.ok(!alerts.some(a=>a.includes("B 2 BBB")))
  assert.equal(store.fleetAlerts(today)[0].level,"overdue")
  const issue=store.listRecords(van.id).find(r=>r.kind==="issue")
  store.resolveIssue(van.id,issue.id)
  assert.throws(()=>store.resolveIssue(van.id,issue.id),/already resolved/)
  assert.ok(!store.fleetAlerts(today).some(a=>a.text.includes("mirror")))

  // Losing the Driver role or being deactivated frees the vehicle.
  store.setRoles(drv2.id,["warehouse"])
  assert.equal(store.getVehicle(van.id).driver_id,null)
  store.allocateVehicle(van.id,drv.id)
  store.setActive(drv.id,false,null)
  assert.equal(store.getVehicle(van.id).driver_id,null)
})

test("fleet pages: managers manage, drivers see and log only their own vehicle, others are refused", async()=>{
  const store=createStore(":memory:")
  const {app}=createApp({store,paymentMode:"demo",adminPassword:"test-password-long"})
  const server=app.listen(0,"127.0.0.1")
  await new Promise(resolve=>server.on("listening",resolve))
  const base="http://127.0.0.1:"+server.address().port
  try {
    for(const [username,roles] of [["transport1",["transport_manager"]],["finance1",["finance"]],["driver1",["driver"]],["driver2",["driver"]],["clerk1",["customer_service"]]])
      store.createUser({username,fullName:username.replace(/\d/," ").trim(),roles,password:username+"-password-long",mustChange:false})
    const signIn=async username=>{const c=client(base);await c.get("/staff/login");const r=await c.post("/staff/login",{username,password:username+"-password-long"});assert.equal(r.status,303);return c}
    const tm=await signIn("transport1"),fin=await signIn("finance1"),d1=await signIn("driver1"),d2=await signIn("driver2"),clerk=await signIn("clerk1")

    assert.match((await tm.get("/staff")).html,/href="\/staff\/fleet"/)
    assert.equal((await clerk.get("/staff/fleet")).status,403)
    assert.doesNotMatch((await clerk.get("/staff")).html,/staff\/fleet/)
    assert.match((await tm.post("/staff/fleet",{registration:"B 9",description:"",kind:"van"})).html,/registration number|make and model/)
    const added=await tm.post("/staff/fleet",{registration:"B 123 ABC",description:"Toyota Quantum",kind:"van",odometerKm:"5000",insuranceExpiry:inDays(-1)})
    assert.equal(added.status,303)
    const page=added.location, id=page.split("/").pop()
    assert.match((await tm.get("/staff/fleet")).html,/B 123 ABC: insurance expired/)
    assert.match((await tm.get("/staff")).html,/Fleet:<\/strong> 1 item needs action now/)

    // Finance can view but not change.
    assert.equal((await fin.get(page)).status,200)
    assert.equal((await fin.post("/staff/fleet",{registration:"B 1 X",description:"x",kind:"car"})).status,403)
    assert.equal((await fin.post(page+"/allocate",{driver:"1"})).status,403)

    // Drivers: nothing allocated yet; then only their own vehicle and only driver entries.
    assert.match((await d1.get("/staff/fleet/mine")).html,/No vehicle allocated/)
    const driverId=store.listDrivers().find(d=>d.username==="driver1").id
    assert.equal((await tm.post(page+"/allocate",{driver:String(driverId)})).status,303)
    assert.equal((await d1.get("/staff/fleet/mine")).location,page)
    assert.match((await d1.get("/staff")).html,/Your vehicle:<\/strong> B 123 ABC/)
    const own=await d1.get(page)
    assert.equal(own.status,200);assert.doesNotMatch(own.html,/value="repair"/);assert.doesNotMatch(own.html,/Vehicle details/)
    assert.equal((await d2.get(page)).status,403)
    assert.equal((await d2.post(page+"/records",{kind:"fuel",recordDate:inDays(0),litres:"10"})).status,403)
    assert.equal((await d1.get("/staff/fleet")).status,403)
    assert.match((await d1.post(page+"/records",{kind:"repair",recordDate:inDays(0),description:"Brakes"})).html,/Choose what you are recording/)
    assert.match((await d1.post(page+"/records",{kind:"odometer",recordDate:inDays(0),odometerKm:"4000"})).html,/cannot be lower/)
    assert.equal((await d1.post(page+"/records",{kind:"issue",recordDate:inDays(0),description:"Warning light on"})).status,303)
    assert.equal((await d1.post(page+"/records/1/resolve",{})).status,403)
    assert.equal((await tm.post(page+"/records/1/resolve",{})).status,303)
    assert.equal((await tm.get("/staff/fleet/999")).status,404)
    assert.equal((await tm.post("/staff/fleet/drivers/"+driverId+"/licence",{licenceClass:"C1",licenceExpiry:inDays(200)})).status,303)
    assert.match((await tm.post("/staff/fleet/drivers/"+driverId+"/licence",{licenceExpiry:"tomorrow"})).html,/valid date/)
    assert.match((await tm.get("/staff/fleet")).html,new RegExp(inDays(200)))
    assert.equal((await tm.post(page,{registration:"B 123 ABC",description:"Toyota Quantum",kind:"van",status:"retired"})).status,303)
    assert.equal(store.getVehicle(id).driver_id,null)
    assert.match((await d1.get("/staff/fleet/mine")).html,/No vehicle allocated/)

    const actions=store.listAudit().map(a=>a.action)
    for(const a of ["Vehicle added","Vehicle updated","Driving licence updated","Vehicle allocated","Fleet record added","Vehicle issue resolved"]) assert.ok(actions.includes(a),a)
    assert.ok(id)
  } finally { server.close() }
})
test("reports: date ranges in Botswana time, bookings, problems, deliveries per person, money and safe CSV", ()=>{
  const {parseRange,toCsv}=require("../models/reports")
  // Ranges: presets, the default, and rejected input.
  assert.deepEqual([parseRange({range:"last_month"},"2026-01-15").from,parseRange({range:"last_month"},"2026-01-15").to],["2025-12-01","2025-12-31"])
  assert.deepEqual([parseRange({},"2026-03-09").from,parseRange({},"2026-03-09").to],["2026-03-01","2026-03-09"])
  assert.match(parseRange({from:"2026-02-30",to:"2026-03-01"},"2026-03-09").error,/both dates/)
  assert.match(parseRange({from:"2026-03-02",to:"2026-03-01"},"2026-03-09").error,/on or before/)
  assert.match(parseRange({from:"2023-01-01",to:"2026-03-01"},"2026-03-09").error,/two years/)
  assert.equal(parseRange({from:"2026-01-01",to:"2026-01-31"},"2026-03-09").error,null)
  assert.equal(toCsv(["a"],[["=HYPERLINK(1)"],['say "hi"'],[null]]),'"a"\r\n"\'=HYPERLINK(1)"\r\n"say ""hi"""\r\n""\r\n')

  const store=createStore(":memory:")
  try{
    const drv=store.createUser({username:"drv",fullName:"Driver One",roles:["driver"],password:"a-long-password-2"})
    const paid=zone=>{const p=store.createParcel(sample);store.confirmQuote(p.code,zone);store.submitPayment(p.code,"","demo");return p}
    const a=paid(1),b=paid(2),c=paid(2)
    store.assignDriver(a.code,drv.id);store.progress(a.code,"demo");store.audit(drv,"Status updated",a.code,"Parcel collected")
    for(let i=0;i<5;i++)store.progress(a.code,"demo")
    store.assignDriver(a.code,drv.id);store.deliver(a.code,"demo",{receivedBy:"Gran",relationship:"recipient",recordedBy:drv})
    store.progress(b.code,"demo");store.recordIssue(b.code,"damage")
    store.recordIssue(c.code,"cancelled")
    // Booked at 23:30 UTC on 31 May = 01:30 on 1 June in Botswana.
    const d=store.createParcel(sample);store.db.prepare("UPDATE parcels SET created_at='2026-05-31T23:30:00.000Z' WHERE code=?").run(d.code)
    const e=store.createParcel(sample);store.db.prepare("UPDATE parcels SET created_at='2026-05-31T21:30:00.000Z' WHERE code=?").run(e.code)
    assert.deepEqual(store.reportRows({from:"2026-06-01",to:"2026-06-01"}).map(r=>r.code),[d.code])
    assert.deepEqual(store.reportRows({from:"2026-05-31",to:"2026-05-31"}).map(r=>r.code),[e.code])

    const today=botswanaDate(), r=store.report({from:today,to:today})
    assert.equal(r.bookings.n,3)
    const price=z=>store.findParcel(z.code).amount_cents
    assert.equal(r.bookings.value_cents,price(a)+price(b))                         // cancelled parcels have no value
    assert.deepEqual(r.byZone.map(z=>[z.zone,z.n]),[[1,1],[2,2]])
    assert.deepEqual([r.byStatus["Delivered"],r.byStatus["Parcel collected"],r.byStatus["Cancelled shipment"]],[1,1,1])
    assert.deepEqual(r.openIssues,[{label:"Parcel under damage investigation",n:1}])
    assert.deepEqual(r.problems.map(p=>p.label).sort(),["Cancelled shipment","Parcel under damage investigation"])
    assert.equal(r.deliveries.n,1);assert.deepEqual(r.deliveryTimes.map(t=>[t.bucket,t.n]),[["Same day",1]])
    assert.deepEqual(r.staffWork,[{name:"Driver One",username:"drv",collections:1,deliveries:1,openJobs:0}])
    assert.equal(r.money.length,1);assert.equal(r.money[0].invoices,3)            // c was paid before cancelling, so its invoice stands
    assert.equal(r.money[0].received_cents,0)                                     // demo receipts are test money
    const rows=store.reportRows({from:today,to:today})
    assert.equal(rows.length,3)
    assert.equal(rows.find(x=>x.code===a.code).driver,null)                        // the job ended at delivery
    assert.equal(rows.find(x=>x.code===a.code).delivered,today)
    assert.equal(rows.find(x=>x.code===b.code).exception,"Parcel under damage investigation")
    assert.ok(!JSON.stringify(rows).includes(sample.senderName)&&!JSON.stringify(rows).includes(sample.recipientPhone))
  } finally {store.db.close()}
})

test("reports page: managers see it and can download the CSV; other roles are refused", async()=>{
  const store=createStore(":memory:")
  const {app}=createApp({store,paymentMode:"demo",adminPassword:"test-password-long"})
  const server=app.listen(0,"127.0.0.1")
  await new Promise(resolve=>server.on("listening",resolve))
  const base="http://127.0.0.1:"+server.address().port
  try {
    for(const [username,roles] of [["director1",["director"]],["driver1",["driver"]]])
      store.createUser({username,fullName:username,roles,password:username+"-password-long",mustChange:false})
    const signIn=async username=>{const c=client(base);await c.get("/staff/login");await c.post("/staff/login",{username,password:username+"-password-long"});return c}
    const boss=await signIn("director1"),drv=await signIn("driver1")
    const p=store.createParcel({...sample,senderName:"=Formula Sender"});store.confirmQuote(p.code,3)

    assert.match((await boss.get("/staff")).html,/href="\/staff\/reports"/)
    const page=await boss.get("/staff/reports?range=days30")
    assert.equal(page.status,200);assert.match(page.html,/Last 30 days/);assert.match(page.html,/Zone 3/);assert.match(page.html,/Fleet costs/)
    assert.match((await boss.get("/staff/reports?from=2026-05-02&to=2026-05-01")).html,/on or before/)
    const csv=await fetch(base+"/staff/reports.csv?from="+inDays(-1)+"&to="+inDays(0),{headers:{Cookie:Object.entries(boss.jar).map(([k,v])=>k+"="+v).join("; ")}})
    assert.equal(csv.status,200);assert.match(csv.headers.get("content-type"),/text\/csv/);assert.match(csv.headers.get("content-disposition"),/attachment; filename="rexido-parcels-/)
    const bytes=Buffer.from(await csv.arrayBuffer()), text=bytes.toString("utf8")
    assert.deepEqual([...bytes.subarray(0,3)],[0xef,0xbb,0xbf]);assert.match(text,/^\ufeff"Tracking number"/);assert.ok(text.includes(p.code));assert.ok(!text.includes("Formula Sender"))
    assert.equal((await boss.get("/staff/reports.csv?from=bad&to=bad")).status,400)
    assert.ok(store.listAudit().some(a=>a.action==="Report downloaded"))

    assert.equal((await drv.get("/staff/reports")).status,403)
    assert.equal((await drv.get("/staff/reports.csv")).status,403)
    assert.doesNotMatch((await drv.get("/staff")).html,/staff\/reports/)
  } finally { server.close() }
})
test("customer service tools: search, reset password, change email, link own guest bookings, deactivate", ()=>{
  const store=createStore(":memory:")
  try{
    const reg=(fullName,em,phone)=>store.registerCustomer({fullName,email:em,phone,password:"customer-password-1",confirmPassword:"customer-password-1"})
    const alice=reg("Alice Example","alice@example.test","+267 71 234 567"), bob=reg("Bob 100%_Real","bob@example.test","72345678")
    const mine=store.createParcel({...sample,customerId:alice.id})
    const guest=store.createParcel({...sample,email:"Alice@Example.test"})
    const other=store.createParcel(sample)

    const names=q=>store.searchCustomers(q).customers.map(c=>c.full_name)
    assert.deepEqual(names("a"),[])                                                  // too short
    assert.deepEqual(names("ALICE"),["Alice Example"])
    assert.deepEqual(names("71234567"),["Alice Example"]);assert.deepEqual(names("267 71-234-567"),["Alice Example"])
    assert.deepEqual(names("100%_"),["Bob 100%_Real"]);assert.deepEqual(names("%"),[])   // wildcards are literal
    assert.deepEqual(names(mine.code.toLowerCase()),["Alice Example"])
    assert.equal(store.searchCustomers(guest.code).guestParcel.code,guest.code)
    assert.equal(store.getCustomerForStaff(alice.id).parcels,1)
    assert.ok(!("password_hash" in store.getCustomerForStaff(alice.id)))

    // Only unlinked bookings made with the account's email (any letter case) can be linked.
    assert.deepEqual(store.unlinkedBookings(store.getCustomerForStaff(alice.id)).map(p=>p.code),[guest.code])
    assert.throws(()=>store.linkBooking(alice.id,other.code),/account email/)
    assert.throws(()=>store.linkBooking(bob.id,guest.code),/account email/)
    store.linkBooking(alice.id,guest.code)
    assert.throws(()=>store.linkBooking(alice.id,guest.code),/already linked/)
    assert.deepEqual(store.customerParcels(alice.id).map(p=>p.code).sort(),[mine.code,guest.code].sort())

    // Reset: temporary password works, must be changed, other sessions end.
    const session=store.createCustomerSession(alice.id)
    store.resetCustomerPassword(alice.id,"temporary-pass-123")
    assert.equal(store.customerSession(session),null)
    assert.equal(store.verifyCustomerLogin("alice@example.test","customer-password-1"),null)
    assert.equal(store.verifyCustomerLogin("alice@example.test","temporary-pass-123").must_change_password,true)
    store.changeCustomerPassword(alice.id,"temporary-pass-123","alice-new-password","alice-new-password")
    assert.equal(store.verifyCustomerLogin("alice@example.test","alice-new-password").must_change_password,false)

    // Email changes: valid, unique, and the customer signs in with the new one.
    assert.throws(()=>store.changeCustomerEmail(alice.id,"BOB@example.test"),/Another account/)
    assert.throws(()=>store.changeCustomerEmail(alice.id,"not-an-email"),/email/i)
    assert.throws(()=>store.changeCustomerEmail(alice.id,"alice@example.test"),/already/)
    assert.deepEqual(store.changeCustomerEmail(alice.id,"Alice.New@Example.test"),{before:"alice@example.test",after:"alice.new@example.test"})
    assert.ok(store.verifyCustomerLogin("alice.new@example.test","alice-new-password"))

    // Deactivated: cannot sign in, sessions end; reactivating restores access.
    const s2=store.createCustomerSession(bob.id)
    store.setCustomerActive(bob.id,false)
    assert.equal(store.customerSession(s2),null);assert.equal(store.verifyCustomerLogin("bob@example.test","customer-password-1"),null)
    store.setCustomerActive(bob.id,true)
    assert.ok(store.verifyCustomerLogin("bob@example.test","customer-password-1"))
  } finally {store.db.close()}
})

test("customer service pages: roles, identity check, one-time temporary password, forced change and audit", async()=>{
  const store=createStore(":memory:")
  const {app}=createApp({store,paymentMode:"demo",adminPassword:"test-password-long"})
  const server=app.listen(0,"127.0.0.1")
  await new Promise(resolve=>server.on("listening",resolve))
  const base="http://127.0.0.1:"+server.address().port
  try {
    for(const [username,roles] of [["service1",["customer_service"]],["director1",["director"]],["warehouse1",["warehouse"]]])
      store.createUser({username,fullName:username,roles,password:username+"-password-long",mustChange:false})
    const signIn=async username=>{const c=client(base);await c.get("/staff/login");await c.post("/staff/login",{username,password:username+"-password-long"});return c}
    const cs=await signIn("service1"),boss=await signIn("director1"),wh=await signIn("warehouse1")
    const cust=store.registerCustomer({fullName:"Carol Caller",email:"carol@example.test",phone:"73333333",password:"carol-password-1",confirmPassword:"carol-password-1"})
    const page="/staff/customers/"+cust.id

    assert.match((await cs.get("/staff")).html,/href="\/staff\/customers"/)
    assert.match((await cs.get("/staff/customers?q=carol")).html,/Carol Caller/)
    assert.match((await cs.get("/staff/customers?q=nobody-here")).html,/No customer accounts match/)
    assert.equal((await wh.get("/staff/customers")).status,403)
    assert.equal((await wh.get(page)).status,403)
    const view=await boss.get(page)
    assert.equal(view.status,200);assert.doesNotMatch(view.html,/Reset password/)      // directors can look, not change
    assert.equal((await boss.post(page+"/reset",{identityChecked:"yes"})).status,403)
    assert.equal((await cs.get("/staff/customers/999")).status,404)

    assert.match((await cs.post(page+"/reset",{})).html,/Confirm that you have checked/)
    assert.match((await cs.post(page+"/reset",{active:"1"})).html,/Confirm that you have checked/)
    const reset=await cs.post(page+"/reset",{identityChecked:"yes"})
    const temp=reset.html.match(/class="temp-password">([^<]+)</)[1]
    assert.doesNotMatch((await cs.get(page)).html,new RegExp(temp))                  // shown only once

    // The customer signs in with it and must change it before using their account.
    const carol=client(base);await carol.start()
    assert.equal((await carol.post("/account/login",{email:"carol@example.test",password:temp})).status,303)
    assert.equal((await carol.get("/account")).location,"/account/settings")
    assert.match((await carol.get("/account/settings")).html,/Choose a new password/)
    assert.equal((await carol.post("/account/password",{currentPassword:temp,newPassword:"carol-new-password",confirmPassword:"carol-new-password"})).status,200)
    assert.equal((await carol.get("/account")).status,200)

    assert.equal((await cs.post(page+"/active",{active:"0"})).status,303)
    assert.equal((await carol.get("/account")).location,"/account/login?next=%2Faccount")
    assert.equal((await cs.post(page+"/active",{active:"1"})).status,303)

    const actions=store.listAudit().map(a=>a.action)
    for(const a of ["Customer record opened","Customer password reset","Customer account deactivated","Customer account reactivated"]) assert.ok(actions.includes(a),a)
    assert.ok(!JSON.stringify(store.listAudit()).includes(temp))
  } finally { server.close() }
})
