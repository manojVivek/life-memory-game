import {beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {captureGooglePhoto} from '../lib/capture.js';
// Fixture DOM updates are synchronous, including page changes after a click.
beforeEach(t => { t.mock.method(globalThis, 'setTimeout', fn => fn()); });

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

// A virtual grid. Only the current screen exists, and clicking a thumbnail opens the viewer.
async function pickFromGrid(t, random, atDepth, options = {}) {
  fixture({photo:false,details:'Info'});
  t.mock.method(Math, 'random', () => random);
  globalThis.innerHeight = 600;
  globalThis.getComputedStyle = () => ({overflowY:'auto',display:'block',visibility:'visible'});
  const rect = () => ({width:800,height:600,top:0,bottom:600});
  const grid = {
    scrollHeight:100600, clientHeight:600, scrollTop:0, getBoundingClientRect:rect,
    querySelector() { return this.querySelectorAll()[0]; },
    querySelectorAll() {
      return atDepth(this.scrollTop / 100000).map(([id, date, type = 'Photo']) => ({
        getBoundingClientRect:rect,
        getAttribute(name) {
          if (name === 'href') return `/u/0/photo/${id}?authuser=0`;
          if (name === 'aria-label') return `${type} – Landscape – ${date}`;
        },
        click() { globalThis.location = new URL(`https://photos.google.com/photo/${id}`); },
      }));
    },
  };
  const query = document.querySelectorAll;
  document.querySelectorAll = selector => selector === '*' ? [grid] : query(selector);
  const result = await captureGooglePhoto('random', options);
  assert.equal(result.error, undefined);
  return result;
}

test('random capture seeks the calendar midpoint even when it is far from the scroll midpoint',async t=>{
  const result = await pickFromGrid(t, 0.5, depth => {
    if (depth < 0.1) return [['newest','1 Jan 2026']];
    if (depth < 0.8) return [['busy-year','1 Jan 2025']];
    if (depth < 0.9) return [['new','1 Jan 2024'],['video','1 Jan 2024','Video'],['saved','1 Jan 2024']];
    return [['oldest','1 Jan 2022']];
  }, {exclude:['saved']});
  assert.equal(result.source,'https://photos.google.com/photo/new');
  assert.equal(result.metadata.date,'1 Jan 2024');
});

const yearBoundary = depth => depth < 0.02 ? [['latest','1 Jan 2026']] : [['earlier','1 Dec 2025']];
test('random capture includes the newest two percent of the timeline',async t=>{
  const result = await pickFromGrid(t, 0.99, yearBoundary);
  assert.equal(result.metadata.date,'1 Jan 2026');
});

test('random capture targets a different year from recent imports when possible',async t=>{
  const result = await pickFromGrid(t, 0.99, yearBoundary, {recentYears:[2026]});
  assert.equal(result.metadata.date,'1 Dec 2025');
});

test('undated timelines still allow a random jump and skip known photos',async t=>{
  const result = await pickFromGrid(t, 0.25, depth => [['known',''],[depth === 0.25 ? 'quarter' : 'other','']], {exclude:['known']});
  assert.equal(result.source,'https://photos.google.com/photo/quarter');
  assert.equal(result.metadata.date,'');
});
