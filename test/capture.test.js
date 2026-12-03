import {test} from 'node:test';
import assert from 'node:assert/strict';
import {captureGooglePhoto} from '../extension/capture.js';
function fixture({details='Info\nNov 1, 2020\nLocation\nChennai\nDescription\nFamily lunch\nIMG_123.jpg', photo=true}={}) {
  const rect=()=>({width:800,height:600});
  const img={naturalWidth:1600,currentSrc:'https://lh3.googleusercontent.com/photo-test',alt:'Photo',getBoundingClientRect:rect};
  const pane={tagName:'ASIDE',innerText:details,textContent:details,getBoundingClientRect:rect,getAttribute:()=>null};
  globalThis.location={pathname:photo?'/photo/test':'/',href:'https://photos.google.com/photo/test'};
  globalThis.getComputedStyle=()=>({display:'block',visibility:'visible'});
  globalThis.fetch=async()=>({ok:true,blob:async()=>new Blob([new Uint8Array([255,216,255])],{type:'image/jpeg'})});
  globalThis.document={body:{innerText:details},querySelectorAll(selector){if(selector==='img')return [img];if(selector.startsWith('[role="complementary"]'))return [pane];return [];}};
}
test('capture reads a full photo and visible metadata without inventing people or dishes',async()=>{
  fixture();const result=await captureGooglePhoto('current');
  assert.equal(result.source,'https://photos.google.com/photo/test');
  assert.equal(result.metadata.date,'Nov 1, 2020');assert.equal(result.metadata.location,'Chennai');
  assert.equal(result.metadata.description,'Family lunch');assert.equal(result.metadata.filename,'IMG_123.jpg');
  assert.equal(result.imageData,'data:image/jpeg;base64,/9j/');assert.equal(result.metadata.people,undefined);assert.equal(result.metadata.dish,undefined);
});
test('capture leaves absent facts blank and rejects non-photo pages',async()=>{
  fixture({details:'Info\nAdd a description\nAdd a location'});
  const result=await captureGooglePhoto('current');assert.equal(result.metadata.date,'');assert.equal(result.metadata.location,'');
  fixture({photo:false});await assert.rejects(captureGooglePhoto('current'),/individual photo/);
  await assert.rejects(captureGooglePhoto('random'),/No photo thumbnails/);
});
