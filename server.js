/* Primary Express application entry point - follows the CSE Motors structure. */
require("dotenv").config()
const {createApp}=require("./app")
const port=Number(process.env.PORT||5500)
const {app}=createApp()
app.listen(port,()=>console.log("Rexido Couriers listening on http://localhost:"+port))
