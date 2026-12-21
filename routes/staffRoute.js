const express=require("express")
const {limiter}=require("../utilities/security")
module.exports=function staffRoute(c){
  const router=express.Router()
  router.get("/login",c.login)
  router.post("/login",limiter(8,15*60*1000),c.authenticate)
  router.use(c.ensureStaff)
  router.get("/",c.home)
  router.post("/logout",c.logout)
  router.post("/parcel/:code/confirm",c.confirm)
  router.post("/parcel/:code/payment",c.verify)
  router.post("/parcel/:code/progress",c.progress)
  router.post("/parcel/:code/issue",c.recordIssue)
  router.post("/parcel/:code/issue/clear",c.clearIssue)
  router.post("/ads",c.addAd)
  router.post("/ads/:id/toggle",c.toggleAd)
  router.post("/inquiries/:id/resolve",c.resolve)
  return router
}
