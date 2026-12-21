const {rows,quote}=require("../models/rates")
const {field,email,phone}=require("../utilities/security")

function makePublic(store,config) {
  const bookingFields = b => ({
    senderName:field(b.senderName,"Sender name",100),email:email(b.email),phone:phone(b.phone,"Sender phone"),
    recipientName:field(b.recipientName,"Recipient name",100),recipientPhone:phone(b.recipientPhone,"Recipient phone"),
    pickup:field(b.pickup,"Collection address",300),destination:field(b.destination,"Delivery address",300),
    weight:field(b.weight,"Weight",10),zone:field(b.zone,"Zone",1)
  })
  const getString=x=>typeof x==="string"?x:""
  const quoteForm=(query)=>({weight:getString(query.weight),zone:getString(query.zone)||"1"})
  const viewBook=(res,values,error=null,status=200)=>res.status(status).render("book",{title:"Book a parcel",values,error})
  return {
    home(req,res) {
      res.render("index",{title:"Domestic courier and parcels",ads:store.activeAds()})
    },
    services(req,res) {
      const values=quoteForm(req.query); let result=null,error=null
      if(req.query.weight!==undefined) { try{ result=quote(values.weight,values.zone) }catch(e){error=e.message} }
      res.status(error?400:200).render("services",{title:"Services and pricing",rows,values,result,error})
    },
    about(req,res){res.render("about",{title:"About Rexido Couriers"})},
    book(req,res){ viewBook(res,quoteForm(req.query)) },
    createBooking(req,res) {
      try {
        const b=bookingFields(req.body)
        quote(b.weight,b.zone)
        const p=store.createParcel(b)
        res.redirect(303,"/track?code="+encodeURIComponent(p.code)+"&booked=1")
      } catch(e) { viewBook(res,req.body,e.message,400) }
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
    advertise(req,res){res.render("inquiry",{title:"Advertise with Rexido",kind:"advertising",values:{},error:null})},
    corporate(req,res){res.render("inquiry",{title:"Request a special quote",kind:"courier quote",values:{},error:null})},
    inquiry(req,res) {
      const kind=req.params.kind==="advertising"?"advertising":"courier quote"
      try {
        store.createInquiry({kind,name:field(req.body.name,"Name",100),business:field(req.body.business,"Business",120,true),email:email(req.body.email),message:field(req.body.message,"Message",1200)})
        res.status(201).render("message",{title:"Request received",heading:"Thank you. Your request has been received.",message:"Rexido staff can now review your request and respond using the email you supplied.",link:"/",linkText:"Return home"})
      } catch(e) {
        res.status(400).render("inquiry",{title:kind==="advertising"?"Advertise with Rexido":"Request a special quote",kind,values:req.body,error:e.message})
      }
    }
  }
}
module.exports={makePublic}
