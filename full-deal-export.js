"use strict";
// Explicit private, read-only census. No AI, CRM writes or public download.
const zlib=require('node:zlib'),crypto=require('node:crypto');
const state={running:false,status:'not_started',phase:'',done:0,total:0,error:null};
const str=v=>String(v??'').trim(),uniq=a=>[...new Set(a.filter(Boolean).map(str))];
const pause=ms=>new Promise(r=>setTimeout(r,ms));let next=0;
const allowed=new Set(['crm.deal.list','crm.deal.fields','crm.deal.contact.items.get','crm.contact.list','crm.company.list','crm.requisite.list','crm.activity.list','user.get']);
function encode(method,params){
 if(!allowed.has(method))throw Error('read_method_not_allowed');
 const q=new URLSearchParams();
 function add(key,v){if(Array.isArray(v))v.forEach((x,i)=>add(key+'['+i+']',x));else if(v&&typeof v==='object')for(const [k,x]of Object.entries(v))add(key+'['+k+']',x);else if(v!=null)q.append(key,String(v))}
 for(const [k,v]of Object.entries(params||{}))add(k,v);return method+'?'+q;
}
async function request(method,params){
 if(method!=='batch'&&!allowed.has(method))throw Error('read_method_not_allowed');
 const base=str(process.env.BITRIX_WEBHOOK_BASE);if(!base)throw Error('crm_unconfigured');
 for(let attempt=0;attempt<4;attempt++)try{
  const at=Math.max(Date.now(),next);next=at+600;if(at>Date.now())await pause(at-Date.now());
  const r=await fetch(new URL(method+'.json',base.replace(/\/?$/,'/')),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(params),signal:AbortSignal.timeout(90000)});
  const d=await r.json();if(!r.ok||d.error)throw Error('crm_read_'+str(d.error||r.status));return d;
 }catch(e){if(attempt===3)throw e;await pause((attempt+1)*2000)}
}
async function batch(commands){
 if(commands.length>50)throw Error('batch_limit');
 const cmd=Object.fromEntries(commands.map((x,i)=>['c'+i,encode(x.method,x.params)]));
 const d=(await request('batch',{halt:0,cmd})).result;
 if(!d?.result)throw Error('invalid_batch');
 const out=[];for(let i=0;i<commands.length;i++){
  const key='c'+i;
  if(d.result_error?.[key])out.push((await request(commands[i].method,commands[i].params)).result);
  else if(Object.hasOwn(d.result,key))out.push(d.result[key]);else throw Error('missing_batch_result');
 }return out;
}
function cursorCommands(method,params,lastId,count){
 const cmd={};for(let i=0;i<count;i++){
  const after=i?'$result[c'+(i-1)+'][49][ID]':lastId;
  cmd['c'+i]=encode(method,{...params,filter:{...params.filter,'>ID':after},order:{ID:'ASC'},start:-1})
   .replace(/%24result%5Bc(\d+)%5D%5B49%5D%5BID%5D/g,(_,n)=>'$result[c'+n+'][49][ID]');
 }return cmd;
}
function log(event,extra={}){console.log(JSON.stringify({component:'topsense-full-deal-export',event,...extra,at:new Date().toISOString()}))}
async function scan(method,params,handle,{pagesPerBatch=20,phase=method,pin=true,allowDuplicates=false,cursor=false}={}){
 state.phase=phase;state.done=0;
 let upper=null;
 if(pin){const p=await request(method,{...params,order:{ID:'DESC'},select:['ID'],start:0});upper=p.result?.[0]?.ID;if(!upper){state.total=0;return {total:0,upperId:null}}}
 const filter={...params.filter,...(upper?{'<=ID':upper}:{})};
 const first=await request(method,{...params,filter,order:{ID:'ASC'},start:0});
 if(!Array.isArray(first.result))throw Error('list_invalid');
 const total=Number(first.total??first.result.length);state.total=total;
 if(total>1500000)throw Error('census_safety_limit');
 const seen=new Set();let rawCount=0;
 function take(rows){rawCount+=rows.length;for(const row of rows){const id=str(row.ID);if(!id)throw Error('row_without_id');if(seen.has(id))continue;seen.add(id);handle(row)}state.done=seen.size}
 take(first.result);log('scan-start',{phase,total,upperId:upper});
 if(cursor&&first.result.length){
  let last=str(first.result.at(-1).ID),round=0,single=false;
  while(rawCount<total){
   const count=single?1:Math.min(pagesPerBatch,Math.ceil((total-rawCount)/50));
   const cmd=cursorCommands(method,{...params,filter},last,count);
   const result=(await request('batch',{halt:1,cmd})).result;
   if(!result?.result)throw Error('invalid_cursor_batch');
   let advanced=false;
   for(let i=0;i<count;i++){
    const key='c'+i,rows=result.result[key];
    if(result.result_error?.[key]||!Array.isArray(rows)){if(i===0)throw Error('cursor_read_'+str(result.result_error?.[key]?.error||'missing'));single=true;break}
    if(!rows.length)break;
    const end=str(rows.at(-1).ID);if(Number(end)<=Number(last))throw Error('cursor_did_not_advance');
    take(rows);last=end;advanced=true;if(rows.length<50)break;
   }
   if(!advanced)throw Error('incomplete_cursor_'+phase);
   if(round++%5===0)log('scan-progress',{phase,done:seen.size,total,mode:'id_cursor_no_recount'});
  }
  if((allowDuplicates?rawCount:seen.size)!==total)throw Error('incomplete_'+phase+'_'+seen.size+'_of_'+total);
  log('scan-complete',{phase,done:seen.size,total,rawRows:rawCount});return {total,uniqueRows:seen.size,rawRows:rawCount,upperId:upper,mode:'id_cursor_no_recount'};
 }
 const starts=[];for(let start=50;start<total;start+=50)starts.push(start);
 for(let i=0;i<starts.length;i+=pagesPerBatch){
  const pages=await batch(starts.slice(i,i+pagesPerBatch).map(start=>({method,params:{...params,filter,order:{ID:'ASC'},start}})));
  for(const rows of pages){if(!Array.isArray(rows))throw Error('batch_list_invalid');take(rows)}
  if(i===0||i%(pagesPerBatch*5)===0)log('scan-progress',{phase,done:seen.size,total});
 }
 if((allowDuplicates?rawCount:seen.size)!==total)throw Error('incomplete_'+phase+'_'+seen.size+'_of_'+total);
 log('scan-complete',{phase,done:seen.size,total,rawRows:rawCount});return {total,uniqueRows:seen.size,rawRows:rawCount,upperId:upper};
}
function original(raw){
 let text=str(raw).split(/<blockquote\b|\[quote\b/i)[0].replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi,'').replace(/<br\s*\/?>|<\/(?:p|div|tr|li)>/gi,'\n').replace(/<[^>]*>/g,' ').replace(/&nbsp;|&#160;/g,' ').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/\r/g,'');
 const lines=text.split('\n'),out=[];let body=false,headers=false;
 for(const line of lines){
  if(!body&&/^(?:От|From|Кому|To|Отправлено|Sent|Тема|Subject|Дата|Date)\s*:/i.test(line.trim())){headers=true;continue}
  if(!body&&headers&&!line.trim())continue;
  if(!line.trim()&&!body)continue;
  if(body&&/^(?:\s*>|\s*[-_]{5,}|\s*(?:От|From|Кому|To|Отправлено|Sent)\s*:|\s*On .+wrote:)/i.test(line))break;
  body=true;out.push(line);
 }return out.join('\n');
}
const own=e=>/@(?:topsense\.su|top-sense\.ru|detector-gaza\.ru|ekomonitor\.ru|rutector\.email)$/i.test(e);
function facts(a){
 const text=original(a.DESCRIPTION),lines=text.split('\n').map(str).filter(Boolean);
 const communications=(a.COMMUNICATIONS||[]).map(x=>({type:x.ENTITY_TYPE_ID,id:x.ENTITY_ID,value:str(x.VALUE)}));
 const senders=uniq(communications.flatMap(c=>c.value.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)||[])).filter(e=>!own(e));
 const mailValues=uniq(text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)||[]).filter(e=>!own(e));
 const tail=lines.slice(-45).join('\n').slice(-6500);
 const legal=uniq([...tail.matchAll(/(?:ООО|ПАО|ОАО|ЗАО|АО|ИП|ТОО)\s*[«“"']([^»”"'\n]{2,100})[»”"']/giu)].map(m=>m[0]));
 const inns=uniq([...text.matchAll(/(?:ИНН|INN)\s*[:№#-]?\s*(\d{10}|\d{12})(?!\d)/gi)].map(m=>m[1]));
 const sites=uniq(text.match(/https?:\/\/[a-z0-9а-я.-]+\.[a-zа-я]{2,}(?:\/[^\s<>"']*)?/giu)||[]).slice(0,8);
 const activityLines=lines.filter(l=>/(?:основн.{0,30}деятельност|оказыва.{0,40}услуг|выполня.{0,40}работ|специализир|строительн|строительно|монтажн|буров|инжиниринг|подряд|ИНН|регион|област|республик|край\b)/i.test(l)).filter(l=>l.length<700).slice(0,16);
 const allMail=uniq(text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)||[]);
 const onlyOwn=!senders.length&&allMail.length&&allMail.every(own);
 const people=onlyOwn?[]:require('./contractor-export').extractPeople(text,communications.map(x=>({VALUE:x.value})),'Письмо CRM '+a.ID).slice(0,8);
 const firstParty=require('./crm-first-party-activity').discover(text,a.ID);
 return {id:str(a.ID),at:str(a.START_TIME||a.CREATED),subject:str(a.SUBJECT).slice(0,180),senders,mailValues:mailValues.slice(0,8),mailOverflow:mailValues.length>8,communications:communications.slice(0,8),legal,inns,sites,activityLines,tail:tail.slice(-2200),head:lines.slice(0,5).join('\n').slice(0,500),people,firstParty};
}
function fold(old,f){
 const sample={id:f.id,at:f.at,tail:f.tail,head:f.head,subject:f.subject};
 if(!old)old={count:0,first:sample,last:sample,senders:[],legal:[],inns:[],sites:[],activityLines:[],people:[],firstParty:[],contactIds:[]};
 old.count++;if(Number(f.id)<Number(old.first.id))old.first=sample;if(Number(f.id)>Number(old.last.id))old.last=sample;
 for(const [key,limit]of [['senders',12],['legal',12],['inns',6],['sites',8],['activityLines',12]])old[key]=uniq([...old[key],...f[key]]).slice(0,limit);
 const byPerson=new Map(old.people.map(p=>[str(p.name)+'|'+(p.emails||[]).join('|'),p]));for(const p of f.people)byPerson.set(str(p.name)+'|'+(p.emails||[]).join('|'),p);
 old.people=[...byPerson.values()].slice(0,20);
 const byActivity=new Map(old.firstParty.map(p=>[JSON.stringify(p),p]));for(const p of f.firstParty)byActivity.set(JSON.stringify(p),p);old.firstParty=[...byActivity.values()].slice(0,12);
 old.contactIds=uniq([...old.contactIds,...f.communications.filter(c=>Number(c.type)===3).map(c=>c.id)]).slice(0,25);
 return old;
}
function denseEncode(bytes){let bits=0,acc=0;const out=[];for(const byte of bytes){acc=(acc<<8)|byte;bits+=8;while(bits>=15){bits-=15;const v=(acc>>>bits)&32767;out.push(String.fromCharCode(v<20992?0x4e00+v:v<27584?0x3400+v-20992:0xac00+v-27584));acc&=(1<<bits)-1}}
 if(bits){const v=(acc<<(15-bits))&32767;out.push(String.fromCharCode(v<20992?0x4e00+v:v<27584?0x3400+v-20992:0xac00+v-27584))}return out.join('')}
function denseDecode(text,size){let bits=0,acc=0,at=0;const out=Buffer.alloc(size);for(const char of text.normalize('NFC')){const c=char.charCodeAt(0),v=c>=0x4e00&&c<0xa000?c-0x4e00:c>=0x3400&&c<0x4dc0?c-0x3400+20992:c>=0xac00&&c<0xc040?c-0xac00+27584:-1;if(v<0)throw Error('invalid_dense_text');acc=(acc<<15)|v;bits+=15;while(bits>=8){bits-=8;if(at<size)out[at++]=(acc>>>bits)&255;acc&=(1<<bits)-1}}if(at!==size)throw Error('dense_size_mismatch');return out}
async function loadPacked(runId){
 const url=str(process.env.GOOGLE_SHEET_STORE_URL),secret=str(process.env.GOOGLE_SHEET_STORE_SECRET);if(!url||!secret)return null;
 const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'load',secret}),signal:AbortSignal.timeout(180000)});
 const d=await r.json();if(!r.ok||!Array.isArray(d.rows))throw Error('core_restore_unavailable');
 const found=d.rows.filter(x=>str(x.key).startsWith('export:full-deals:'+runId+':'));
 const m=found.find(x=>str(x.key).endsWith(':manifest'))?.payload;
 const parts=new Map();for(const p of found)if(p.payload?.recordType==='topsense-full-deals-part')parts.set(Number(p.payload.index),p.payload);
 if(!parts.size)return null;const rows=[...parts.values()].sort((a,b)=>a.index-b.index);if(rows.some((p,i)=>p.index!==i+1))return null;
 if(m&&rows.length!==m.parts)return null;
 try{const packed=rows.map(p=>p.data).join(''),gzip=m?.encoding==='gzip-base32768'?denseDecode(packed,m.gzipBytes):Buffer.from(packed,'base64'),raw=zlib.gunzipSync(gzip);
  if(m&&crypto.createHash('sha256').update(raw).digest('hex')!==m.sha256)throw Error('core_digest_mismatch');
  const data=JSON.parse(raw.toString());if(!Array.isArray(data.deals)||!Array.isArray(data.contacts)||!Array.isArray(data.companies))return null;
  Object.defineProperty(data,'fullCensusManifest',{value:m});log('core-restored',{runId,deals:data.deals.length,contacts:data.contacts.length});return data;
 }catch{return null}
}
async function checkpoint(runId,payload,manifest){
 const raw=Buffer.from(JSON.stringify(payload)),gzip=zlib.gzipSync(raw,{level:6}),packed=denseEncode(gzip),rows=[];
 for(let at=0;at<packed.length;at+=44000){const index=rows.length+1;rows.push({key:'export:full-deals:'+runId+':part:'+String(index).padStart(4,'0'),payload:{recordType:'topsense-full-deals-part',runId,index,data:packed.slice(at,at+44000)}})}
 const complete={...manifest,recordType:'topsense-full-deals-manifest',runId,status:'complete',parts:rows.length,encoding:'gzip-base32768',sha256:crypto.createHash('sha256').update(raw).digest('hex'),rawBytes:raw.length,gzipBytes:gzip.length,completedAt:new Date().toISOString()};
 const url=str(process.env.GOOGLE_SHEET_STORE_URL),secret=str(process.env.GOOGLE_SHEET_STORE_SECRET);if(!url||!secret)throw Error('private_store_unconfigured');
 state.phase='checkpoint';log('checkpoint-start',{parts:complete.parts,rawBytes:raw.length,gzipBytes:gzip.length});
 async function write(batch){for(let attempt=0;attempt<3;attempt++)try{
  const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'upsert',secret,rows:batch}),signal:AbortSignal.timeout(180000)});
  const d=await r.json();if(!r.ok||d.ok===false)throw Error('checkpoint_rejected');return;
 }catch(e){if(attempt===2)throw e;await pause(3000)}}
 for(let at=0;at<rows.length;at+=10){await write(rows.slice(at,at+10));log('checkpoint-progress',{runId,written:Math.min(at+10,rows.length),parts:rows.length})}
 await write([{key:'export:full-deals:'+runId+':manifest',payload:complete}]);return complete;
}
async function run(runId){
 if(process.env.TOPSENSE_ANALYTICS_READONLY!=='1')throw Error('readonly_required');
 let reuse=null;const reuseId=str(process.env.TOPSENSE_FULL_CENSUS_REUSE_RUN);
 if(reuseId)try{reuse=await loadPacked(reuseId)}catch{log('core-restore-fallback',{runId:reuseId})}
 if(reuse?.fullCensusManifest?.incomingScan&&reuse.fullCensusManifest.completeScan&&reuse.mailFactsByDeal&&reuse.lastByDeal&&reuse.lastByCompany&&reuse.lastByContact&&Array.isArray(reuse.users)){
  log('full-census-reused',{runId:reuseId,deals:reuse.deals.length});
  state.status='census_complete';state.phase='website-ownership';
  const web=await require('./full-deal-web-proof').run(runId,reuse);
  state.status='complete';log('complete',{runId,censusRunId:reuseId,reused:true,websiteProof:web});return {runId,censusRunId:reuseId,reused:true};
 }
 const startedAt=reuse?.startedAt||new Date().toISOString(),deals=[],companies=[],contacts=[],requisites=[],users=[];
 const fieldData=(await request('crm.deal.fields',{})).result;
 const extraFields=Object.entries(fieldData||{}).filter(([k,v])=>k.startsWith('UF_')&&/(?:инн|компани|организац|телефон|e.?mail|почт|регион|сайт|контакт|фио|должност)/i.test([v.title,v.formLabel,v.listLabel].join(' '))).map(([k])=>k);
 let dealScan,companyScan,contactScan;
 if(reuse){deals.push(...reuse.deals);companies.push(...reuse.companies);contacts.push(...reuse.contacts);requisites.push(...reuse.requisites);dealScan={total:deals.length,reused:true};companyScan={total:companies.length,reused:true};contactScan={total:contacts.length,reused:true}}
 else{
 dealScan=await scan('crm.deal.list',{select:['ID','TITLE','COMPANY_ID','CONTACT_ID','ASSIGNED_BY_ID','COMMENTS','ADDITIONAL_INFO','DATE_CREATE','DATE_MODIFY',...extraFields]},d=>deals.push(d),{phase:'all-deals',pagesPerBatch:40});
 companyScan=await scan('crm.company.list',{select:['ID','TITLE','PHONE','EMAIL','WEB','ADDRESS','ADDRESS_CITY','ADDRESS_REGION','ADDRESS_PROVINCE','ASSIGNED_BY_ID','COMMENTS']},c=>companies.push(c),{phase:'all-company-cards',pagesPerBatch:40});
 contactScan=await scan('crm.contact.list',{select:['ID','NAME','SECOND_NAME','LAST_NAME','POST','PHONE','EMAIL','COMPANY_ID']},c=>{
  if(Array.isArray(c.EMAIL)&&c.EMAIL.length>10){c.EMAIL_OVERFLOW=c.EMAIL.length;c.EMAIL=[]}
  contacts.push(c);
 },{phase:'all-contact-cards',pagesPerBatch:40});
 try{await scan('crm.requisite.list',{select:['ID','ENTITY_TYPE_ID','ENTITY_ID','RQ_INN','RQ_NAME','RQ_ADDR']},r=>requisites.push(r),{phase:'requisites',pagesPerBatch:40})}catch(e){state.requisiteError=str(e.message)}
 }
 const dealById=new Map(deals.map(d=>[str(d.ID),d]));
 state.phase='deal-contact-links';state.total=deals.length;state.done=0;
 for(let i=0;i<deals.length;i+=50){
  const set=deals.slice(i,i+50),parts=await batch(set.map(d=>({method:'crm.deal.contact.items.get',params:{id:d.ID}})));
  parts.forEach((p,j)=>set[j].CONTACT_IDS=uniq((Array.isArray(p)?p:[]).map(x=>x.CONTACT_ID)));
  state.done+=set.length;if(i%1000===0)log('links-progress',{done:state.done,total:state.total});
 }
 const mailFactsByDeal=new Map();let mailFacts=0;
 const incomingScan=await scan('crm.activity.list',{filter:{BINDINGS:[{OWNER_TYPE_ID:2}],TYPE_ID:4,DIRECTION:1},select:['ID','OWNER_ID','OWNER_TYPE_ID','BINDINGS','TYPE_ID','DIRECTION','DESCRIPTION','SUBJECT','COMMUNICATIONS','START_TIME','CREATED']},a=>{
  const refs=uniq([...(Number(a.OWNER_TYPE_ID)===2?[a.OWNER_ID]:[]),...(a.BINDINGS||[]).filter(b=>Number(b.OWNER_TYPE_ID)===2).map(b=>b.OWNER_ID)]).filter(id=>dealById.has(id));
  if(!refs.length)return;
  const f=facts(a);mailFacts++;
  for(const id of refs)mailFactsByDeal.set(id,fold(mailFactsByDeal.get(id),f));
 },{phase:'all-incoming-deal-emails',pagesPerBatch:8,allowDuplicates:true,cursor:true});
 const lastByDeal={},lastByCompany={},lastByContact={};
 const completeScan=await scan('crm.activity.list',{filter:{COMPLETED:'Y','@TYPE_ID':[1,2,4]},select:['ID','OWNER_ID','OWNER_TYPE_ID','BINDINGS','TYPE_ID','COMPLETED','START_TIME','CREATED']},a=>{
  const at=[a.START_TIME,a.CREATED].find(v=>Number.isFinite(Date.parse(v))&&Date.parse(v)<=Date.now());if(!at)return;
  const bindings=[{OWNER_TYPE_ID:a.OWNER_TYPE_ID,OWNER_ID:a.OWNER_ID},...(a.BINDINGS||[])];
  for(const b of bindings){const map=Number(b.OWNER_TYPE_ID)===2?lastByDeal:Number(b.OWNER_TYPE_ID)===4?lastByCompany:Number(b.OWNER_TYPE_ID)===3?lastByContact:null,id=str(b.OWNER_ID);
   if(map&&id&&(!map[id]||Date.parse(at)>Date.parse(map[id].at)))map[id]={at:new Date(at).toISOString(),id:str(a.ID)};
  }
 },{phase:'all-completed-communications',pagesPerBatch:20,cursor:true});
 const managerIds=uniq([...deals.map(d=>d.ASSIGNED_BY_ID),...companies.map(c=>c.ASSIGNED_BY_ID)]).filter(id=>/^\d+$/.test(id)&&Number(id)>0);
 for(let i=0;i<managerIds.length;i+=40){const set=managerIds.slice(i,i+40),parts=await batch(set.map(id=>({method:'user.get',params:{ID:id}})));
  parts.forEach((p,j)=>{const u=(Array.isArray(p)?p:[]).find(x=>str(x.ID)===set[j]);if(u)users.push({ID:u.ID,NAME:u.NAME,LAST_NAME:u.LAST_NAME,SECOND_NAME:u.SECOND_NAME})});
 }
 const source=require('./crm-dashboard').data(()=>[]);
 const analytic=(source.companies||[]).map(c=>Object.fromEntries(['id','name','originalName','aliases','organizationType','type','category','companyCardMissing','crmIdList','dealRefs','canonicalInn','inn','crmRegion','crmCity','siteCandidate','siteProfileUrl','siteVerified','siteSource','typeSource','segmentSource','verification','identityVerified','nameStatus','websiteResearch'].filter(k=>c[k]!=null).map(k=>[k,c[k]])));
 const cachedProfiles=analytic.map(c=>({id:c.id,...require('./website-profiler').get(c.id)})).filter(p=>!['site_pending','site_absent'].includes(p.status));
 const payload={version:1,startedAt,deals,companies,contacts,requisites,users,analytic,cachedProfiles,mailFactsByDeal:Object.fromEntries(mailFactsByDeal),lastByDeal,lastByCompany,lastByContact,extraFields,fieldLabels:Object.fromEntries(extraFields.map(k=>[k,fieldData[k].title||fieldData[k].formLabel||k]))};
 const manifest={startedAt,dealScan,companyScan,contactScan,incomingScan,completeScan,deals:deals.length,withoutCompanyCard:deals.filter(d=>!Number(d.COMPANY_ID)).length,contactCards:contacts.length,analyticCompanies:analytic.length,incomingFacts:mailFacts,dealsWithMailFacts:mailFactsByDeal.size,requisiteError:state.requisiteError||null};
 const completed=await checkpoint(runId,payload,manifest);state.status='census_complete';log('census-complete',completed);
 state.phase='website-ownership';const web=await require('./full-deal-web-proof').run(runId,payload);
 state.status='complete';log('complete',{...completed,websiteProof:web});return completed;
}
async function tick(){
 const id=str(process.env.TOPSENSE_FULL_DEAL_EXPORT_RUN);
 if(!/^[a-zA-Z0-9_-]{1,60}$/.test(id)||state.running||['complete','error'].includes(state.status))return;
 const saved=require('./crm-dashboard').restorationStatus();
 if(saved.loading||!saved.loadedAt||saved.error||saved.crmStatus!=='ready'||require('./analytics-classification-runner').stats().running||require('./contractor-export').stats().running)return;
 state.running=true;state.status='reading';log('started',{runId:id});
 try{await run(id)}catch(e){state.status='error';state.error=str(e.message).slice(0,160);log('error',{error:state.error,phase:state.phase})}finally{state.running=false}
}
module.exports={tick,stats:()=>({...state}),encode,original,fold,run,checkpoint,cursorCommands,denseEncode,denseDecode};
