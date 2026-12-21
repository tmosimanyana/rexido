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
    for(let i=0;i<7;i++){store.progress(p.code,"manual");seen.push(store.findParcel(p.code).status)}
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
test("existing databases gain the new booking columns without losing parcels",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"rexido-")),file=path.join(dir,"old.sqlite")
  const old=new DatabaseSync(file)
  old.exec(`CREATE TABLE parcels (id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, sender_name TEXT NOT NULL, sender_email TEXT NOT NULL, sender_phone TEXT NOT NULL, recipient_name TEXT NOT NULL, recipient_phone TEXT NOT NULL, pickup TEXT NOT NULL, destination TEXT NOT NULL, kg REAL NOT NULL, billable_kg REAL NOT NULL, zone INTEGER NOT NULL, amount_cents INTEGER NOT NULL, status TEXT NOT NULL, payment_state TEXT NOT NULL DEFAULT 'unpaid', created_at TEXT NOT NULL);
    INSERT INTO parcels(code,sender_name,sender_email,sender_phone,recipient_name,recipient_phone,pickup,destination,kg,billable_kg,zone,amount_cents,status,created_at) VALUES('RX-AAAAAAAAAAAAAAAAAA','a','a@b.c','7123456','b','7234567','x','y',1,1,1,6800,'Booking received','2026-01-01T00:00:00Z'),
      ('RX-BBBBBBBBBBBBBBBBBB','a','a@b.c','7123456','b','7234567','x','y',1,1,1,6800,'Collected','2026-01-01T00:00:00Z');`)
  old.close()
  const store=createStore(file)
  try{
    assert.equal(store.findParcel("RX-AAAAAAAAAAAAAAAAAA").description,"")
    assert.equal(store.findParcel("RX-BBBBBBBBBBBBBBBBBB").status,"Parcel collected")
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
      body=new URLSearchParams({...data,...(includeCsrf?{_csrf:jar.rexido_csrf}:{})})
    }
    const response=await fetch(base+url,{method,headers,body,redirect:"manual"})
    for(const cookie of response.headers.getSetCookie()){
      const first=cookie.split(";")[0];const i=first.indexOf("=");jar[first.slice(0,i)]=first.slice(i+1)
    }
    return {response,html:await response.text()}
  }
  const get=url=>request(url)
  const post=(url,data,extra={})=>request(url,{method:"POST",data,...extra})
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
    const login=await post("/staff/login",{password:"test-password-long"});assert.equal(login.response.status,303)
    const dash=await get("/staff")
    assert.equal(dash.response.status,200)
    assert.match(dash.html,/Boxed test documents/);assert.match(dash.html,new RegExp("Collect on <strong>"+sample.collectionDate));assert.match(dash.html,/40 × 30 × 20\.5 cm/)
    assert.doesNotMatch(tracking.html,/Boxed test documents/)
    assert.equal((await post("/staff/parcel/"+ref+"/confirm",{zone:"2"})).response.status,303)
    const checkout=await get("/payment/"+ref);assert.equal(checkout.response.status,200);assert.match(checkout.html,/no real money/);assert.match(checkout.html,/P109\.00/)
    assert.equal((await post("/payment/"+ref,{})).response.status,303)
    assert.match((await get("/track?code="+ref)).html,/Test payment only/)
    assert.equal((await post("/payment/"+ref,{})).response.status,400)
    for(let i=0;i<6;i++)assert.equal((await post("/staff/parcel/"+ref+"/progress",{})).response.status,303)
    const outForDelivery=await get("/track?code="+ref)
    assert.match(outForDelivery.html,/aria-current="step">Out for delivery/)
    assert.equal((await post("/staff/parcel/"+ref+"/issue",{issue:"unavailable"})).response.status,303)
    assert.match((await get("/track?code="+ref)).html,/Recipient unavailable\.<\/strong>/)
    assert.match((await post("/staff/parcel/"+ref+"/progress",{})).html,/Resolve the open issue/)
    assert.equal((await post("/staff/parcel/"+ref+"/issue",{issue:"cancelled"})).response.status,400)
    assert.equal((await post("/staff/parcel/"+ref+"/issue/clear",{})).response.status,303)
    assert.equal((await post("/staff/parcel/"+ref+"/progress",{})).response.status,303)
    const delivered=await get("/track?code="+ref)
    assert.match(delivered.html,/Delivered/);assert.match(delivered.html,/Issue resolved: recipient unavailable/);assert.doesNotMatch(delivered.html,/class="notice" role="status"/)
    assert.equal((await post("/staff/ads",{kind:"sponsored",title:"Sample sponsor",description:"Example test listing",url:"https://example.com"})).response.status,303)
    assert.match((await get("/")).html,/Sample sponsor/)
    assert.equal((await post("/staff/ads",{kind:"sponsored",title:"Unsafe link",description:"Must not publish",url:"javascript:alert(1)"})).response.status,400)
    assert.equal((await post("/inquiry/advertising",{name:"Example customer",business:"Test business",email:"person@example.test",message:"Request a sponsored placement"})).response.status,201)
    const staffView=(await get("/staff")).html
    assert.match(staffView,/Request a sponsored placement/);assert.match(staffView,/complaint or claim/);assert.match(staffView,/Damaged parcel report/)
    assert.equal((await post("/staff/logout",{})).response.status,303)
    assert.equal((await get("/staff")).response.status,303)
  } finally {await new Promise(resolve=>server.close(resolve));store.db.close()}
})
test("production refuses demo and manual mode without actual merchant code",()=>{
  assert.throws(()=>createApp({production:true,paymentMode:"demo"}),/cannot run/)
  assert.throws(()=>createApp({paymentMode:"manual"}),/merchant code/)
})
