import {test} from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createApp} from '../server.js';
import {questions,nextReview,buildRound,facts} from '../lib/questions.js';
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
test('browser-driven request, import, recall, persistence and authorization',async t=>{
  const directory=mkdtempSync(path.join(tmpdir(),'memory-test-'));
  // Stands in for lib/browser.js: the next capture result (or error) is set by the test.
  const photo={source:'https://photos.google.com/u/0/photo/test-id',image:png,metadata:{date:'Nov 1, 2020',location:'Chennai',coordinates:'13.0827,80.2707',people:'',rawDetails:'Info\nNov 1, 2020'}};
  let next=photo,running=false,release,lastOptions;
  const browser={
    async status(){return {running,signedIn:running?true:null,url:null,error:null};},
    async start(){running=true;return this.status();},async stop(){running=false;return this.status();},async restart(){running=true;return this.status();},async show(){running=true;return this.status();},async hide(){running=true;return this.status();},
    async capture(kind,options){lastOptions=options;await new Promise(r=>release=r);if(next instanceof Error)throw next;return next;},
  };
  const looked=[];const landmarks=async c=>{looked.push(c);return {landmark:'Marina Beach',landmarkAbout:'A beach in Chennai.',landmarkUrl:'https://en.wikipedia.org/wiki/Marina_Beach'};};
  const {server,db}=createApp({dataDir:directory,publicUrl:'https://memory.example.ts.net:3210',owner:'owner@example.test',browser,landmarks});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();db.close();rmSync(directory,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${server.address().port}`;
  async function raw(url,options={}) {
    return new Promise((resolve,reject)=>{
      const request=http.request(base+url,options,response=>{const chunks=[];response.on('data',x=>chunks.push(x));response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,buffer:Buffer.concat(chunks)}));});
      request.on('error',reject);request.end(options.payload);
    });
  }
  async function req(url,{method='GET',body,headers={}}={}){
    const response=await raw(url,{method,headers:{Host:'127.0.0.1:3210','Content-Type':'application/json','X-Memory-Client':'1',...headers},payload:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,data:JSON.parse(response.buffer)};
  }
  const settle=async id=>{release();for(let n=0;n<50;n++){const job=(await req('/api/state')).data.jobs.find(j=>j.id===id);if(job.state!=='running'&&job.state!=='pending')return job;await new Promise(r=>setTimeout(r,10));}throw new Error('job did not finish');};
  assert.equal((await req('/api/state',{headers:{Host:'evil.test'}})).status,403);
  assert.equal((await req('/api/state',{headers:{Host:'memory.example.ts.net:3210'}})).status,403);
  assert.equal((await req('/api/state',{headers:{Host:'memory.example.ts.net:3210','Tailscale-User-Login':'owner@example.test'}})).status,200);
  assert.equal((await req('/api/jobs',{method:'POST',body:{kind:'random'},headers:{Origin:'https://evil.test'}})).status,403);
  assert.equal((await req('/api/jobs',{method:'POST',body:{kind:'random'},headers:{'X-Memory-Client':''}})).status,403);
  assert.equal((await req('/api/browser/start',{method:'POST',body:{},headers:{Host:'memory.example.ts.net:3210'}})).status,403);
  assert.equal((await req('/api/pairing',{method:'POST',body:{}})).status,404);
  assert.equal((await req('/extension.zip')).status,404);
  // Browser controls.
  assert.equal((await req('/api/state')).data.browser.running,false);
  assert.equal((await req('/api/browser/start',{method:'POST',body:{}})).data.running,true);
  assert.equal((await req('/api/browser')).data.signedIn,true);
  assert.equal((await req('/api/browser/stop',{method:'POST',body:{}})).data.running,false);
  assert.equal((await req('/api/browser/show',{method:'POST',body:{}})).data.running,true);
  assert.equal((await req('/api/browser/reboot',{method:'POST',body:{}})).status,404);
  assert.equal((await req('/api/jobs',{method:'POST',body:{kind:'everything'}})).status,400);
  // A request is captured by the server itself.
  const job=(await req('/api/jobs',{method:'POST',body:{kind:'random'}})).data;
  assert.equal((await req('/api/jobs',{method:'POST',body:{kind:'random'}})).status,409);
  assert.equal((await settle(job.id)).state,'done');
  const state=(await req('/api/state')).data;
  assert.equal(state.photos.length,1);assert.equal(state.devices,undefined);
  const id=state.photos[0].id;
  // Bad captures fail the request with the reason and store nothing.
  next={...photo,image:'data:image/png;base64,aGVsbG8='};
  let failed=await settle((await req('/api/jobs',{method:'POST',body:{kind:'random'}})).data.id);
  assert.equal(failed.state,'failed');assert.match(failed.error,/does not match/);
  assert.deepEqual(lastOptions.exclude,['test-id']); // already-imported photos are skipped
  next={...photo,source:'http://127.0.0.1/private'};
  failed=await settle((await req('/api/jobs',{method:'POST',body:{kind:'current'}})).data.id);
  assert.match(failed.error,/Google Photos photo/);
  next=Object.assign(new Error('Sign in to Google Photos in the Life Memory Chrome window'),{status:409});
  failed=await settle((await req('/api/jobs',{method:'POST',body:{kind:'random'}})).data.id);
  assert.match(failed.error,/Sign in/);
  assert.equal((await req('/api/state')).data.photos.length,1);
  const quiz=(await req(`/api/photos/${id}`)).data;
  assert.equal(quiz.questions[0].answer,'Nov 1, 2020');assert.equal(quiz.ask,'date');assert.deepEqual(quiz.round.options.length,4);assert.ok(quiz.facts.some(f=>f.label==='Where'&&f.value==='Chennai'));
  assert.equal(looked[0],'13.0827,80.2707');assert.deepEqual(quiz.facts.find(f=>f.label==='Landmark'),{label:'Landmark',value:'Marina Beach',detail:'A beach in Chennai.',link:'https://en.wikipedia.org/wiki/Marina_Beach'});
  assert.equal(quiz.questions.find(q=>q.key==='people').answer,'');
  assert.equal((await req(`/api/photos/${id}/notes`,{method:'POST',body:{people:'Family',dish:'Dosa'}})).status,200);
  // Reimport must preserve personal corrections and history.
  next=photo;
  assert.equal((await settle((await req('/api/jobs',{method:'POST',body:{kind:'current'}})).data.id)).state,'done');
  assert.equal((await req('/api/state')).data.photos.length,1);
  assert.equal((await req(`/api/photos/${id}`)).data.questions.find(q=>q.key==='people').answer,'Family');
  const review=await req(`/api/photos/${id}/review`,{method:'POST',body:{rating:'easy'}});
  assert.equal(review.data.interval,3);
  assert.equal((await req('/api/state')).data.reviews,1);
  assert.equal((await req(`/api/photos/${id}/review`,{method:'POST',body:{rating:'invalid'}})).status,400);
  const image=await raw(`/api/photos/${id}/image`,{headers:{Host:'127.0.0.1:3210'}});
  assert.equal(image.headers['content-type'],'image/png');
  assert.ok(image.buffer.byteLength>20);
  await req(`/api/photos/${id}`,{method:'DELETE'});
  assert.equal((await req('/api/state')).data.photos.length,0);
  assert.equal((await req('/api/state')).data.reviews,0);
});
test('unknown facts stay unverified; saved corrections take precedence',()=>{
  const quiz=questions({date:'2020',people:'',location:'Chennai'},{date:'2019',location:''});
  assert.equal(quiz[0].answer,'2019');assert.equal(quiz[0].source,'Your saved memory');
  assert.equal(quiz[1].answer,'');assert.equal(quiz[2].answer,'');
  // One multiple-choice question per round, most memorable known detail first, rotating; options are plausible.
  const rich=questions({date:'25 Dec 2017',location:'Kandy',event:'Srilanka trip',people:''});
  const pool={location:['Chennai','Madurai','Kandy'],event:['Wedding','Trek'],people:['Asha']};
  const opts={rand:()=>0.3,now:new Date('2026-12-03')};
  const r0=buildRound(rich,0,pool,opts);assert.equal(r0.key,'event');assert.equal(r0.options.length,3);assert.ok(r0.options.includes('Srilanka trip'));
  const r1=buildRound(rich,1,pool,opts);assert.equal(r1.key,'location');assert.ok(!r1.options.slice().sort().join().includes('Kandy,Kandy'));assert.equal(new Set(r1.options).size,r1.options.length);
  const r2=buildRound(rich,2,pool,opts);assert.equal(r2.key,'date');assert.equal(r2.correct,'2017');assert.equal(r2.options.length,4);assert.ok(r2.options.every(y=>Number(y)<=2026));
  assert.equal(buildRound(rich,3,pool,opts).key,'event');
  assert.equal(buildRound(questions({}),0,pool,opts).options,null); // nothing known: open recall
  const lanka=buildRound(questions({event:'Sri Lanka - Dec, 17'}),0,{event:['Srilanka - Others','Wedding','Trek','Wedding Photos']},opts);
  assert.ok(!lanka.options.includes('Srilanka - Others'));assert.ok(!(lanka.options.includes('Wedding')&&lanka.options.includes('Wedding Photos')));
  assert.equal(buildRound(questions({location:'Kandy'}),0,{location:['Kandy','Goa']},opts).key,'description'); // too few distinct options
  assert.deepEqual(facts({date:'25 Dec 2017',time:'Mon, 12:38',event:'Srilanka',camera:'OnePlus'},{people:'Family'}).map(f=>f.label+'='+f.value),['When=25 Dec 2017 · Mon, 12:38','Occasion=Srilanka','Who=Family','Camera=OnePlus']);
  assert.equal(nextReview('again',10,0).due,600000);
  assert.equal(nextReview('hard',10,0).interval,1);
  assert.equal(nextReview('easy',10,0).interval,20);
});
