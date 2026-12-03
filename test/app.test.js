import {test} from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createApp} from '../server.js';
import {questions,nextReview} from '../lib/questions.js';
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
test('browser-driven request, import, recall, persistence and authorization',async t=>{
  const directory=mkdtempSync(path.join(tmpdir(),'memory-test-'));
  // Stands in for lib/browser.js: the next capture result (or error) is set by the test.
  const photo={source:'https://photos.google.com/u/0/photo/test-id',image:png,metadata:{date:'Nov 1, 2020',location:'Chennai',people:'',rawDetails:'Info\nNov 1, 2020'}};
  let next=photo,running=false,release,lastOptions;
  const browser={
    async status(){return {running,signedIn:running?true:null,url:null,error:null};},
    async start(){running=true;return this.status();},async stop(){running=false;return this.status();},async restart(){running=true;return this.status();},async show(){running=true;return this.status();},async hide(){running=true;return this.status();},
    async capture(kind,options){lastOptions=options;await new Promise(r=>release=r);if(next instanceof Error)throw next;return next;},
  };
  const {server,db}=createApp({dataDir:directory,publicUrl:'https://memory.example.ts.net:3210',owner:'owner@example.test',browser});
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
  assert.equal(quiz.questions[0].answer,'Nov 1, 2020');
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
  assert.equal(nextReview('again',10,0).due,600000);
  assert.equal(nextReview('hard',10,0).interval,1);
  assert.equal(nextReview('easy',10,0).interval,20);
});
