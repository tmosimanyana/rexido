const { test } = require("node:test")
const assert=require("node:assert/strict")
const {createStore}=require("../models/store")
const {createApp}=require("../app")
const {quote,rows}=require("../models/rates")
const sample={senderName:"Sample Sender",email:"sender@example.test",phone:"71234567",recipientName:"Sample Recipient",recipientPhone:"72345678",pickup:"Collection test address",destination:"Destination test address",weight:"2.3",zone:"1"}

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
    assert.equal(store.publicParcel(p.code).status,"Collected")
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
    const booked=await post("/book",sample)
    assert.equal(booked.response.status,303)
    const ref=new URL(booked.response.headers.get("location"),base).searchParams.get("code")
    assert.match(ref,/^RX-[A-F0-9]{18}$/)
    const tracking=await get("/track?code="+ref)
    assert.match(tracking.html,/Booking received/); assert.doesNotMatch(tracking.html,/sender@example\.test|Collection test address/)
    const login=await post("/staff/login",{password:"test-password-long"});assert.equal(login.response.status,303)
    assert.equal((await get("/staff")).response.status,200)
    assert.equal((await post("/staff/parcel/"+ref+"/confirm",{zone:"2"})).response.status,303)
    const checkout=await get("/payment/"+ref);assert.equal(checkout.response.status,200);assert.match(checkout.html,/no real money/);assert.match(checkout.html,/P109\.00/)
    assert.equal((await post("/payment/"+ref,{})).response.status,303)
    assert.match((await get("/track?code="+ref)).html,/Test payment only/)
    assert.equal((await post("/payment/"+ref,{})).response.status,400)
    for(let i=0;i<4;i++)assert.equal((await post("/staff/parcel/"+ref+"/progress",{})).response.status,303)
    assert.match((await get("/track?code="+ref)).html,/Delivered/)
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
