import {test} from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createApp} from '../server.js';
import {questions,nextReview} from '../lib/questions.js';
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
test('relay pairing, request, import, recall, persistence and authorization',async t=>{
  const directory=mkdtempSync(path.join(tmpdir(),'memory-test-'));
  const {server,db}=createApp({dataDir:directory,publicUrl:'https://memory.example.ts.net:3210',owner:'owner@example.test'});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();db.close();rmSync(directory,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${server.address().port}`;
  async function raw(url,options={}) {
    return new Promise((resolve,reject)=>{
      const request=http.request(base+url,options,response=>{const chunks=[];response.on('data',x=>chunks.push(x));response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,buffer:Buffer.concat(chunks)}));});
      request.on('error',reject);request.end(options.payload);
    });
  }
  async function req(url,{method='GET',body,token,headers={}}={}){
    const response=await raw(url,{method,headers:{Host:'127.0.0.1:3210','Content-Type':'application/json','X-Memory-Client':'1',...(token?{Authorization:`Bearer ${token}`} : {}),...headers},payload:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,data:JSON.parse(response.buffer)};
  }
  assert.equal((await req('/api/state',{headers:{Host:'evil.test'}})).status,403);
  assert.equal((await req('/api/state',{headers:{Host:'memory.example.ts.net:3210'}})).status,403);
  assert.equal((await req('/api/state',{headers:{Host:'memory.example.ts.net:3210','Tailscale-User-Login':'owner@example.test'}})).status,200);
  assert.equal((await req('/api/pairing',{method:'POST',body:{},headers:{Origin:'https://evil.test'}})).status,403);
  assert.equal((await req('/api/pairing',{method:'POST',body:{},headers:{'X-Memory-Client':''}})).status,403);
  assert.equal((await req('/api/relay/import',{method:'POST',body:{}})).status,401);
  const pair=(await req('/api/pairing',{method:'POST',body:{}})).data;
  assert.equal((await req('/api/relay/pair',{method:'POST',body:{code:'wrong'}})).status,401);
  const device=(await req('/api/relay/pair',{method:'POST',body:{code:pair.code,name:'Test browser'}})).data;
  assert.ok(device.token);
  assert.equal((await req('/api/relay/pair',{method:'POST',body:{code:pair.code}})).status,401);
  const job=(await req('/api/jobs',{method:'POST',body:{kind:'random'}})).data;
  assert.equal((await req('/api/jobs',{method:'POST',body:{kind:'random'}})).status,409);
  const polled=await req('/api/relay/poll',{method:'POST',body:{},token:device.token,headers:{Origin:'chrome-extension://'+'a'.repeat(32)}});
  assert.equal(polled.data.job.id,job.id);
  assert.equal((await req('/api/relay/poll',{method:'POST',body:{},token:device.token})).data.job,null);
  const photo={source:'https://photos.google.com/u/0/photo/test-id',image:png,metadata:{date:'Nov 1, 2020',location:'Chennai',people:'',rawDetails:'Info\nNov 1, 2020'}};
  const imported=await req(`/api/relay/jobs/${job.id}`,{method:'POST',body:photo,token:device.token});
  assert.equal(imported.status,200);
  const id=imported.data.id;
  assert.equal((await req('/api/relay/import',{method:'POST',body:{...photo,image:'data:image/png;base64,aGVsbG8='},token:device.token})).status,400);
  assert.equal((await req('/api/relay/import',{method:'POST',body:{...photo,source:'http://127.0.0.1/private'},token:device.token})).status,400);
  assert.equal((await req('/api/relay/import',{method:'POST',body:photo,token:device.token})).data.duplicate,true);
  assert.equal((await req('/api/state')).data.photos.length,1);
  assert.equal((await req('/api/state')).data.jobs[0].state,'done');
  const quiz=(await req(`/api/photos/${id}`)).data;
  assert.equal(quiz.questions[0].answer,'Nov 1, 2020');
  assert.equal(quiz.questions.find(q=>q.key==='people').answer,'');
  assert.equal((await req(`/api/photos/${id}/notes`,{method:'POST',body:{people:'Family',dish:'Dosa'}})).status,200);
  // Reimport must preserve personal corrections and history.
  await req('/api/relay/import',{method:'POST',body:photo,token:device.token});
  assert.equal((await req(`/api/photos/${id}`)).data.questions.find(q=>q.key==='people').answer,'Family');
  const review=await req(`/api/photos/${id}/review`,{method:'POST',body:{rating:'easy'}});
  assert.equal(review.data.interval,3);
  assert.equal((await req('/api/state')).data.reviews,1);
  assert.equal((await req(`/api/photos/${id}/review`,{method:'POST',body:{rating:'invalid'}})).status,400);
  const image=await raw(`/api/photos/${id}/image`,{headers:{Host:'127.0.0.1:3210'}});
  assert.equal(image.headers['content-type'],'image/png');
  assert.ok(image.buffer.byteLength>20);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM photos').get().n,1);
  await req(`/api/devices/${device.id}`,{method:'DELETE'});
  assert.equal((await req('/api/relay/poll',{method:'POST',body:{},token:device.token})).status,401);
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
