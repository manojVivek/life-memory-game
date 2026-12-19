import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,createPublicKey,verify} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {encrypt,createVapidKeys,vapidHeader,checkSubscription,sendPush} from '../lib/push.js';
import {createReminders,TEST_EVERY,TEST_FOR} from '../lib/reminders.js';
const ecdh=createECDH('prime256v1');ecdh.generateKeys();
const device=(id='a')=>({endpoint:`https://web.push.apple.com/${id}`,keys:{p256dh:ecdh.getPublicKey('base64url'),auth:Buffer.alloc(16,1).toString('base64url')}});
test('encryption matches the RFC 8291 example',()=>{
  const out=encrypt('When I grow up, I want to be a watermelon',{p256dh:'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',auth:'BTBZMqHH6r4Tts7J_aSIgg'},
    {salt:Buffer.from('DGv6ra1nlYgDCS1FRnbzlw','base64url'),privateKey:Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw','base64url')});
  assert.equal(out.toString('base64url'),'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});
test('requests are signed, and only real push services are contacted',async()=>{
  const keys=createVapidKeys(),header=vapidHeader('https://web.push.apple.com/x',keys);
  const [,head,claims,signature]=/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=/.exec(header);
  assert.ok(verify('sha256',Buffer.from(`${head}.${claims}`),{key:createPublicKey({key:keys.jwk,format:'jwk'}),dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url')));
  assert.equal(JSON.parse(Buffer.from(claims,'base64url')).aud,'https://web.push.apple.com');
  const good=checkSubscription(device());
  for (const endpoint of ['http://web.push.apple.com/x','https://127.0.0.1/x','https://evilpush.apple.com.evil.test/x','https://web.push.apple.com:8443/x','nope']) assert.throws(()=>checkSubscription({...device(),endpoint}));
  assert.throws(()=>checkSubscription({...device(),keys:{}}));
  assert.equal((await sendPush(good,{},keys,{fetch:async()=>({ok:false,status:410,text:async()=>'Unregistered'})})).gone,true);
  assert.equal((await sendPush(good,{},keys,{fetch:async()=>{throw new Error('offline');}})).ok,false);
});
function setup(start) {
  const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE photos (buffered INTEGER)');db.exec('INSERT INTO photos VALUES (1),(1),(0)');
  const meta=new Map(),sent=[];const clock={t:start.getTime(),result:{ok:true}};
  const r=createReminders({db,getMeta:k=>meta.get(k)??null,setMeta:(k,v)=>meta.set(k,String(v)),now:()=>clock.t,send:async(d,m)=>{sent.push(m);return clock.result;}});
  return {r,sent,clock,db};
}
test('the first device gets five-minute tests, which end as a daily reminder',async()=>{
  const {r,sent,clock}=setup(new Date(2026,11,15,20,30));
  await r.tick();assert.equal(sent.length,0);
  assert.equal(r.subscribe(device()).mode,'test');
  await r.tick();assert.equal(sent.length,0);
  clock.t+=TEST_EVERY;await r.tick();await r.tick();assert.equal(sent.length,1);assert.match(sent[0].body,/2 new memories are waiting/);
  clock.t+=TEST_EVERY;await r.tick();assert.equal(sent.length,2);assert.notEqual(sent[0].tag,sent[1].tag);
  clock.t+=TEST_FOR;await r.tick();assert.equal(r.status().mode,'daily');await r.tick();assert.equal(sent.length,2);
  assert.equal(r.status().next,new Date(2026,11,16,20,0).getTime());
});
test('daily reminders are sent once, retry when offline, and stop for removed devices',async()=>{
  const {r,sent,clock}=setup(new Date(2026,11,15,19,0));
  r.subscribe(device());r.configure({mode:'daily',time:'20:00'});
  await r.tick();assert.equal(sent.length,0);
  clock.t=new Date(2026,11,15,20,1).getTime();clock.result={ok:false,error:'offline'};await r.tick();assert.equal(r.status().error,'offline');
  clock.result={ok:true};await r.tick();await r.tick();assert.equal(sent.length,2);assert.equal(r.status().error,'');
  clock.t=new Date(2026,11,16,23,30).getTime();await r.tick();assert.equal(sent.length,2); // too late for that day
  clock.t=new Date(2026,11,17,20,0).getTime();clock.result={ok:false,gone:true,error:'gone'};await r.tick();assert.equal(r.status().devices,0);
  assert.throws(()=>r.configure({mode:'hourly'}));assert.throws(()=>r.configure({time:'25:00'}));
  await assert.rejects(r.sendTest('https://web.push.apple.com/a'),/Turn on notifications/);
});

test('reminders count only the next five queued memories and offer practice when empty', async () => {
  const {r, sent, db} = setup(new Date(2026,11,19,19,0));
  const phone = device();
  r.subscribe(phone);
  db.exec('INSERT INTO photos VALUES (1),(1),(1),(1),(1),(1),(1),(1)');
  await r.sendTest(phone.endpoint);
  assert.match(sent[0].body, /5 new memories/);
  db.exec('UPDATE photos SET buffered=0');
  await r.sendTest(phone.endpoint);
  assert.match(sent[1].body, /saved memories/);
  db.close();
});
