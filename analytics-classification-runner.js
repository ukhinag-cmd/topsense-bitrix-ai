"use strict";
const controls=require("./analytics-controls");
const memory=require("./analytics-memory-guard");

// Keep scheduling independent from the site crawler. All payment reservations
// and the existing cumulative budget remain enforced inside pilot4.
function createRunner(deps={}){
 const env=deps.env||process.env,clock=deps.clock||Date.now;
 const dashboard=()=>deps.dashboard||require("./crm-dashboard");
 const crawl=()=>deps.crawler||require("./website-profiler");
 const run=deps.run||(()=>require("./pilot4").runPilot());
 const defer=deps.defer||(()=>memory.shouldDefer());
 const emit=deps.log||(x=>console.log(JSON.stringify(x)));
 const state={status:"not_started",lastAttemptAt:null,lastFinishedAt:null,
  lastResultAt:null,processed:0,remainingCandidates:null,error:null,nextCheckAt:null};
 let running=false,nextCheck=0,lastReason="";
 function note(status){
  state.status=status;
  if(status!==lastReason){emit({component:"topsense-classification",event:"state",status,at:new Date(clock()).toISOString()});lastReason=status}
  return {...state};
 }
 async function tick(){
  if(running)return {...state,status:"running"};
  if(String(env.TOPSENSE_ANALYTICS_READONLY||"")!=="1")return note("readonly_required");
  if(String(env.TOPSENSE_PAID_CLASSIFICATION_ENABLED||"").trim()!=="1")return note("disabled");
  if(controls.classificationPaused(env))return note("paused");
  if(controls.savedTypesPaused(env))return note("waiting_for_saved_types");
  if(clock()<nextCheck)return {...state};
  if(defer())return note("waiting_for_memory");
  const saved=dashboard().restorationStatus();
  if(saved.loading||!saved.loadedAt||saved.error||saved.crmStatus!=="ready")return note("waiting_for_saved_types");
  if(dashboard().crmChangesRunning?.())return note("waiting_for_crm_changes");
  const crawler=crawl().stats();
  // A paused crawler does not need to drain its queue to allow independent
  // classification. In-flight crawls/checkpoint writes still take precedence.
  if(crawler.active>0||Number(crawler.checkpoint?.pendingWrites||0)>0||
     (!controls.researchPaused(env)&&(!crawler.restorationComplete||crawler.queued>0)))
   return note("waiting_for_site_work");
  running=true;state.lastAttemptAt=new Date(clock()).toISOString();note("running");
  try{
   const summary=await run();
   if(!summary)throw Error("classification_returned_no_summary");
   state.lastFinishedAt=new Date(clock()).toISOString();state.error=null;
   state.processed=Number(summary.processed??summary.processedThisRun??0);
   state.remainingCandidates=Number(summary.remainingCandidates||0);
   if(state.processed>0)state.lastResultAt=state.lastFinishedAt;
   note(summary.status||"batch_complete");
   // Results must become visible in this process immediately, even while
   // sites/history are paused. Failed reloads block the next paid batch.
   await dashboard().loadPilot();
   const wait=summary.status==="queue_drained"?12*3600000:
    summary.status==="budget_exhausted"?3600000:12*60000;
   nextCheck=clock()+wait;state.nextCheckAt=new Date(nextCheck).toISOString();
   emit({component:"topsense-classification",event:"cycle-finished",...state});
  }catch(error){
   state.error=String(error?.message||error).slice(0,160);
   state.lastFinishedAt=new Date(clock()).toISOString();
   nextCheck=clock()+12*60000;state.nextCheckAt=new Date(nextCheck).toISOString();
   note("error");emit({component:"topsense-classification",event:"cycle-error",...state});
  }finally{running=false}
  return {...state};
 }
 return {tick,stats:()=>({...state,running})};
}
const runner=createRunner();
function publicStats(){const {status,running,lastAttemptAt,lastFinishedAt,nextCheckAt}=runner.stats();
 return {status,running,lastAttemptAt,lastFinishedAt,nextCheckAt}}
module.exports={...runner,createRunner,publicStats};
