import {test} from 'node:test';
import assert from 'node:assert/strict';
import {findLandmark,pickLandmark,parseCoordinates} from '../lib/landmark.js';
import {normalizeMetadata,facts} from '../lib/questions.js';
// Trimmed from a real Wikipedia geosearch response around the Pantheon's square.
const page=(title,dist,length,type='landmark',extra={})=>({title,length,description:`About ${title}`,coordinates:[{lat:0,lon:0,dist,type}],...extra});
const rome={query:{pages:[
  page('Fontana del Pantheon',11.1,3955),page('Piazza della Rotonda',12.4,11867),page('Centro Storico',27.7,3823,undefined),
  page('Pantheon, Rome',66.7,78770,'landmark',{extract:"The Pantheon (UK: , US: ; Latin: Pantheum, from Ancient Greek Πάνθειον (Pantheion) '[temple] of all the gods') is a former Roman temple and, since 609 AD, a Catholic church in Rome."}),
  page('Rome',90,250000,'city'),page('Far Away Palace',140,999999),
]}};
test('picks the most substantial landmark within 100 m, skipping cities and regions',()=>{
  assert.deepEqual(pickLandmark(rome),{landmark:'Pantheon, Rome',landmarkAbout:'The Pantheon is a former Roman temple and, since 609 AD, a Catholic church in Rome.',landmarkUrl:'https://en.wikipedia.org/wiki/Pantheon%2C_Rome'});
  assert.equal(pickLandmark({query:{pages:[page('Rome',10,250000,'city')]}}),null);
  assert.equal(pickLandmark({}),null);
});
test('looks up only valid coordinates, sends only them, and never fails a capture',async()=>{
  const calls=[];
  const ok=async url=>{calls.push(new URL(url));return {ok:true,json:async()=>rome};};
  assert.equal((await findLandmark('41.8992,12.4768',{fetch:ok})).landmark,'Pantheon, Rome');
  assert.equal(calls[0].origin,'https://en.wikipedia.org');assert.equal(calls[0].searchParams.get('ggscoord'),'41.8992|12.4768');assert.equal(calls[0].searchParams.get('ggsradius'),'100');
  for (const bad of ['', 'Rome', '0,0', '91,10']) assert.equal((await findLandmark(bad,{fetch:ok})).landmark,'');
  assert.equal(calls.length,1);
  assert.deepEqual(await findLandmark('41.8992,12.4768',{fetch:async()=>{throw new Error('offline');}}),{landmark:'',landmarkAbout:'',landmarkUrl:''});
  assert.equal((await findLandmark('41.8992,12.4768',{fetch:async()=>({ok:false})})).landmark,'');
  assert.deepEqual(parseCoordinates('-33.8568, 151.2153'),{lat:-33.8568,lon:151.2153});
});
test('the reveal shows the landmark after the place, linking only to Wikipedia',()=>{
  const m=normalizeMetadata({location:'Rome, Italy',landmark:'Pantheon, Rome',landmarkAbout:'A former Roman temple.',landmarkUrl:'https://en.wikipedia.org/wiki/Pantheon%2C_Rome'});
  const list=facts(m);
  assert.deepEqual(list.map(f=>f.label),['Where','Landmark']);
  assert.deepEqual(list[1],{label:'Landmark',value:'Pantheon, Rome',detail:'A former Roman temple.',link:'https://en.wikipedia.org/wiki/Pantheon%2C_Rome'});
  assert.equal(normalizeMetadata({landmarkUrl:'javascript:alert(1)'}).landmarkUrl,'');
  assert.deepEqual(facts(normalizeMetadata({location:'Rome'})).map(f=>f.label),['Where']);
});
