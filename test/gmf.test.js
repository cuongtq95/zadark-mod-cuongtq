'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {connect} = require('../gmf-sync');
const {inventoryFor,saveReview} = require('../ra-viec');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
const oa = '1234567890123456789';
const event = {group_id:'g1',message_id:'m1',time:Date.now()-1000,src:1,from_id:'123',from_display_name:'An',type:'text',message:'Test'};
const photo = {...event,type:'photo',message_id:'m2',url:'https://images.zdn.vn/sample.png',description:'Ảnh thử'};
const ok = data => Response.json({error:0,data});
function setup(t,rows) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zdc-gmf-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const calls=[];
  const mock={root,rows,calls,photo:()=>new Response(png)};
  mock.start=()=>connect({root,token:'test-only',request:async (url,options)=>{
    calls.push({url,options});
    if (url.hostname==='images.zdn.vn') return mock.photo();
    assert.equal(url.origin,'https://openapi.zalo.me');
    assert.equal(options.headers.access_token,'test-only');
    assert.equal(options.redirect,'error');
    if (url.pathname==='/v2.0/oa/getoa') return ok({oaid:oa});
    assert.equal(url.pathname,'/v3.0/oa/group/conversation');
    const start=Number(url.searchParams.get('offset'));
    return ok(mock.rows.slice(start,start+Number(url.searchParams.get('count'))));
  }});
  return mock;
}

test('GMF: outgoing OA, incoming user and photo persist without Windows notifications', async t=>{
  const mock=setup(t,[event,photo,{...event,src:0,from_id:oa,message_id:'m3',message:'OA gửi'}]);
  const client=await mock.start();
  const stats=await client.sync('g1');
  assert.equal(stats.saved,3);
  assert.equal(stats.photos,1);
  const imageCalls=mock.calls.filter(c=>c.url.hostname==='images.zdn.vn');
  assert.equal(imageCalls.length,1);
  assert.deepEqual(imageCalls[0].options.headers,{});
  assert.equal(imageCalls[0].options.redirect,'error');
  assert.equal((await (await mock.start()).sync('g1')).saved,0);
  mock.rows=[];
  await client.sync('g1');
  const inventory=inventoryFor(mock.root);
  const dir=path.join(mock.root,fs.readdirSync(mock.root)[0],'messages');
  const image=inventory.sources[0].messages.find(m=>m.row.type==='image');
  assert.deepEqual(fs.readFileSync(path.join(dir,'media',image.row.mediaKey)),png);
  const json=fs.readFileSync(path.join(dir,'messages.json'),'utf8');
  assert.ok(!json.includes('test-only') && !json.includes('https://'));
  const dest=path.join(mock.root,'review.json');
  saveReview(inventory,'*',7,'',dest);
  const report=JSON.parse(fs.readFileSync(dest));
  assert.deepEqual(report.conversations[0].messages.filter(m=>m.fromMe).map(m=>m.text),['OA gửi']);
});

test('GMF: retries a failed download and skips unsupported video explicitly', async t=>{
  const mock=setup(t,[photo,{...event,type:'video'}]);
  mock.photo=()=>new Response('busy',{status:503});
  const client=await mock.start();
  const first=await client.sync('g1');
  assert.equal(first.failed,1);
  assert.equal(first.skipped,1);
  mock.photo=()=>new Response(png);
  assert.equal((await client.sync('g1')).photos,1);
});

test('GMF: ignores foreign groups, mismatched OA, unknown source and external URLs', async t=>{
  const mock=setup(t,[{...event,group_id:'g2'},{...event,src:0},{...event,src:3},
    {...photo,url:'https://images.zdn.vn.example.org/file.png'}]);
  const client=await mock.start();
  assert.equal((await client.sync('g1')).failed,4);
  assert.equal(mock.calls.length,2);
  assert.deepEqual(fs.readdirSync(mock.root),[]);
  await assert.rejects(client.sync('../g1'));
});

test('GMF: page offsets, overlap and archive corruption', async t=>{
  const rows=Array.from({length:12},(_,i)=>({...event,message_id:'n'+i}));
  rows.splice(10,0,rows[9]);
  const mock=setup(t,rows);
  const client=await mock.start();
  assert.equal((await client.sync('g1')).saved,12);
  assert.equal(mock.calls.at(-1).url.searchParams.get('offset'),'10');
  const file=path.join(mock.root,fs.readdirSync(mock.root)[0],'messages','messages.json');
  fs.writeFileSync(file,'{');
  await assert.rejects(client.sync('g1'));
  assert.equal(fs.readFileSync(file,'utf8'),'{');
});

test('GMF: refuse API error and imprecise numeric OA IDs',async t=>{
  const {root}=setup(t,[]);
  for (const body of [{error:-1},{error:0,data:{oaid:Number(oa)}}]) {
    await assert.rejects(connect({token:'fixture',root,request:async()=>Response.json(body)}));
  }
});

test('GMF: a known first page does not hide failed photos on later pages', async t=>{
  const mock=setup(t,[...Array.from({length:10},(_,i)=>({...event,message_id:'p'+i})),photo]);
  mock.photo=()=>new Response('busy',{status:503});
  const client=await mock.start();
  assert.equal((await client.sync('g1')).failed,1);
  mock.photo=()=>new Response(png);
  assert.equal((await client.sync('g1')).photos,1);
});
