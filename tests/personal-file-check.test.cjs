'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs');
const scope = {};
vm.runInNewContext(fs.readFileSync('xpi/personal-file-check.js', 'utf8'), scope);
const check = scope.PersonalFileCheck;
const file = (patch = {}) => ({id:'A', kind:'file', inline:false, name:'Отчёт.txt', size:0, type:'text/plain', ...patch});
const snap = (attachments = [file()]) => ({personal:true, mailboxKey:'box', itemId:'event', changeKey:'ck', complete:true, attachments});

function deny(s) {
  assert.equal(check(s, snap(), 'A'), false);
  assert.equal(check(snap(), s, 'A'), false);
}

test('Точный ID, не позиция или имя; входы не меняются', () => {
  const a = snap([file({id:'B'}), file()]), b = snap([file(), file({id:'B'})]);
  const before = structuredClone([a,b]);
  assert.equal(check(a,b,'A'), true);
  assert.deepEqual([a,b], before);
  for (const id of ['a',' A','A ','',null,undefined,{name:'Отчёт.txt',size:0}]) assert.equal(check(a,b,id), false);
});

test('Оба полных снимка одного личного события и одной версии обязательны', () => {
  for (const key of Object.keys(snap())) {
    const s = snap(); delete s[key]; deny(s);
  }
  for (const key of ['mailboxKey','itemId','changeKey']) {
    deny({...snap(),[key]:'other'});
    for (const value of [' ',42,'x'.repeat(4097)]) assert.equal(check({...snap(),[key]:value},{...snap(),[key]:value},'A'), false);
  }
  const opened = snap();
  assert.equal(check(opened,opened,'A'), false);
  deny(null); deny({...snap(),personal:false}); deny({...snap(),complete:1});
  deny({...snap(),complete:false}); deny({...snap(),partial:true});
  deny(snap([Object.defineProperty(file(),'inline',{get:() => false})]));
  const files = [{name:'Отчёт.txt',size:0}];
  deny({attachmentInfo:{partial:false,files}}); deny(snap(files));
});

test('Нет подмены, дублей или непроверенных строк', () => {
  for (const rows of [[],null,[file({id:'B'})],[file(),file()],[file(),file({kind:'item'})],
    [file(),file({id:'B'}),file({id:'B'})],[file(),null],[file(),,file({id:'B'})]]) deny(snap(rows));
  for (const patch of [{name:'Иное.txt'},{size:1},{type:'text/html'}]) deny(snap([file(patch)]));
  for (const key of Object.keys(file())) {
    const row = file(); delete row[key]; deny(snap([row]));
  }
});

test('Даже одинаковые неверные метаданные не подходят', () => {
  for (const patch of [{kind:'item'},{kind:'reference'},{inline:true},{inline:0},{name:' '},{name:'a\u202eb'},
    {name:'a'.repeat(256)},{type:'bad'},{type:'x/'+ 'a'.repeat(254)},{size:-1},{size:0.5},{size:'0'},
    {size:52428801},{id:' '},{id:'x'.repeat(4097)}]) {
    const row = file(patch);
    assert.equal(check(snap([row]),snap([{...row}]),row.id), false);
  }
});

test('Включительные пределы MeetingWire', () => {
  const id = 'x'.repeat(4096);
  const rows = () => [file({id,name:'я'.repeat(255),type:'x/'+ 'a'.repeat(253),size:52428800}),
    ...Array.from({length:19},(_,i) => file({id:String(i)}))];
  assert.equal(check(snap(rows()),snap(rows()),id), true);
  assert.equal(check(snap(rows()),snap([...rows(),file()]),id), false);
});
