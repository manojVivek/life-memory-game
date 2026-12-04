import {test} from 'node:test';
import assert from 'node:assert/strict';
import {captureGooglePhoto} from '../lib/capture.js';
function fixture({details='Info\nNov 1, 2020\nLocation\nChennai\nDescription\nFamily lunch\nIMG_123.jpg', photo=true, maps=[]}={}) {
  const rect=()=>({width:800,height:600});
  const img={naturalWidth:1600,currentSrc:'https://lh3.googleusercontent.com/photo-test',alt:'Photo',getBoundingClientRect:rect};
  const pane={tagName:'ASIDE',innerText:details,textContent:details,getBoundingClientRect:rect,getAttribute:()=>null};
  globalThis.location={pathname:photo?'/photo/test':'/',href:'https://photos.google.com/photo/test'};
  globalThis.getComputedStyle=()=>({display:'block',visibility:'visible'});
  globalThis.createImageBitmap=async()=>({width:3200,height:1600,close(){}});
  globalThis.OffscreenCanvas=class{constructor(w,h){this.width=w;this.height=h;globalThis.lastCanvas=this;}getContext(){return {drawImage(){}};}async convertToBlob(){return new Blob([new Uint8Array([255,216,255])],{type:'image/jpeg'});}};
  globalThis.fetch=async()=>({ok:true,blob:async()=>new Blob([new Uint8Array([255,216,255])],{type:'image/jpeg'})});
  globalThis.document={body:{innerText:details},querySelectorAll(selector){if(selector==='img')return [img];if(selector.startsWith('[role="complementary"]'))return [pane];if(selector.startsWith('a[href*="maps'))return maps.map(([href,width])=>({getAttribute:n=>n==='href'?href:null,getBoundingClientRect:()=>({width,height:width})}));return [];}};
}
test('capture reads a full photo and visible metadata without inventing people or dishes',async()=>{
  fixture();const result=await captureGooglePhoto('current');
  assert.equal(result.source,'https://photos.google.com/photo/test');
  assert.equal(result.metadata.date,'Nov 1, 2020');assert.equal(result.metadata.location,'Chennai');
  assert.equal(result.metadata.description,'Family lunch');assert.equal(result.metadata.filename,'IMG_123.jpg');
  assert.equal(result.image,'data:image/jpeg;base64,/9j/');assert.equal(globalThis.lastCanvas.width,1600);assert.equal(globalThis.lastCanvas.height,800);assert.equal(result.metadata.people,'');assert.equal(result.metadata.event,'');assert.equal(result.metadata.dish,undefined);
});
test('capture leaves absent facts blank and rejects non-photo pages',async()=>{
  fixture({details:'Info\nAdd a description\nAdd a location'});
  const result=await captureGooglePhoto('current');assert.equal(result.metadata.date,'');assert.equal(result.metadata.location,'');
  fixture({photo:false});assert.match((await captureGooglePhoto('current')).error,/individual photo/);
  assert.match((await captureGooglePhoto('random')).error,/No photo thumbnails/);
});

test('capture reads named people and albums, and ignores album date ranges for the date',async()=>{
  fixture({details:'Info\nAdd a description\nPeople\n3 faces available to add\nAsha\nAlbums\nWedding Photos\n6309 items  ·  Shared  ·  9 Jan 2018 – 15 Feb 2021\nDetails\n14 Feb 2021\nSun, 11:35\nIMG_1.jpg'});
  const {metadata}=await captureGooglePhoto('current');
  assert.equal(metadata.people,'Asha');assert.equal(metadata.event,'Wedding Photos');assert.equal(metadata.date,'14 Feb 2021');
});

test('capture reads GPS coordinates from the shown map link, not hidden stale copies',async()=>{
  fixture({maps:[['https://www.google.com/maps?q=loc:41.8958,12.4771',0],['https://www.google.com/maps?q=loc:41.8992,12.4768',345]]});
  assert.equal((await captureGooglePhoto('current')).metadata.coordinates,'41.8992,12.4768');
  fixture({maps:[['https://www.google.com/maps?q=loc:-33.8568,151.2153',300]]});
  assert.equal((await captureGooglePhoto('current')).metadata.coordinates,'-33.8568,151.2153');
  fixture();assert.equal((await captureGooglePhoto('current')).metadata.coordinates,'');
});
