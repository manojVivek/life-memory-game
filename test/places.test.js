import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {rankPlaces,geocode,shortPlace,distanceKm} from '../lib/places.js';
import {questions,buildRound} from '../lib/questions.js';
import {createApp} from '../server.js';
const atlas={Rome:[41.9,12.48],Florence:[43.77,11.25],Pisa:[43.72,10.4],Milan:[45.46,9.19],Paris:[48.86,2.35],Berlin:[52.52,13.4],'Vatican City':[41.9,12.45],Madurai:[9.92,78.12],Coimbatore:[11.0,76.96],Chennai:[13.08,80.27]};
const places=Object.entries(atlas).map(([name,[lat,lon]])=>({name,lat,lon}));
test('wrong places are the nearest of the user\'s own places, not the same city',()=>{
  assert.equal(shortPlace('Rome, Metropolitan City of Rome Capital, Italy'),'Rome');
  assert.ok(Math.abs(distanceKm({lat:41.9,lon:12.48},{lat:43.77,lon:11.25})-232)<5);
  const ranked=rankPlaces({name:'Rome, Metropolitan City of Rome Capital, Italy',lat:41.8992,lon:12.4768},[...places,{name:'Somewhere unmapped'}]);
  // Vatican City is too close, Rome itself is the answer, and India is far beyond the nearby ones.
  assert.deepEqual(ranked,['Florence','Pisa','Milan','Paris','Berlin']);
  // Too few mapped places nearby: keep the rest (unmapped last) so a question can still be asked.
  const few=rankPlaces({name:'Chennai',lat:13.08,lon:80.27},[...places.slice(7),{name:'Somewhere unmapped'}]);
  assert.deepEqual(few.slice(0,2).sort(),['Coimbatore','Madurai']);assert.equal(few[2],'Somewhere unmapped');
  // Without the answer's own position nothing can be ranked: every place is kept.
  assert.equal(rankPlaces({name:'Rome'},places).length,places.length-1);
});
test('a ranked place round offers short names drawn from the nearest places',()=>{
  const list=questions({location:'Rome, Metropolitan City of Rome Capital, Italy'});
  const pool={location:rankPlaces({name:'Rome',lat:41.9,lon:12.48},places)};
  for (let i=0;i<20;i++) {
    const r=buildRound(list,0,pool,{ranked:['location']});
    assert.equal(r.correct,'Rome');assert.equal(r.options.length,4);
    for (const o of r.options) assert.ok(['Rome','Florence','Pisa','Milan','Paris','Berlin'].includes(o),o);
    assert.ok(!r.options.includes('Coimbatore')&&!r.options.includes('Chennai'));
  }
});
test('geocode follows Wikipedia renames and skips ambiguous names',async()=>{
  const fetch=async url=>{const titles=new URL(url).searchParams.get('titles');assert.equal(titles,'Bengaluru|Jana|Paris|Nowhere');
    return {ok:true,json:async()=>({query:{redirects:[{from:'Bengaluru',to:'Bangalore'}],pages:[
      {title:'Bangalore',coordinates:[{lat:12.97,lon:77.59}]},{title:'Jana',pageprops:{disambiguation:''},coordinates:[{lat:1,lon:1}]},
      {title:'Paris',coordinates:[{lat:48.86,lon:2.35}]},{title:'Nowhere',missing:true}]}})};};
  const found=await geocode(['Bengaluru','Jana','Paris','Nowhere'],{fetch});
  assert.deepEqual([...found.keys()].sort(),['Bengaluru','Paris']);assert.equal(found.get('Bengaluru').lat,12.97);
  assert.equal((await geocode(['Paris'],{fetch:async()=>{throw new Error('offline');}})).size,0);
});
test('places are read from Google Photos, positioned, and used for "Where was this?"',async t=>{
  const directory=mkdtempSync(path.join(tmpdir(),'memory-places-'));
  const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
  const photos=[['rome','Rome, Metropolitan City of Rome Capital, Italy','41.8992,12.4768'],['madurai','Madurai','9.9252,78.1198'],['cbe','Coimbatore','11.0168,76.9558']];
  let n=0,syncs=0;
  const browser={async status(){return {running:true};},
    async capture(){const [id,location,coordinates]=photos[n++];return {source:`https://photos.google.com/photo/${id}`,image:png,metadata:{date:'2020',location,coordinates}};},
    async places(){syncs++;return ['Rome','Florence','Pisa','Milan','Vatican City','Madurai','Chennai','Village X'];}};
  const geocodePlaces=async names=>new Map(names.filter(x=>atlas[x]).map(x=>[x,{lat:atlas[x][0],lon:atlas[x][1]}]));
  const {server,db}=createApp({dataDir:directory,publicUrl:'http://127.0.0.1:3210',browser,landmarks:async()=>({}),geocodePlaces});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.close();db.close();rmSync(directory,{recursive:true,force:true});});
  const req=(url,body)=>new Promise((resolve,reject)=>{const r=http.request(`http://127.0.0.1:${server.address().port}${url}`,{method:body?'POST':'GET',headers:{Host:'127.0.0.1:3210','Content-Type':'application/json','X-Memory-Client':'1'}},res=>{let d='';res.on('data',x=>d+=x);res.on('end',()=>resolve(JSON.parse(d)));});r.on('error',reject);r.end(body&&JSON.stringify(body));});
  const until=async check=>{for(let i=0;i<100;i++){if(await check())return;await new Promise(r=>setTimeout(r,10));}throw new Error('timed out');};
  for (let i=0;i<3;i++) { const {id}=await req('/api/jobs',{kind:'random'}); await until(async()=>(await req('/api/state')).jobs.find(j=>j.id===id).state==='done'); }
  await until(async()=>{const p=(await req('/api/state')).places;return p.total&&!p.syncing;});
  assert.equal(syncs,1); // once after the first photo; then not again for a week
  const status=(await req('/api/state')).places;
  assert.equal(status.total,9);assert.equal(status.located,8);assert.equal(status.error,'');
  // The captured Rome photo's own position replaced nothing it should not; Madurai's came from its photo.
  assert.deepEqual({...db.prepare("SELECT lat,origin FROM places WHERE key='madurai'").get()},{lat:9.9252,origin:'photo'});
  const rome=(await req('/api/state')).photos.find(p=>p.metadata.location.startsWith('Rome'));
  for (let i=0;i<10;i++) {
    const quiz=await req(`/api/photos/${rome.id}`);
    const round=quiz.round.key==='location'?quiz.round:null; if(!round) continue;
    assert.equal(round.correct,'Rome');
    for (const o of round.options) assert.ok(!['Madurai','Coimbatore','Chennai','Vatican City','Village X'].includes(o),o);
  }
});
