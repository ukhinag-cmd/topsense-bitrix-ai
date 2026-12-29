const test=require('node:test'),assert=require('node:assert/strict');
const x=require('./full-deal-export');
test('batch accepts only read methods and encodes nested filters',()=>{
 assert.throws(()=>x.encode('crm.deal.update',{id:1}),/read_method_not_allowed/);
 const q=x.encode('crm.activity.list',{filter:{BINDINGS:[{OWNER_TYPE_ID:2,OWNER_ID:7}]},select:['ID']});
 assert.match(decodeURIComponent(q),/filter\[BINDINGS\]\[0\]\[OWNER_ID\]=7/);
});
test('original headers do not hide the body, while quoted mail is excluded',()=>{
 const text=x.original('From: sender@example.ru\nTo: client@example.ru\n\nНаше письмо\nС уважением,\nИванов Иван\nFrom: old@example.ru\nСтарая подпись');
 assert.match(text,/Иванов Иван/);assert.doesNotMatch(text,/Старая подпись/);
});
test('aggregation reads all mail without retaining an unbounded body history',()=>{
 let old;for(let i=1;i<=2000;i++)old=x.fold(old,{id:String(i),at:'2026-01-01',tail:'Подпись',head:'Текст',subject:'Запрос',senders:['sender@example.ru'],legal:[],inns:[],sites:[],activityLines:[],people:[],firstParty:[],communications:[]});
 assert.equal(old.count,2000);assert.equal(old.first.id,'1');assert.equal(old.last.id,'2000');assert.ok(JSON.stringify(old).length<1000);
});
test('ID cursor batches keep prior-result references and skip repeated totals',()=>{
 const cmd=x.cursorCommands('crm.activity.list',{filter:{'<=ID':'1000',TYPE_ID:4},select:['ID']},'50',3);
 assert.match(decodeURIComponent(cmd.c0),/filter\[>ID\]=50/);
 assert.match(cmd.c1,/\$result\[c0\]\[49\]\[ID\]/);
 assert.match(cmd.c2,/\$result\[c1\]\[49\]\[ID\]/);
 assert.match(cmd.c0,/start=-1/);assert.equal(Object.keys(cmd).length,3);
});
test('dense checkpoint text preserves arbitrary bytes through Unicode NFC',()=>{
 const input=Buffer.from(Array.from({length:200001},(_,i)=>(i*31+17)&255));
 const packed=x.denseEncode(input);assert.ok(packed.length<input.length);
 assert.deepEqual(x.denseDecode(packed.normalize('NFC'),input.length),input);
 assert.throws(()=>x.denseDecode('bad',100),/invalid_dense_text/);
});
test('read-only mode is mandatory',async()=>{
 const prev=process.env.TOPSENSE_ANALYTICS_READONLY;delete process.env.TOPSENSE_ANALYTICS_READONLY;
 try{await assert.rejects(x.run('test'),/readonly_required/)}finally{if(prev!==undefined)process.env.TOPSENSE_ANALYTICS_READONLY=prev}
});
