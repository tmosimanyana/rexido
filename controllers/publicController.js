const {rows,quote}=require("../models/rates")
const {field,email,phone,dimensions,collectionDate,botswanaDate,MAX_DAYS_AHEAD}=require("../utilities/security")

function makePublic(store,config) {
  const bookingFields = b => ({
    senderName:field(b.senderName,"Sender name",100),email:email(b.email),phone:phone(b.phone,"Sender phone"),
    recipientName:field(b.recipientName,"Recipient name",100),recipientPhone:phone(b.recipientPhone,"Recipient phone"),
    pickup:field(b.pickup,"Collection address",300),destination:field(b.destination,"Delivery address",300),
    description:field(b.description,"Parcel description",200),dimensions:dimensions(b),
    collectionDate:collectionDate(b.collectionDate),
    weight:field(b.weight,"Weight",10),zone:field(b.zone,"Zone",1)
  })
  const getString=x=>typeof x==="string"?x:""
  const quoteForm=(query)=>({weight:getString(query.weight),zone:getString(query.zone)||"1"})
  const viewBook=(req,res,values,error=null,status=200)=>{
    const now=new Date()
    res.status(status).render("book",{title:"Book a parcel",values,error,addresses:req.customer?store.listAddresses(req.customer.id):[],
      minDate:botswanaDate(now),maxDate:botswanaDate(new Date(now.getTime()+MAX_DAYS_AHEAD*86400000))})
  }
  // Starting values for the booking form: the signed-in customer's details, then a previous booking
  // to repeat (?repeat=RX-…), then saved addresses (?from=ID, ?to=ID). Only the customer's own records are used.
  function bookingStart(req) {
    const values=quoteForm(req.query), c=req.customer
    if(!c) return values
    Object.assign(values,{senderName:c.full_name,email:c.email,phone:c.phone})
    const previous=store.customerParcel(c.id,getString(req.query.repeat))
    if(previous) Object.assign(values,{senderName:previous.sender_name,email:previous.sender_email,phone:previous.sender_phone,
      recipientName:previous.recipient_name,recipientPhone:previous.recipient_phone,pickup:previous.pickup,destination:previous.destination,
      description:previous.description,weight:String(previous.kg),zone:String(previous.zone)})
    const from=store.getAddress(c.id,getString(req.query.from)), to=store.getAddress(c.id,getString(req.query.to))
    if(from) Object.assign(values,{senderName:from.contact_name,phone:from.contact_phone,pickup:from.address})
    if(to) Object.assign(values,{recipientName:to.contact_name,recipientPhone:to.contact_phone,destination:to.address})
    return values
  }
  // Saves the booking's addresses to the customer's address book when they ticked the boxes.
  // A failure here (for example a full address book) does not undo the booking.
  function saveBookingAddresses(req,b) {
    const save=(label,contactName,contactPhone,address)=>{try{store.addAddress(req.customer.id,{label:label.slice(0,60),contactName,contactPhone,address})}catch{}}
    if(req.body.saveFrom==="yes") save(b.pickup.split(/[,\n]/)[0].trim()||"Collection address",b.senderName,b.phone,b.pickup)
    if(req.body.saveTo==="yes") save(b.destination.split(/[,\n]/)[0].trim()||"Delivery address",b.recipientName,b.recipientPhone,b.destination)
  }
  // Enquiry forms: URL key -> stored kind, the view that hosts the form, and its page title.
  const FORMS={
    advertising:{kind:"advertising",view:"inquiry",title:"Advertise with Rexido"},
    quote:{kind:"courier quote",view:"inquiry",title:"Request a special quote"},
    contact:{kind:"general enquiry",view:"contact",title:"Contact us"},
    complaint:{kind:"complaint or claim",view:"claims",title:"Complaints and claims"}
  }
  const formPage=(key)=>(req,res)=>{const f=FORMS[key];res.render(f.view,{title:f.title,kind:f.kind,formKey:key,values:{},error:null})}
  const staticPage=(view,title)=>(req,res)=>res.render(view,{title})
  return {
    servicesInfo:staticPage("services","Our services"),
    zones:staticPage("zones","Delivery zones"),
    branches:staticPage("branches","Branches and hubs"),
    business:staticPage("business","Business accounts"),
    international:staticPage("international","International shipping"),
    careers:staticPage("careers","Careers"),
    faqs:staticPage("faqs","Frequently asked questions"),
    policies:staticPage("policies","Policies"),
    contact:formPage("contact"),
    claims:formPage("complaint"),
    home(req,res) {
      res.render("index",{title:"Domestic courier and parcels",ads:store.activeAds()})
    },
    rates(req,res) {
      const values=quoteForm(req.query); let result=null,error=null
      if(req.query.weight!==undefined) { try{ result=quote(values.weight,values.zone) }catch(e){error=e.message} }
      res.status(error?400:200).render("rates",{title:"Calculate delivery costs",rows,values,result,error})
    },
    about(req,res){res.render("about",{title:"About Rexido Couriers"})},
    book(req,res){ if(req.customer)res.set("Cache-Control","no-store"); viewBook(req,res,bookingStart(req)) },
    createBooking(req,res) {
      try {
        const b=bookingFields(req.body)
        quote(b.weight,b.zone)
        const p=store.createParcel({...b,customerId:req.customer?.id})
        if(req.customer) saveBookingAddresses(req,b)
        res.redirect(303,"/track?code="+encodeURIComponent(p.code)+"&booked=1")
      } catch(e) { viewBook(req,res,req.body,e.message,400) }
    },
    tracking(req,res) {
      res.set("Cache-Control","no-store")
      const code=getString(req.query.code).trim().toUpperCase()
      const parcel=code?store.publicParcel(code):null
      res.status(code&&!parcel?404:200).render("track",{title:"Track a parcel",code,parcel,error:code&&!parcel?"No parcel matches that tracking code. Check the code and try again.":null,booked:req.query.booked==="1"})
    },
    payment(req,res) {
      res.set("Cache-Control","no-store")
      const parcel=store.publicParcel(req.params.code)
      if(!parcel) return res.status(404).render("message",{title:"Not found",heading:"Parcel not found",message:"Check your tracking code.",link:"/track",linkText:"Track a parcel"})
      res.render("payment",{title:"Orange Money payment",parcel,mode:config.paymentMode,merchantCode:config.merchantCode,error:null})
    },
    submitPayment(req,res) {
      res.set("Cache-Control","no-store")
      try {
        store.submitPayment(req.params.code,req.body.reference,config.paymentMode)
        res.redirect(303,"/track?code="+encodeURIComponent(req.params.code))
      } catch(e) {
        const parcel=store.publicParcel(req.params.code)
        if(!parcel)return res.status(404).render("message",{title:"Not found",heading:"Parcel not found",message:"Check your tracking code.",link:"/track",linkText:"Track a parcel"})
        res.status(400).render("payment",{title:"Orange Money payment",parcel,mode:config.paymentMode,merchantCode:config.merchantCode,error:e.message})
      }
    },
    // Public payment receipt, reached with the tracking number. It shows no names, addresses or contact details.
    receipt(req,res,next) {
      res.set("Cache-Control","no-store")
      const parcel=store.publicParcel(req.params.code)
      if(!parcel?.receipt) return next()
      res.render("receipt",{title:"Payment receipt",parcel,receipt:parcel.receipt})
    },
    advertise:formPage("advertising"),
    corporate:formPage("quote"),
    inquiry(req,res,next) {
      const key=req.params.kind, f=Object.hasOwn(FORMS,key)?FORMS[key]:null
      if(!f) return next()
      try {
        store.createInquiry({kind:f.kind,name:field(req.body.name,"Name",100),business:field(req.body.business,"Business",120,true),email:email(req.body.email),message:field(req.body.message,"Message",1200)})
        res.status(201).render("message",{title:"Request received",heading:"Thank you. Your request has been received.",message:"Rexido staff can now review your request and respond using the email you supplied.",link:"/",linkText:"Return home"})
      } catch(e) {
        res.status(400).render(f.view,{title:f.title,kind:f.kind,formKey:key,values:req.body,error:e.message})
      }
    }
  }
}
module.exports={makePublic}
