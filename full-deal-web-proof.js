"use strict";
const str=v=>String(v??'').trim(),uniq=a=>[...new Set(a.filter(Boolean).map(str))];
const publicMail=new Set(['mail.ru','bk.ru','list.ru','inbox.ru','yandex.ru','yandex.com','ya.ru','gmail.com','googlemail.com','rambler.ru','outlook.com','hotmail.com','live.com','yahoo.com','yahoo.ru','icloud.com','me.com','proton.me','protonmail.com','qip.ru','pochta.ru','internet.ru','lenta.ru','e1.ru','ro.ru','ukr.net']);
const blocked=new Set(['topsense.su','top-sense.ru','detector-gaza.ru','ekomonitor.ru','rutector.email','bitrix24.ru','google.com','youtube.com','vk.com','t.me','facebook.com','instagram.com','telegram.org','wa.me','unipage.net']);
const host=raw=>{try{const u=new URL(/^https?:\/\//i.test(raw)?raw:'https://'+raw);const h=u.hostname.toLowerCase().replace(/^www\./,'');return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)&&!publicMail.has(h)&&!blocked.has(h)&&!h.endsWith('.bitrix24.ru')?h:''}catch{return ''}};
const mailHost=e=>host(str(e).split('@')[1]||'');
function log(event,x){console.log(JSON.stringify({component:'topsense-full-deal-web-proof',event,...x,at:new Date().toISOString()}))}
function targetsFor(data){
 const contacts=new Map(data.contacts.map(c=>[str(c.ID),c])),companies=new Map(data.companies.map(c=>[str(c.ID),c]));
 const targets=new Map();
 function add(raw,emails,dealId,reason){const h=host(raw);if(!h)return;if(!targets.has(h))targets.set(h,{host:h,emails:[],dealIds:[],reasons:[]});const t=targets.get(h);t.emails=uniq([...t.emails,...emails.map(e=>e.toLowerCase())]).slice(0,200);t.dealIds=uniq([...t.dealIds,dealId]);t.reasons=uniq([...t.reasons,reason]);}
 const byEmail=new Map();for(const c of data.companies)for(const e of c.EMAIL||[]){const v=str(e.VALUE).toLowerCase();if(!v)continue;if(!byEmail.has(v))byEmail.set(v,[]);byEmail.get(v).push(c)}
 for(const d of data.deals){
  if(companies.has(str(d.COMPANY_ID)))continue;
  const f=data.mailFactsByDeal[d.ID],cs=uniq([d.CONTACT_ID,...(d.CONTACT_IDS||[]),...(f?.contactIds||[])]).map(id=>contacts.get(id)).filter(Boolean);
  const emails=uniq([...(f?.senders||[]),...cs.flatMap(c=>(c.EMAIL||[]).map(e=>str(e.VALUE)))]).filter(e=>/@/.test(e));
  for(const e of emails){const h=mailHost(e);if(h)add(h,emails,d.ID,'Домен почты из сделки');
   else for(const company of byEmail.get(e.toLowerCase())||[])for(const w of company.WEB||[])add(w.VALUE,[e],d.ID,'Точное совпадение почты в CRM; требуется сверка на сайте');
  }
  for(const site of f?.sites||[])add(site,emails,d.ID,'Сайт из входящей переписки');
 }
 return [...targets.values()];
}
async function run(runId,data){
 const targets=targetsFor(data),output=[];let cursor=0,done=0;
 log('started',{sites:targets.length});
 const profiler=require('./website-profiler'),infer=require('./client-type-inference').inferWebsiteActivity;
 await Promise.all(Array.from({length:8},async()=>{while(cursor<targets.length){const target=targets[cursor++];
  const result={...target,status:'unavailable',pages:[],emails:[],matchedEmails:[],legalNames:[],inns:[],siteType:'',activityReason:'',region:'',checkedAt:new Date().toISOString()};
  try{
   let first;try{first=await profiler.fetchPage('https://'+target.host+'/')}catch{first=await profiler.fetchPage('http://'+target.host+'/');}
   const actual=host(first.url);result.actualHost=actual;result.url=first.url;result.redirected=actual!==target.host;
   const pages=[first],links=first.links.slice(0,3);
   function sufficient(){
    const text=pages.map(p=>[p.meta.title,p.meta.description,...p.meta.headings,p.meta.body,p.meta.identityText].join('\n')).join('\n');
    const published=new Set((text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)||[]).map(e=>e.toLowerCase()));
    const exact=target.emails.some(e=>published.has(e.toLowerCase()));
    const publicTargets=target.emails.filter(e=>publicMail.has(str(e).split('@')[1]?.toLowerCase()));
    const publicConfirmed=publicTargets.every(e=>published.has(e.toLowerCase()));
    const corporate=target.emails.some(e=>mailHost(e)===target.host)&&actual===target.host;
    return (exact||corporate)&&publicConfirmed&&Boolean(infer(pages,result.title||first.meta.title)?.type);
   }
   // Read further pages only while ownership or activity evidence is missing.
   for(const link of links){if(sufficient())break;try{const p=await profiler.fetchPage(link);if(host(p.url)===actual)pages.push(p)}catch{}}
   const all=pages.map(p=>[p.meta.title,p.meta.description,...p.meta.headings,p.meta.body,p.meta.identityText].join('\n')).join('\n');
   result.pages=pages.map(p=>p.pageUrl);result.title=first.meta.title;result.description=first.meta.description;
   result.emails=uniq(all.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)||[]).map(e=>e.toLowerCase()).slice(0,40);
   result.matchedEmails=target.emails.filter(e=>result.emails.includes(e.toLowerCase()));
   result.legalNames=uniq([...all.matchAll(/(?:ООО|ПАО|ОАО|ЗАО|АО|ИП|ТОО)\s*[«“"']([^»”"'\n]{2,100})[»”"']/giu)].map(m=>m[0])).slice(0,10);
   result.inns=uniq([...all.matchAll(/(?:ИНН|INN)\s*[:№#-]?\s*(\d{10}|\d{12})(?!\d)/gi)].map(m=>m[1])).slice(0,6);
   const activity=infer(pages,result.legalNames[0]||result.title);result.siteType=activity?.type||'';result.activityReason=str(activity?.reason).slice(0,600);
   result.ownerText=pages.filter(p=>/контакт|contact|requisite|реквизит|rekvizit/i.test(p.pageUrl)).map(p=>p.meta.identityText).join('\n').slice(0,1500)||first.meta.identityText.slice(-1200);
   result.status=result.redirected&&!result.matchedEmails.length?'redirect_requires_review':result.matchedEmails.length?'exact_email_on_site':'domain_site_read';
  }catch{result.error='Сайт не открылся или не прошёл проверку публичного адреса'}
  output.push(result);done++;if(done%25===0||done===targets.length)log('progress',{done,total:targets.length,matched:output.filter(x=>x.matchedEmails.length).length,opened:output.filter(x=>x.pages.length).length});
 }}));
 const manifest={sites:targets.length,opened:output.filter(x=>x.pages.length).length,exactEmailMatches:output.filter(x=>x.matchedEmails.length).length,withActivity:output.filter(x=>x.siteType).length};
 await require('./full-deal-export').checkpoint(runId+'_sites',{websites:output},manifest);log('complete',manifest);return manifest;
}
module.exports={run,targetsFor,host,mailHost};
