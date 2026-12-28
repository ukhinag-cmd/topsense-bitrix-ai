"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const exp=require("./contractor-export");
test("keeps exactly the requested 12 columns",()=>{
 assert.equal(exp.HEADERS.length,12);assert.equal(exp.HEADERS[8],"Общий телефон компании");
});
test("extracts signature and ignores forwarded people",()=>{
 const p=exp.extractPeople("С уважением,\nИванов Иван Иванович\nИнженер\n+7 (999) 123-45-67\nivan@example.ru\nFrom: old@example.ru\nС уважением,\nПетров Петр Петрович\nДиректор\npetrov@example.ru");
 assert.equal(p.length,1);assert.equal(p[0].name,"Иванов Иван Иванович");
 assert.deepEqual(p[0].emails,["ivan@example.ru"]);assert.equal(p[0].phones.length,1);
});
test("separates shared phones and generic inboxes from personal contacts",()=>{
 const p=exp.mergePeople([{name:"Иванов Иван",priority:2,phones:["8 495 1234567","+7 999 1234567"],emails:["info@example.ru","ivan@example.ru"],source:"CRM"}], ["+7 (495) 123-45-67"],["info@example.ru"]);
 assert.deepEqual(p[0].phones,["+7 999 1234567"]);assert.deepEqual(p[0].emails,["ivan@example.ru"]);
});
test("does not merge separate contact cards just because names match",()=>{
 assert.equal(exp.mergePeople([{contactId:"1",name:"Иванов Иван",emails:[]},{contactId:"2",name:"Иванов Иван",emails:[]}]).length,2);
});
test("last contact ignores modifications, tasks and future activities",()=>{
 const a=exp.lastContact([{ID:1,TYPE_ID:4,COMPLETED:"Y",START_TIME:"2026-12-01T10:00:00Z"},
 {ID:2,TYPE_ID:3,COMPLETED:"Y",START_TIME:"2026-12-15T10:00:00Z"},
 {ID:3,TYPE_ID:2,COMPLETED:"N",START_TIME:"2026-12-20T10:00:00Z"},
 {ID:4,TYPE_ID:4,COMPLETED:"Y",START_TIME:"2027-01-01T10:00:00Z"},
 {ID:5,TYPE_ID:4,COMPLETED:"Y",DATE_MODIFY:"2026-12-28T10:00:00Z"}],Date.parse("2026-12-28T12:00:00Z"));
 assert.equal(a.id,"1");
});
test("includes deal-only contractors and contractor-direction integrators",()=>{
 assert.equal(exp.isContractor({companyCardMissing:true,category:"Подрядчики"},[]),true);
 assert.equal(exp.isContractor({organizationType:"Интеграция"},[{name:"Интеграция",family:"Интеграторы",directions:"Проектные продажи; Подрядчики"}]),true);
 assert.equal(exp.isContractor({organizationType:"Завод"},[{name:"Завод",family:"Производства",directions:"Эксплуатация"}]),false);
});
test("region uses explicit source and does not infer a region from ordinary city",()=>{
 assert.equal(exp.region({ADDRESS_CITY:"Тула"}),"");assert.equal(exp.region({ADDRESS_REGION:"Тульская область"}),"Тульская область");
});
test("export refuses a non-read-only environment before any network call",async()=>{
 const old=process.env.TOPSENSE_ANALYTICS_READONLY;delete process.env.TOPSENSE_ANALYTICS_READONLY;
 try{await assert.rejects(exp.run("test",{companies:[]}),/readonly_required/)}finally{if(old!==undefined)process.env.TOPSENSE_ANALYTICS_READONLY=old}
});
