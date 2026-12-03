const $=id=>document.getElementById(id);
const config=await chrome.storage.local.get(['server','token','lastStatus','paused','photoTab']);
// The release packager supplies a default for this deployment.
$('server').value=config.server||'https://manoj-maclinux.phoenix-lionfish.ts.net:3210';
$('status').textContent=config.lastStatus||'Connect to your private game.';
$('pair').hidden=!!config.token;$('connected').hidden=!config.token;
$('paused').checked=!!config.paused;
if(config.server)$('game').href=config.server;
const tabs=await chrome.tabs.query({url:'https://photos.google.com/*'});
for(const tab of tabs){const o=document.createElement('option');o.value=tab.id;o.textContent=tab.title||'Google Photos';o.selected=tab.id===config.photoTab;$('photo-tab').append(o);}
if(!tabs.length){const o=document.createElement('option');o.textContent='Open Google Photos first';$('photo-tab').append(o);}
$('photo-tab').onchange=()=>chrome.storage.local.set({photoTab:Number($('photo-tab').value)});
async function send(message){for(const b of document.querySelectorAll('button'))b.disabled=true;$('status').textContent='Working…';try{const result=await chrome.runtime.sendMessage(message);if(result?.error)throw new Error(result.error);const {lastStatus}=await chrome.storage.local.get('lastStatus');$('status').textContent=lastStatus||'Done';return true;}catch(e){$('status').textContent=e.message;return false;}finally{for(const b of document.querySelectorAll('button'))b.disabled=false;}}
$('pair').onsubmit=async event=>{event.preventDefault();try{const url=new URL($('server').value);const granted=await chrome.permissions.request({origins:[`${url.protocol}//${url.hostname}/*`]});if(!granted)throw new Error('Allow access to your game server to pair.');if(await send({type:'pair',server:url.origin,code:$('code').value}))location.reload();}catch(e){$('status').textContent=e.message;}};
$('current').onclick=()=>send({type:'capture',mode:'current'});
$('random').onclick=()=>send({type:'capture',mode:'random'});
$('check').onclick=()=>send({type:'poll'});
$('paused').onchange=()=>send({type:'pause',paused:$('paused').checked});
$('reconnect').onclick=()=>{$('pair').hidden=false;$('connected').hidden=true;};
