"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const controls=require("./analytics-controls");
const {createRunner}=require("./analytics-classification-runner");

test("saved types remain readable under the legacy pause; each new pause is independent",()=>{
 const env={TOPSENSE_ANALYTICS_PAUSE_HEAVY:"1",TOPSENSE_CLASSIFICATION_PAUSED:"0"};
 assert.deepEqual(controls.snapshot(env),{savedTypesPaused:false,researchPaused:true,
  classificationPaused:false,crmChangesPaused:true,historyPaused:true});
 env.TOPSENSE_CRM_CHANGES_PAUSED="0";
 assert.equal(controls.crmChangesPaused(env),false);
 assert.equal(controls.historyPaused(env),true);
 env.TOPSENSE_RESEARCH_PAUSED="0";
 assert.equal(controls.researchPaused(env),false);
 assert.equal(controls.historyPaused(env),true);
 env.TOPSENSE_CLASSIFICATION_PAUSED="invalid";
 assert.equal(controls.classificationPaused(env),true);
});

test("saved AI and ledger checkpoints restore while research is paused, without site work or model calls",async()=>{
 const env={TOPSENSE_ANALYTICS_PAUSE_HEAVY:"1",GOOGLE_SHEET_STORE_URL:"https://store.test",
  GOOGLE_SHEET_STORE_SECRET:"test-only"};
 let response={ok:true,rows:[{key:"pilot:v4:result:101",payload:{recordType:"topsense-pilot-result",
  companyId:101,status:"classified",primaryType:"Интегратор АСУ ТП"}}]},fetches=0,siteWork=0;
 const boundControls=Object.fromEntries(Object.entries(controls).map(([k,fn])=>[k,()=>fn(env)]));
 const profiler={hydrateFromArchive:()=>0,restoreSaved:()=>0,enqueue:()=>{siteWork++}};
 let initializing=true;
 const module={exports:{}};
 const code=fs.readFileSync(path.join(__dirname,"crm-dashboard.js"),"utf8");
 const req=name=>name==="./analytics-controls"?boundControls:
  name==="./website-profiler"?profiler:require(name);
 vm.runInNewContext(code+"\nmodule.exports.__pilot=()=>state.pilot;",{
  module,exports:module.exports,require:req,__dirname,process:{env},URL,URLSearchParams,
  Buffer,AbortSignal,setTimeout:(fn,ms)=>{if(!initializing&&ms<=3000)queueMicrotask(fn);return {unref(){}}},setInterval:()=>({unref(){}}),
  console:{log(){},warn(){}},fetch:async(url,options)=>{
   assert.equal(url,"https://store.test");assert.equal(JSON.parse(options.body).action,"load");
   fetches++;return {ok:true,json:async()=>response};
  }
 });
 initializing=false;
 const dash=module.exports;
 await dash.loadPilot();
 assert.equal(dash.__pilot().get("101").primaryType,"Интегратор АСУ ТП");
 const restoredAt=dash.restorationStatus().loadedAt;
 assert.ok(restoredAt);assert.equal(siteWork,0);assert.equal(fetches,1);
 // Malformed/truncated snapshots cannot erase an earlier saved decision.
 response={ok:true};await dash.loadPilot();
 assert.equal(dash.__pilot().size,1);assert.equal(dash.restorationStatus().loadedAt,restoredAt);
 assert.ok(dash.restorationStatus().error);
});

function harness(overrides={}){
 const env={TOPSENSE_ANALYTICS_READONLY:"1",TOPSENSE_PAID_CLASSIFICATION_ENABLED:"1",
  TOPSENSE_ANALYTICS_PAUSE_HEAVY:"1",TOPSENSE_CLASSIFICATION_PAUSED:"0"};
 let calls=0,reloads=0,resolve,now=Date.parse("2026-12-28T10:00:00Z");
 const restored={loadedAt:"2026-12-28T09:00:00Z",loading:false,error:null,crmStatus:"ready"};
 const runner=createRunner({env,clock:()=>now,defer:()=>false,log(){},
  dashboard:{restorationStatus:()=>restored,loadPilot:async()=>{reloads++}},
  crawler:{stats:()=>({restorationComplete:false,queued:900,active:0,checkpoint:{pendingWrites:0}})},
  run:async()=>{calls++;if(overrides.hold)await new Promise(r=>resolve=r);
   return {status:"batch_complete",processed:2,remainingCandidates:8}},...overrides});
 return {env,restored,runner,calls:()=>calls,reloads:()=>reloads,release:()=>resolve(),advance:ms=>now+=ms};
}
test("classification advances with sites paused, reloads results and applies cooldown",async()=>{
 const h=harness();const out=await h.runner.tick();
 assert.equal(out.status,"batch_complete");assert.equal(out.processed,2);
 assert.ok(out.lastResultAt);assert.equal(h.calls(),1);assert.equal(h.reloads(),1);
 await h.runner.tick();assert.equal(h.calls(),1);
 h.advance(12*60000);await h.runner.tick();assert.equal(h.calls(),2);
});
test("missing restored decisions block paid work; explicit classification pause blocks it separately",async()=>{
 const h=harness();h.restored.error="store unavailable";
 assert.equal((await h.runner.tick()).status,"waiting_for_saved_types");assert.equal(h.calls(),0);
 h.restored.error=null;h.env.TOPSENSE_CLASSIFICATION_PAUSED="1";
 assert.equal((await h.runner.tick()).status,"paused");assert.equal(h.calls(),0);
});
test("only one batch runs at a time; resuming site research restores the crawler gate",async()=>{
 const h=harness({hold:true});const first=h.runner.tick();
 assert.equal((await h.runner.tick()).status,"running");assert.equal(h.calls(),1);
 h.release();await first;
 h.advance(12*60000);h.env.TOPSENSE_RESEARCH_PAUSED="0";
 assert.equal((await h.runner.tick()).status,"waiting_for_site_work");assert.equal(h.calls(),1);
});
test("memory pressure defers classification without charging",async()=>{
 const h=harness({defer:()=>true});
 assert.equal((await h.runner.tick()).status,"waiting_for_memory");assert.equal(h.calls(),0);
});

test("cached site evidence restores with research paused and cannot migrate to a different company",()=>{
 const profiler=require("./website-profiler"),store=require("./site-profile-store");
 const before=process.env.TOPSENSE_RESEARCH_PAUSED;
 process.env.TOPSENSE_RESEARCH_PAUSED="1";
 try{
  const c={id:"123456",name:"Проверенная компания",siteCandidate:"https://industrial.example",siteSource:"Сайт из CRM"};
  const checkedAt=new Date().toISOString();
  profiler.hydrateFromArchive([{key:"site-profile:v1:"+c.id,payload:{recordType:"topsense-site-profile",
   companyId:c.id,fingerprint:store.fingerprint(c),checkedAt,
   profile:{status:"site_profiled",siteType:"Интегратор АСУ ТП",checkedAt}}}]);
  assert.equal(profiler.enqueue([c]),1);
  assert.equal(profiler.get(c.id).siteType,"Интегратор АСУ ТП");
  assert.equal(profiler.stats().active,0);assert.equal(profiler.stats().queued,0);
  assert.equal(profiler.restoreSaved([{...c,id:"123457"}]),0);
  assert.equal(profiler.get("123457").siteType,undefined);
  assert.equal(profiler.stats().restorationComplete,true);
 }finally{if(before===undefined)delete process.env.TOPSENSE_RESEARCH_PAUSED;else process.env.TOPSENSE_RESEARCH_PAUSED=before}
});

test("dashboard shows independent pauses and the actual last successful result",()=>{
 const html=require("./client-overview").render({companies:[],status:"ready",aiResults:12,
  paidClassification:{newResults:5},analyticsControls:{researchPaused:true,classificationPaused:false,
   crmChangesPaused:true,historyPaused:true},savedTypes:{loadedAt:"2026-12-28T07:00:00Z"},
  classificationRunner:{status:"budget_exhausted",processed:2,remainingCandidates:8,
   lastResultAt:"2026-12-28T07:02:00Z"}},"Обзор");
 assert.match(html,/Достигнут лимит расходов/);
 assert.match(html,/Классификация: разрешена/);
 assert.match(html,/Исследование сайтов: пауза/);
 assert.match(html,/Последний новый результат: 28\.12\.2026, 10:02:00 МСК/);
 assert.match(html,/В пилотах \/ проходах<\/div><strong[^>]*>12<\/strong>/);
});
