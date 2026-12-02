import {captureGooglePhoto} from './capture.js';
let busy=false;
async function settings() { return chrome.storage.local.get(['server','token','paused','photoTab']); }
async function api(config, path, body) {
  const response=await fetch(config.server+path,{method:'POST',headers:{'Content-Type':'application/json','X-Memory-Client':'1',...(config.token?{Authorization:`Bearer ${config.token}`}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  const data=await response.json();if(!response.ok) throw new Error(data.error||`Server returned ${response.status}`);return data;
}
async function capture(mode, config) {
  const tabs=await chrome.tabs.query({url:'https://photos.google.com/*'});
  const tab=tabs.find(t=>t.id===config.photoTab)||tabs.find(t=>t.active)||tabs[0];
  if(!tab) throw new Error('Open Google Photos in this browser and sign in first.');
  const results=await chrome.scripting.executeScript({target:{tabId:tab.id},func:captureGooglePhoto,args:[mode]});
  const data=results[0]?.result;
  if(!data?.imageUrl) throw new Error('Could not read the photo. Open one photo and try again.');
  const url=new URL(data.imageUrl);
  if(url.protocol!=='https:'||!url.hostname.endsWith('.googleusercontent.com')) throw new Error('Unexpected image host');
  const response=await fetch(url.href,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(20000)});
  if(!response.ok) throw new Error('Could not download this photo. Reopen it in Google Photos and retry.');
  if(Number(response.headers.get('content-length'))>25*1024*1024) throw new Error('Image is too large to relay.');
  const blob=await response.blob();
  if(blob.size>25*1024*1024) throw new Error('Image is too large to relay.');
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
    const {job}=await api(config,'/api/relay/poll',{error:tabs.length?'':'Open Google Photos in this browser'});
    if(job){
      try {const photo=await capture(job.kind,config);await api(config,`/api/relay/jobs/${job.id}`,photo);await status('Photo sent. Your game is ready.');}
      catch(error){await api(config,`/api/relay/jobs/${job.id}`,{error:error.message});throw error;}
    } else await status(tabs.length?'Connected · waiting for a photo request':'Connected · open Google Photos to import');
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
