'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),Module=require('node:module');
test('website scan stops after sufficient corporate evidence but verifies public mail on contact pages',async()=>{
 const calls=[];let saved;
 const page=(url,body,links=[])=>({url,pageUrl:url,links,meta:{title:'ООО «МонтажТест»',description:'Монтаж оборудования',headings:[],body,identityText:body}});
 const original=Module._load;
 Module._load=function(name,parent,...args){
  if(parent?.filename.endsWith('/full-deal-web-proof.js')){
   if(name==='./website-profiler')return {fetchPage:async url=>{calls.push(url);return url.includes('/contacts')?page(url,'office-test@yandex.ru'):page(url,'Монтаж оборудования',['https://'+new URL(url).hostname+'/contacts']);}};
   if(name==='./client-type-inference')return {inferWebsiteActivity:()=>({type:'Монтаж оборудования'})};
   if(name==='./full-deal-export')return {checkpoint:async(run,payload)=>{saved=payload;return {run}}};
  }
  return original.call(this,name,parent,...args);
 };
 try{
  const proof=require('./full-deal-web-proof');
  await proof.run('test',{companies:[],contacts:[{ID:'1',EMAIL:[{VALUE:'person@corporate-test.ru'}]},{ID:'2',EMAIL:[{VALUE:'office-test@yandex.ru'}]}],deals:[{ID:'1',CONTACT_ID:'1'},{ID:'2',CONTACT_ID:'2'}],mailFactsByDeal:{'2':{sites:['https://public-test.ru']}}});
  assert.equal(calls.filter(x=>x.includes('corporate-test.ru')).length,1);
  assert.equal(calls.filter(x=>x.includes('public-test.ru')).length,2);
  assert.deepEqual(saved.websites.find(p=>p.host==='public-test.ru').matchedEmails,['office-test@yandex.ru']);
 }finally{Module._load=original}
});
