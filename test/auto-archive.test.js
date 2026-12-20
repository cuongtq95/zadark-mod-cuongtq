'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createInbox} = require('../auto-archive');
const {inventoryFor,saveReview} = require('../ra-viec');

function setup(t) {
  const base = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'zdc-inbox-'));
  const root = path.join(base,'archive');
  const input = path.join(base,'in');
  fs.mkdirSync(root);
  fs.mkdirSync(input);
  t.after(()=>fs.rmSync(base,{force:true,recursive:true}));
  const event = {schema:'cuongtq.oa.v1',oaId:'oa1',groupId:'a',groupName:'Shop',messageId:'123',direction:'in',sender:'An',text:'Mẫu',timestamp:Date.now()};
  const write = (name,body) => fs.writeFileSync(path.join(input,name),body);
  return {base, root, input, event, write};
}
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');

test('folder only takes newly completed files and preserves data after deletion',t=>{
  const {root,input,write}=setup(t);
  write('prior.png',png);
  const scan=createInbox('media',input,root);
  write('new.png',png.subarray(0,5));
  assert.equal(scan().pending,1);
  assert.equal(scan().failed,1);
  write('new.png',png);
  assert.equal(scan().saved,0);
  assert.equal(scan().saved,1);
  assert.equal(scan().saved,0);
  fs.unlinkSync(path.join(input,'new.png'));
  const inventory=inventoryFor(root);
  assert.equal(inventory.sources[0].count,1);
  assert.equal(inventory.sources[0].undatedCount,1);
  const row=inventory.sources[0].messages[0].row;
  const file=path.join(root,fs.readdirSync(root)[0],'messages','media',row.mediaKey);
  assert.deepEqual(fs.readFileSync(file),png);
});

test('normalized OA messages survive replay, preserve direction and isolate tenants and groups',t=>{
  const {base,root,input,event,write}=setup(t);
  const events=[event,{...event,direction:'out',messageId:'456'}, {...event,groupId:'b'}, {...event,oaId:'oa2'}];
  events.forEach((row,i)=>write(i+'.zdc.json',JSON.stringify(row)));
  const scan=createInbox('oa',input,root);
  assert.equal(scan().saved,4);
  assert.equal(createInbox('oa',input,root)().saved,0);
  const out=path.join(base,'review.json');
  saveReview(inventoryFor(root),'*',7,'',out);
  const result=JSON.parse(fs.readFileSync(out));
  assert.equal(result.conversations.length,3);
  const rows=result.conversations.flatMap(c=>c.messages);
  assert.equal(rows.length,4);
  assert.equal(rows.filter(m=>m.fromMe).length,1);
  assert.ok(rows.every(m=>m.source==='oa'));
  write('conflict.zdc.json',JSON.stringify({...event,text:'Different'}));
  scan();
  assert.equal(scan().failed,1);
});

test('OA retries late local attachments, rejects traversal and leaves damaged history intact',t=>{
  const {root,input,event,write}=setup(t);
  write('bad.zdc.json',JSON.stringify({...event,attachment:'../bad.png'}));
  write('ok.zdc.json',JSON.stringify({...event,attachment:'late.png'}));
  const scan=createInbox('oa',input,root);
  assert.equal(scan().failed,2);
  write('late.png',png);
  assert.equal(scan().saved,1);
  const file=path.join(root,fs.readdirSync(root)[0],'messages','messages.json');
  fs.writeFileSync(file,'{');
  write('later.zdc.json',JSON.stringify({...event,messageId:'new'}));
  scan();
  assert.equal(scan().failed,2);
  assert.equal(fs.readFileSync(file,'utf8'),'{');
  assert.throws(()=>createInbox('media',root,root));
});

test('media watcher waits for complete files and stops on request', async t => {
  const {input,root,write}=setup(t);
  const {monitorMedia}=require('../auto-archive');
  const {promise,resolve,reject}=Promise.withResolvers();
  const timer=setTimeout(()=>reject(new Error('No archive after write')),6000);
  t.after(()=>clearTimeout(timer));
  write('old.png',png);
  const stop=monitorMedia(input,root,r=>{ if(r.saved) resolve(r); },reject,()=>{});
  try {
    write('sample.png',png.subarray(0,16));
    await new Promise(done=>setTimeout(done,80));
    assert.equal(fs.readdirSync(root).length,0);
    write('sample.png',png);
    assert.equal((await promise).saved,1);
  } finally { stop(); }
  write('after.png',png);
  await new Promise(done=>setTimeout(done,400));
  assert.equal(inventoryFor(root).sources[0].count,1);
});

test('polling recovers when native folder events are unavailable', async t => {
  const {root,input,write}=setup(t);
  const {monitorMedia}=require('../auto-archive');
  t.mock.method(fs,'watch',()=>{throw Error('unsupported')});
  const {promise,resolve,reject}=Promise.withResolvers();
  const timer=setTimeout(()=>reject(new Error('Missing fallback')),6500);
  let warned=false;
  const stop=monitorMedia(input,root,r=>{ if(r.saved) resolve(r); },reject,()=>{warned=true;});
  try {
    assert.ok(warned);
    write('new.png',png);
    assert.equal((await promise).saved,1);
  } finally { stop(); clearTimeout(timer); }
});
