"use strict";
// On-demand PRIVATE export. Read-only Bitrix calls, no AI calls, no public
// download route. Results use the existing private analytics checkpoint.
const HEADERS=["Название","Род деятельности","Сайт","Регион","ФИО сотрудника","Должность сотрудника",
 "Телефон сотрудника","E-mail сотрудника","Общий телефон компании","Общий e-mail компании",
 "Ответственный менеджер","Дата последнего контакта"];
const str=v=>String(v??"").trim(),uniq=a=>[...new Set(a.map(str).filter(Boolean))];
const ids=a=>uniq(a).filter(x=>/^\d+$/.test(x)&&Number(x)>0);
const values=v=>Array.isArray(v)?v.flatMap(values):v&&typeof v==="object"?[str(v.VALUE||v.value)].filter(Boolean):[str(v)].filter(Boolean);
const join=a=>uniq(a).join("\n"),own=e=>/@(?:topsense\.su|top-sense\.ru|detector-gaza\.ru|ekomonitor\.ru|rutector\.email)$/i.test(e);
const emailKey=e=>str(e).toLowerCase(),phoneKey=p=>str(p).replace(/\D/g,"").replace(/^8(?=\d{10}$)/,"7");
const generic=e=>/^(?:info|sales|office|mail|contact|reception|zakaz|zakazy|order|support|hello|admin|secretar|priemnaya)@/i.test(e);
let state={status:"not_started",running:false,companies:0,processed:0,rows:0,parts:0,error:null,runId:null};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
let nextCrmRequest=0;
function htmlText(raw){return str(raw).split(/<blockquote\b|\[quote\b/i)[0]
 .replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi,"")
 .replace(/<br\s*\/?>|<\/(?:p|div|tr|li)>/gi,"\n").replace(/<[^>]*>/g," ")
 .replace(/&nbsp;|&#160;/gi," ").replace(/&amp;/gi,"&").replace(/&quot;/gi,'"')
 .replace(/&lt;/gi,"<").replace(/&gt;/gi,">").replace(/\r/g,"")}
function originalText(raw){
 const text=htmlText(raw),lines=text.split("\n"),out=[];
 for(const line of lines){
  if(out.some(l=>l.trim())&&/^(?:\s*>|\s*[-_]{4,}|\s*(?:От|From|Кому|To|Отправлено|Sent)\s*:|\s*On .+wrote:|\s*.*писал\(а\):)/i.test(line))break;
  out.push(line);
 }
 return out.join("\n").slice(0,20000);
}
function extractPeople(raw,communications=[],source="",strict=false){
 const text=originalText(raw),lines=text.split("\n").map(x=>x.replace(/\s+/g," ").trim()).filter(Boolean);
 const role=/(?:директор|инженер|менеджер|специалист|начальник|руководитель|снабжен|закуп|заместител|прораб|мастер|координатор)/i;
 const mails=uniq([...communications.flatMap(c=>values(c.VALUE)).flatMap(v=>v.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)||[]),
  ...(text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)||[])]).filter(e=>!own(e));
 const people=[];
 for(let i=0;i<lines.length;i++){
  const labeled=/^(?:ФИО|контактное лицо|контакт|с уважением)\s*[:,-]?\s*/i.test(lines[i]);
  const line=lines[i].replace(/^(?:ФИО|контактное лицо|контакт|с уважением)\s*[:,-]?\s*/i,"").replace(/[,;]+$/g,"");
  if(!/^[А-ЯЁ][а-яё-]{1,30}\s+[А-ЯЁ][а-яё-]{1,30}(?:\s+[А-ЯЁ][а-яё-]{1,30})?$/u.test(line))continue;
  if(/уважением|отдел|область|район|город|менеджер|директор|нижний|великий|новгород|технический|главный|российская/i.test(line))continue;
  const around=lines.slice(Math.max(0,i-3),i+8),block=around.join("\n");
  const signature=lines.slice(Math.max(0,i-6),i+1).some(l=>/с уважением/i.test(l));
  if(strict&&!labeled&&!signature)continue;
  if(!labeled&&!signature&&!around.some(l=>role.test(l)))continue;
  const localMails=uniq(block.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)||[]).filter(e=>!own(e));
  const directEmails=localMails.length===1?localMails:mails.length===1?mails:[];
  const phones=[];
  for(const l of around){if(/факс|при[её]мн|общий телефон|телефон офиса/i.test(l))continue;
   phones.push(...(l.match(/(?:\+7|8)[\s().-]*\d{3}[\s().-]*\d{3}[\s().-]*\d{2}[\s().-]*\d{2}(?:\s*(?:доб\.?|ext\.?)\s*\d{1,6})?/gi)||[]));}
  people.push({name:line,post:around.find(l=>role.test(l)&&l!==lines[i])||"",phones:uniq(phones),emails:directEmails,source});
 }
 // An inbound sender is useful even where the original mail omits a name.
 if(!people.length&&!strict)for(const e of mails)people.push({name:"",post:"",phones:[],emails:[e],source});
 return people;
}
function region(c){
 const explicit=uniq([c.ADDRESS_REGION,c.ADDRESS_PROVINCE]).filter(Boolean);
 if(explicit.length)return explicit.join(", ");
 const city=str(c.ADDRESS_CITY);
 return /^(?:москва|санкт-петербург|севастополь)$/i.test(city)?city:"";
}
function lastContact(rows,now=Date.now()){
 let best=null;
 for(const a of rows||[]){
  if(str(a.COMPLETED)!=="Y"||![1,2,4].includes(Number(a.TYPE_ID)))continue;
  const at=[a.START_TIME,a.CREATED].find(v=>Number.isFinite(Date.parse(v||""))&&Date.parse(v)<=now);
  if(at&&(!best||Date.parse(at)>Date.parse(best.at)))best={at:new Date(at).toISOString(),id:str(a.ID)};
 }
 return best;
}
function isContractor(c,taxonomy){
 const t=taxonomy.find(t=>t.name===c.organizationType||t.name===c.type);
 return Boolean(t&&(t.family==="Подрядчики"||/(?:^|;)\s*Подрядчики\s*(?:;|$)/.test(t.directions||""))||c.category==="Подрядчики");
}
function mergePeople(input,generalPhones=[],generalEmails=[]){
 const out=[],ph=new Set(generalPhones.map(phoneKey)),em=new Set(generalEmails.map(emailKey));
 for(const p of input){
  const emails=uniq(p.emails||[]).filter(e=>!own(e)&&!em.has(emailKey(e))&&!generic(e));
  const phones=uniq(p.phones||[]).filter(v=>!ph.has(phoneKey(v)));
  const found=out.find(q=>p.contactId&&p.contactId===q.contactId||!(p.contactId&&q.contactId&&p.contactId!==q.contactId)&&p.name&&q.name&&p.name.toLowerCase()===q.name.toLowerCase()||
   emails.some(e=>q.emails.some(x=>emailKey(x)===emailKey(e))));
  if(found){if(p.priority>found.priority){found.name=p.name||found.name;found.post=p.post||found.post;found.priority=p.priority;}
   else{found.name=found.name||p.name;found.post=found.post||p.post}
   found.phones=uniq([...found.phones,...phones]);found.emails=uniq([...found.emails,...emails]);found.sources=uniq([...found.sources,p.source]);
  }else if(p.name||p.post||phones.length||emails.length)out.push({...p,phones,emails,sources:[p.source]});
 }
 return out;
}
async function crm(method,params){
 const allowed=["crm.company.list","crm.company.contact.items.get","crm.contact.list","crm.deal.list","crm.deal.get","crm.deal.contact.items.get","crm.activity.list","user.get"];
 if(!allowed.includes(method))throw Error("read_method_not_allowed");
 const base=str(process.env.BITRIX_WEBHOOK_BASE);if(!base)throw Error("crm_unconfigured");
 for(let n=0;n<3;n++){
  try{
   // Keep the shared webhook below its sustained read quota, even with two
   // workers. Reserve a start slot before yielding to the other worker.
   const slot=Math.max(Date.now(),nextCrmRequest);nextCrmRequest=slot+550;
   if(slot>Date.now())await wait(slot-Date.now());
   const r=await fetch(new URL(method+".json",base.replace(/\/?$/,"/")),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(params),signal:AbortSignal.timeout(30000)});
   const d=await r.json();if(!r.ok||d.error)throw Error("crm_read_"+str(d.error||r.status));return d;
  }catch(e){if(n===2)throw e;await wait(700*(n+1))}
 }
}
async function list(method,params,max=30000){
 const out=[];let start=0;
 while(true){const d=await crm(method,{...params,start});if(!Array.isArray(d.result))throw Error("crm_list_invalid");
  out.push(...d.result);if(out.length>max)throw Error("crm_list_safety_limit");
  if(d.next==null)return out;start=Number(d.next);await wait(100);}
}
async function parallel(items,fn,workers=2){let i=0;await Promise.all(Array.from({length:workers},async()=>{while(i<items.length){const at=i++;await fn(items[at],at)}}))}
async function fetchChunks(method,filterKey,identifiers,select){
 const out=[];for(let i=0;i<identifiers.length;i+=40)out.push(...await list(method,{filter:{[filterKey]:identifiers.slice(i,i+40)},select,order:{ID:"ASC"}}));return out;
}
async function checkpoint(rows){
 const endpoint=str(process.env.GOOGLE_SHEET_STORE_URL),secret=str(process.env.GOOGLE_SHEET_STORE_SECRET);
 if(!endpoint||!secret)throw Error("private_store_unconfigured");
 for(let n=0;n<2;n++){
  try{const r=await fetch(endpoint,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"upsert",secret,rows}),signal:AbortSignal.timeout(120000)});
   const d=await r.json();if(!r.ok||d.ok===false)throw Error("export_checkpoint_rejected");return;
  }catch(e){if(n===1)throw e;await wait(2000)}
 }
}
async function run(runId,source){
 if(process.env.TOPSENSE_ANALYTICS_READONLY!=="1")throw Error("readonly_required");
 const taxonomy=require("./client-taxonomy").all();
 const companies=(source.companies||[]).filter(c=>isContractor(c,taxonomy));
 log("started",{companies:companies.length,runId});
 const companyIds=ids(companies.flatMap(c=>c.companyCardMissing?[]:c.crmIdList?.length?c.crmIdList:[c.id]));
 const rawCompanies=await fetchChunks("crm.company.list","@ID",companyIds,["ID","TITLE","PHONE","EMAIL","WEB","ADDRESS_REGION","ADDRESS_PROVINCE","ADDRESS_CITY","ASSIGNED_BY_ID"]);
 const companyMap=new Map(rawCompanies.map(c=>[str(c.ID),c]));
 const allDeals=await fetchChunks("crm.deal.list","@COMPANY_ID",companyIds,["ID","TITLE","COMPANY_ID","CONTACT_ID","ASSIGNED_BY_ID","DATE_CREATE","DATE_MODIFY","COMMENTS"]);
 const dealMap=new Map(allDeals.map(d=>[str(d.ID),d]));
 const extraDealIds=ids(companies.flatMap(c=>(c.dealRefs||[]).map(d=>d.id))).filter(id=>!dealMap.has(id));
 await parallel(extraDealIds,async id=>{try{const d=await crm("crm.deal.get",{id});dealMap.set(id,d.result)}catch{state.readErrors=(state.readErrors||0)+1}});
 let checkedDeals=0;
 await parallel([...dealMap.keys()],async id=>{try{const d=await crm("crm.deal.contact.items.get",{id});
  dealMap.get(id).CONTACT_IDS=ids((d.result||[]).map(x=>x.CONTACT_ID));
 }catch{state.readErrors=(state.readErrors||0)+1}
  if(++checkedDeals%100===0)log("deal-contact-progress",{processed:checkedDeals,total:dealMap.size});
 });
 const contactSets=new Map(companies.map(c=>[str(c.id),new Set()]));
 await parallel(companyIds,async id=>{try{const d=await crm("crm.company.contact.items.get",{id});
  for(const c of companies){if((c.crmIdList?.length?c.crmIdList:[c.id]).map(str).includes(id))for(const x of d.result||[])if(x.CONTACT_ID)contactSets.get(str(c.id)).add(str(x.CONTACT_ID));}
 }catch{state.readErrors=(state.readErrors||0)+1}});
 const working=companies.map(c=>{
  const linkedIds=new Set(ids(c.companyCardMissing?[]:c.crmIdList?.length?c.crmIdList:[c.id]));
  const refIds=new Set(ids((c.dealRefs||[]).map(d=>d.id)));
  const deals=[...dealMap.values()].filter(d=>linkedIds.has(str(d.COMPANY_ID))||refIds.has(str(d.ID)));
  const contacts=contactSets.get(str(c.id));for(const d of deals)for(const id of ids([d.CONTACT_ID,...(Array.isArray(d.CONTACT_IDS)?d.CONTACT_IDS:[])]))contacts.add(id);
  const raw=[...linkedIds].map(id=>companyMap.get(id)).filter(Boolean);
  const errors=[];
  if(c.companyCardMissing&&Number(c.crmDealCount)>refIds.size)errors.push("В архиве сохранена только часть связей со сделками: "+refIds.size+" из "+c.crmDealCount);
  return {c,linkedIds,deals,contacts,raw,people:[],last:null,errors};
 });
 state.companies=working.length;log("source-ready",{companies:working.length,crmCompanies:companyIds.length,deals:dealMap.size});
 // Read source deal fields, original incoming mail and completed contact
 // activities. All incoming pages are inspected, not just the latest letter.
 await parallel(working,async w=>{
  for(const d of w.deals)w.people.push(...extractPeople(d.COMMENTS||"",[],"Сделка "+d.ID,true));
  const bindings=[...[...w.linkedIds].map(id=>({OWNER_TYPE_ID:4,OWNER_ID:Number(id)})),...w.deals.map(d=>({OWNER_TYPE_ID:2,OWNER_ID:Number(d.ID)})),...[...w.contacts].map(id=>({OWNER_TYPE_ID:3,OWNER_ID:Number(id)}))];
  for(let offset=0;offset<bindings.length;offset+=40){
   const b=bindings.slice(offset,offset+40);
   try{const incoming=await list("crm.activity.list",{filter:{BINDINGS:b,TYPE_ID:4,DIRECTION:1},order:{ID:"ASC"},select:["ID","TYPE_ID","DIRECTION","DESCRIPTION","COMMUNICATIONS","START_TIME","CREATED"]},20000);
    for(const a of incoming){for(const x of a.COMMUNICATIONS||[])if(Number(x.ENTITY_TYPE_ID)===3&&/^\d+$/.test(str(x.ENTITY_ID)))w.contacts.add(str(x.ENTITY_ID));
     w.people.push(...extractPeople(a.DESCRIPTION,a.COMMUNICATIONS||[],"Письмо CRM "+a.ID));}
   }catch{w.errors.push("Не удалось прочитать всю входящую переписку")}
   try{const d=await crm("crm.activity.list",{filter:{BINDINGS:b,COMPLETED:"Y","@TYPE_ID":[1,2,4],"<=START_TIME":new Date().toISOString()},order:{START_TIME:"DESC"},select:["ID","TYPE_ID","COMPLETED","START_TIME","CREATED"],start:0});
    const last=lastContact(d.result);if(last&&(!w.last||last.at>w.last.at))w.last=last;
   }catch{w.errors.push("Дата последнего контакта не проверена")}
  }
  state.processed++;if(state.processed%20===0)log("reading-progress",{processed:state.processed,total:working.length});
 });
 const contactIds=ids(working.flatMap(w=>[...w.contacts]));
 const rawContacts=await fetchChunks("crm.contact.list","@ID",contactIds,["ID","NAME","SECOND_NAME","LAST_NAME","POST","PHONE","EMAIL","COMPANY_ID"]);
 const contactMap=new Map(rawContacts.map(c=>[str(c.ID),c]));
 const managerIds=ids(working.flatMap(w=>[w.c.responsibleId,...w.raw.map(c=>c.ASSIGNED_BY_ID),...w.deals.map(d=>d.ASSIGNED_BY_ID)]));
 const users=new Map();await parallel(managerIds,async id=>{try{const d=await crm("user.get",{ID:id});const u=Array.isArray(d.result)?d.result[0]:null;if(u)users.set(id,join([u.LAST_NAME,u.NAME,u.SECOND_NAME]).replace(/\n/g," "))}catch{}});
 const output=[];
 for(const w of working){
  const genPhones=uniq(w.raw.flatMap(c=>values(c.PHONE))),genEmails=uniq(w.raw.flatMap(c=>values(c.EMAIL)));
  for(const e of w.people.flatMap(p=>p.emails||[]))if(generic(e))genEmails.push(e);
  const cardPeople=[...w.contacts].map(id=>contactMap.get(id)).filter(Boolean).map(p=>({contactId:str(p.ID),name:[p.LAST_NAME,p.NAME,p.SECOND_NAME].map(str).filter(Boolean).join(" "),post:str(p.POST),phones:values(p.PHONE),emails:values(p.EMAIL),source:"Контакт CRM "+p.ID,priority:2}));
  const people=mergePeople([...cardPeople,...w.people.map(p=>({...p,priority:1}))],genPhones,genEmails);
  const mostRecent=[...w.deals].sort((a,b)=>Date.parse(b.DATE_CREATE||0)-Date.parse(a.DATE_CREATE||0))[0];
  const managerId=str(w.c.responsibleId||w.raw[0]?.ASSIGNED_BY_ID||mostRecent?.ASSIGNED_BY_ID);
  const manager=users.get(managerId)||(managerId?"CRM ID "+managerId:"");
  const website=str(w.c.siteProfileUrl||w.c.siteVerified||w.c.siteCandidate||values(w.raw[0]?.WEB)[0]);
  const reg=join(w.raw.map(region))||str(w.c.crmRegion);
  const common=[str(w.c.name),str(w.c.organizationType||w.c.type),website,reg];
  const proof={companyKey:str(w.c.id),companyIds:[...w.linkedIds],dealIds:w.deals.map(d=>str(d.ID)),
   source:w.c.companyCardMissing?"Сделки без карточки компании":"Карточки CRM и связанные сделки",
   typeSource:str(w.c.segmentSource||w.c.typeSource||w.c.verification),
   managerId,lastActivityId:w.last?.id||"",warnings:uniq(w.errors)};
  for(const p of people.length?people:[{name:"",post:"",phones:[],emails:[],sources:[]}])output.push({values:[...common,p.name,p.post,join(p.phones),join(p.emails),join(genPhones),join(genEmails),manager,w.last?.at||""],
   provenance:{...proof,contactId:p.contactId||"",contactSources:p.sources||[]}});
 }
 const prefix="export:contractors:"+runId+":";let part=[],parts=0;
 async function flush(){if(!part.length)return;parts++;await checkpoint([{key:prefix+"part:"+String(parts).padStart(4,"0"),payload:{recordType:"topsense-contractor-export-part",runId,index:parts,rows:part}}]);part=[];state.parts=parts}
 for(const row of output){if(JSON.stringify([...part,row]).length>35000)await flush();part.push(row)}await flush();
 const manifest={recordType:"topsense-contractor-export",status:"complete",runId,headers:HEADERS,companies:working.length,readErrors:state.readErrors||0,
  rows:output.length,parts,at:new Date().toISOString(),sourceCompanyCount:source.companies.length,
  crmCompanies:working.filter(w=>!w.c.companyCardMissing).length,dealOnlyCompanies:working.filter(w=>w.c.companyCardMissing).length,
  withNamedPeople:working.filter(w=>output.some(r=>r.provenance.companyKey===str(w.c.id)&&r.values[4])).length,
  withGeneralPhone:working.filter(w=>w.raw.some(c=>values(c.PHONE).length)).length,
  withLastContact:working.filter(w=>w.last).length,warnings:working.filter(w=>w.errors.length).map(w=>({companyKey:w.c.id,warnings:w.errors})),
  notes:["Дата контакта: последняя завершённая активность звонка, письма или встречи по компании, контактам и её сделкам; дата изменения карточки не используется.",
   "Контакты взяты из карточек контактов, связанных сделок и оригинальных входящих писем. Цепочки цитирования не используются для привязки ФИО.",
   "Общие телефоны и почта отделены от персональных. Пустое поле означает отсутствие подтверждённых данных.",
   "Включены подрядчики и виды организаций, у которых направление Подрядчики указано в действующем классификаторе; предварительные назначения сохранены с источником."]};
 await checkpoint([{key:prefix+"manifest",payload:manifest}]);state.rows=output.length;state.status="complete";
 log("complete",{companies:working.length,rows:output.length,parts,dealOnlyCompanies:manifest.dealOnlyCompanies});return manifest;
}
function log(event,x){console.log(JSON.stringify({component:"topsense-contractor-export",event,...x,at:new Date().toISOString()}))}
async function tick(){
 const id=str(process.env.TOPSENSE_CONTRACTOR_EXPORT_RUN);
 if(!/^[a-zA-Z0-9_-]{1,60}$/.test(id)||state.running||["complete","error"].includes(state.status))return;
 const dashboard=require("./crm-dashboard"),saved=dashboard.restorationStatus();
 if(saved.loading||!saved.loadedAt||saved.error||saved.crmStatus!=="ready"||require("./analytics-memory-guard").shouldDefer()||require("./analytics-classification-runner").stats().running)return;
 state={...state,status:"reading",running:true,runId:id,error:null};
 try{await run(id,dashboard.data(()=>[]))}catch(e){state.status="error";state.error=str(e.message||e).slice(0,140);log("error",{error:state.error})}
 finally{state.running=false}
}
module.exports={tick,run,stats:()=>({...state}),HEADERS,extractPeople,lastContact,mergePeople,isContractor,region};
