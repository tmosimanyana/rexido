const express=require("express")
const { limiter }=require("../utilities/security")
module.exports=function pageRoute(c) {
  const router=express.Router()
  const submissionLimit=limiter(30,15*60*1000)
  router.get("/",c.home)
  router.get("/services",c.services)
  router.get("/about",c.about)
  router.get("/book",c.book)
  router.post("/book",submissionLimit,c.createBooking)
  router.get("/track",limiter(120,15*60*1000),c.tracking)
  router.get("/payment/:code",c.payment)
  router.post("/payment/:code",submissionLimit,c.submitPayment)
  router.get("/advertise",c.advertise)
  router.get("/special-quote",c.corporate)
  router.post("/inquiry/:kind",submissionLimit,c.inquiry)
  return router
}
