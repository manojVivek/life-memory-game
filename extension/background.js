import {captureGooglePhoto} from './capture.js';
let busy=false;
async function settings() { return chrome.storage.local.get(['server','token','paused','photoTab']); }
async function api(config, path, body) {
  const response=await fetch(config.server+path,{method:'POST',headers:{'Content-Type':'application/json','X-Memory-Client':'1',...(config.token?{Authorization:`Bearer ${config.token}`}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  const data=await response.json();if(!response.ok) throw new Error(data.error||`Server returned ${response.status}`);return data;
}
const PHOTOS_URL='https://photos.google.com/';
function waitForTab(tabId, timeout=30000) {
  return new Promise((resolve,reject)=>{
    const done=(fn,value)=>{clearTimeout(timer);chrome.tabs.onUpdated.removeListener(listener);fn(value);};
    const listener=(id,info,tab)=>{if(id===tabId&&info.status==='complete')done(resolve,tab);};
    const timer=setTimeout(()=>done(reject,new Error('Google Photos took too long to load. Try again.')),timeout);
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId).then(tab=>{if(tab.status==='complete')done(resolve,tab);},error=>done(reject,error));
  });
}
// Use the chosen Photos tab; if none is open (e.g. after a browser restart), open one in the background.
async function photosTab(config) {
  const tabs=await chrome.tabs.query({url:PHOTOS_URL+'*'});
  const existing=tabs.find(t=>t.id===config.photoTab)||tabs.find(t=>t.active)||tabs[0];
  if(existing) return existing;
  const windows=await chrome.windows.getAll({windowTypes:['normal']});
  const opened=windows.length?await chrome.tabs.create({url:PHOTOS_URL,active:false}):(await chrome.windows.create({url:PHOTOS_URL,focused:false})).tabs[0];
  const tab=await waitForTab(opened.id);
  if(!tab.url?.startsWith(PHOTOS_URL)) throw new Error('Sign in to Google Photos in this browser, then try again.');
  await new Promise(resolve=>setTimeout(resolve,2500)); // let the library grid render its thumbnails
  await chrome.storage.local.set({photoTab:tab.id});
  return tab;
}
async function capture(mode, config) {
  const tab=await photosTab(config);
  const results=await chrome.scripting.executeScript({target:{tabId:tab.id},func:captureGooglePhoto,args:[mode]});
  if(results[0]?.error) throw new Error(results[0].error.message||String(results[0].error));
  const data=results[0]?.result;
  if(!data?.imageData?.startsWith('data:image/')) throw new Error('Could not read the photo. Open one photo and try again.');
  const blob=await (await fetch(data.imageData)).blob();
  const bitmap=await createImageBitmap(blob);
  const scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height));
  const canvas=new OffscreenCanvas(Math.max(1,Math.round(bitmap.width*scale)),Math.max(1,Math.round(bitmap.height*scale)));
  canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
  const resized=await canvas.convertToBlob({type:'image/jpeg',quality:0.88});
  const bytes=new Uint8Array(await resized.arrayBuffer());let binary='';
  for(let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return {source:data.source,metadata:data.metadata,image:'data:image/jpeg;base64,'+btoa(binary)};
}
async function status(message,error=false){await chrome.storage.local.set({lastStatus:message,lastAt:Date.now()});await chrome.action.setBadgeText({text:error?'!':''});await chrome.action.setBadgeBackgroundColor({color:'#c65c46'});}
async function poll() {
  if(busy)return;
  const config=await settings();if(!config.server||!config.token||config.paused)return;
  busy=true;
  try {
    const tabs=await chrome.tabs.query({url:'https://photos.google.com/*'});
    const {job}=await api(config,'/api/relay/poll',{error:''});
    if(job){
      try {const photo=await capture(job.kind,config);await api(config,`/api/relay/jobs/${job.id}`,photo);await status('Photo sent. Your game is ready.');}
      catch(error){await api(config,`/api/relay/jobs/${job.id}`,{error:error.message});throw error;}
    } else await status(tabs.length?'Connected · waiting for a photo request':'Connected · Google Photos opens when a photo is requested');
  } catch(error){await status(error.message,true);} finally{busy=false;}
}
async function ensureAlarm(){if(!await chrome.alarms.get('relay'))await chrome.alarms.create('relay',{periodInMinutes:0.5});}
chrome.runtime.onInstalled.addListener(()=>{chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});ensureAlarm();});
chrome.runtime.onStartup.addListener(()=>{ensureAlarm();poll();});
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='relay')poll();});
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  // Only our own popup may control the relay; no web page messages are accepted.
  if(sender.id!==chrome.runtime.id||sender.tab)return;
  (async()=>{
    if(message.type==='pair'){
      const url=new URL(message.server);
      if(!(url.protocol==='https:'&&url.hostname.endsWith('.ts.net')) && !(url.protocol==='http:'&&['localhost','127.0.0.1'].includes(url.hostname)))throw new Error('Use your HTTPS Tailnet address or localhost.');
      const config={server:url.origin};const result=await api(config,'/api/relay/pair',{code:message.code,name:'Chrome relay'});
      await chrome.storage.local.set({...config,token:result.token,paused:false});await ensureAlarm();await status('Paired successfully');await poll();return {ok:true};
    }
    if(message.type==='capture'){
      if(busy)throw new Error('A capture is already running');busy=true;
      try {const config=await settings();if(!config.token)throw new Error('Pair your browser first');const photo=await capture(message.mode,config);await api(config,'/api/relay/import',photo);await status('Photo sent. Your game is ready.');return {ok:true};}finally{busy=false;}
    }
    if(message.type==='poll'){await poll();return {ok:true};}
    if(message.type==='pause'){await chrome.storage.local.set({paused:!!message.paused});return {ok:true};}
    throw new Error('Unknown action');
  })().then(reply,error=>{status(error.message,true);reply({error:error.message});});return true;
});
