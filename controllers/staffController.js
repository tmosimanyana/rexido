const {safeCompare,field}=require("../utilities/security")

function makeStaff(store,config) {
  const cookieName=config.production?"__Host-rexido_staff":"rexido_staff"
  const cookieOptions={httpOnly:true,sameSite:"strict",secure:config.production,path:"/"}
  const isStaff=req=>store.validSession(req.cookies?.[cookieName])
  function ensureStaff(req,res,next) {
    res.set("Cache-Control","no-store")
    if(!isStaff(req)) return res.redirect(303,"/staff/login")
    next()
  }
  function dashboard(res,error=null,status=200) {
    return res.status(status).render("staff/dashboard",{title:"Staff dashboard",parcels:store.listParcels(),ads:store.listAds(),inquiries:store.listInquiries(),mode:config.paymentMode,error})
  }
  function action(req,res,fn) {try{fn();return res.redirect(303,"/staff")}catch(e){return dashboard(res,e.message,400)}}
  return {
    ensureStaff,
    login(req,res) {
      res.set("Cache-Control","no-store")
      if(isStaff(req))return res.redirect("/staff")
      res.render("staff/login",{title:"Staff sign in",error:null,enabled:config.adminPassword.length>=12})
    },
    authenticate(req,res) {
      res.set("Cache-Control","no-store")
      if(config.adminPassword.length<12 || !safeCompare(req.body.password,config.adminPassword))
        return res.status(401).render("staff/login",{title:"Staff sign in",error:"Sign-in failed. Check your password or staff configuration.",enabled:config.adminPassword.length>=12})
      store.revokeSession(req.cookies?.[cookieName])
      res.cookie(cookieName,store.createSession(),{...cookieOptions,maxAge:8*60*60*1000})
      res.redirect(303,"/staff")
    },
    logout(req,res){store.revokeSession(req.cookies?.[cookieName]);res.clearCookie(cookieName,cookieOptions);res.redirect(303,"/")},
    home(req,res){dashboard(res)},
    confirm(req,res){action(req,res,()=>store.confirmQuote(req.params.code,req.body.zone))},
    verify(req,res){
      action(req,res,()=>{
        if(!["approve","reject"].includes(req.body.decision))throw new Error("Choose a payment decision.")
        if(req.body.decision==="approve" && req.body.checked!=="yes")throw new Error("Verify the reference and exact amount in the Orange Money merchant records before approving.")
        store.verifyPayment(req.params.code,req.body.decision==="approve")
      })
    },
    progress(req,res){action(req,res,()=>store.progress(req.params.code,config.paymentMode))},
    recordIssue(req,res){action(req,res,()=>store.recordIssue(req.params.code,typeof req.body.issue==="string"?req.body.issue:""))},
    clearIssue(req,res){action(req,res,()=>store.clearIssue(req.params.code))},
    addAd(req,res){action(req,res,()=>store.createAd({kind:field(req.body.kind,"Ad type",15),title:field(req.body.title,"Ad title",90),description:field(req.body.description,"Ad description",260),url:field(req.body.url,"Ad link",400,true)}))},
    toggleAd(req,res){action(req,res,()=>store.toggleAd(req.params.id))},
    resolve(req,res){action(req,res,()=>store.resolveInquiry(req.params.id))}
  }
}
module.exports={makeStaff}
