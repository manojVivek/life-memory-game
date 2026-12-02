const app=document.querySelector('#app');
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let state,session=null,current=null,questionIndex=0,revealed=false,routeVersion=0,refreshing=false;
let pairing=null;
async function api(path,body,method=body===undefined?'GET':'POST') {
  const response=await fetch(path,{method,headers:{'Content-Type':'application/json','X-Memory-Client':'1'},...(body!==undefined?{body:JSON.stringify(body)}:{})});
  const data=await response.json();if(!response.ok)throw new Error(data.error);return data;
}
let toastTimer;
function toast(text){const el=document.querySelector('#toast');el.textContent=text;el.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.hidden=true,6000);}
const due=()=>state.photos.filter(p=>p.due<=Date.now());
const online=()=>state.devices.some(d=>Date.now()-d.seen<75000);
const when=value=>new Date(value).toLocaleDateString(undefined,{month:'short',day:'numeric'});
function jobHtml(){const job=state.jobs[0];if(!job||Date.now()-job.created>240000)return '';return `<div class="job" role="status">${job.state==='done'?'Photo added to your memories.':job.state==='failed'?escape(job.error):'Waiting for your browser… Keep Google Photos open. The relay checks every 30 seconds.'}</div>`;}
function requestButtons(){return `<button data-action="request" data-kind="random" class="secondary" ${state.devices.length?'':'disabled'}>Pick a photo from browser</button>`;}
function renderHome(){
  const count=state.photos.length;
  app.innerHTML=`<section class="hero"><div class="hero-copy"><div class="eyebrow">Your daily moment of remembering</div><h1>A little closer<br>to your moments.</h1><p class="lead">The places. The people. That incredible meal.<br>Rediscover the details of your life, one photo at a time.</p><div class="actions">${count?`<button data-action="start">${due().length?'Start today’s session':'Practice your memories'}</button>`:'<a class="button" href="#connect">Connect Google Photos</a>'}${requestButtons()}</div><p class="note">${count?'Five photos. A few quiet minutes. Go at your own pace.':'Connect your browser, bring in a few photos, and make this space yours.'}</p></div><div class="intro-photo ${count?'with-photo':''}">${count?`<img src="${state.photos[0].image}" alt="A moment from your memory collection">`:'<span class="flower" aria-hidden="true">✳</span><span class="photo-label">There’s a story in every photo.</span>'}</div></section>${jobHtml()}<section class="stats" aria-label="Your progress"><div class="stat"><strong>${count}</strong><span>memories collected</span></div><div class="stat"><strong>${due().length}</strong><span>ready to revisit</span></div><div class="stat"><strong>${state.reviews}</strong><span>moments revisited</span></div></section>`;
}
function renderLibrary(){
  app.innerHTML=`<div class="section-head"><div><div class="eyebrow">Your own little time capsule</div><h1>Your memories</h1><p class="muted">Add the details only you know. They’ll become questions next time.</p></div><div class="actions">${requestButtons()}<button data-action="request" data-kind="current" class="secondary" ${state.devices.length?'':'disabled'}>Import open photo</button></div></div>${jobHtml()}${state.photos.length?`<div class="grid">${state.photos.map((p,i)=>`<article class="memory-card"><img src="${p.image}" alt="Memory ${i+1}" loading="lazy"><div class="card-body"><h3>${escape(p.notes.location||p.metadata.location||'A moment to remember')}</h3><p class="muted">${escape(p.notes.date||p.metadata.date||'Date waiting to be remembered')}</p><div class="actions"><button class="small" data-action="single" data-id="${p.id}">Revisit</button><a class="button secondary" href="#edit/${p.id}">Add details</a><button class="ghost" data-action="delete" data-id="${p.id}">Remove</button></div></div></article>`).join('')}</div>`:'<div class="empty"><h2>Your story starts with a photo.</h2><p>Pair the browser relay to bring your first memory here.</p><a class="button" href="#connect">Set up your connection</a></div>'}`;
}
function renderConnect(){
  app.innerHTML=`<div class="section-head"><div><div class="eyebrow">A bridge to your photo library</div><h1>Bring your memories home.</h1><p class="lead">Connect once. Then request photos from the game, with your Google Photos tab open.</p></div></div><div class="connect-grid"><section class="panel"><h2>Set up the browser relay</h2><ol class="steps"><li><strong>Install the extension on your computer</strong>Download and unzip the relay. In Chrome, Brave, or Edge, open the Extensions page, turn on Developer mode, choose <b>Load unpacked</b>, and select the extracted <b>life-memory-relay</b> folder.<br><a class="button secondary" href="/extension.zip">Download browser extension</a></li><li><strong>Pair it with this game</strong>Open the extension from your browser toolbar. Paste this game address and a pairing code.<p class="server-address">${escape(state.publicUrl)}</p><button data-action="pair" class="small">${pairing?'Generate a new code':'Create pairing code'}</button><div id="pairing">${pairing?`<code class="code">${escape(pairing.code)}</code><span class="note">Single use · expires in 10 minutes</span>`:''}</div></li><li><strong>Open Google Photos and request a memory</strong>Sign into Google Photos in that browser. Open a photo and choose <b>Import open photo</b>, or open an album or library and choose <b>Pick a visible photo</b>. Keep the tab open for requests from this game.</li></ol><p class="note">The relay currently reads English Google Photos labels. It samples loaded, visible thumbnails, not your entire library. You can play on your phone while the paired desktop browser stays open.</p></section><div><section class="panel"><h3>${online()?'Your browser is connected':'Browser connection'}</h3><p class="muted">Photos are copied to this server at up to 1600px, along with visible details. Your Google password and session cookies stay in your browser.</p>${state.devices.length?state.devices.map(d=>`<div class="device"><strong>${escape(d.name)}</strong><p class="muted">${Date.now()-d.seen<75000?'Connected recently':`Last seen ${new Date(d.seen).toLocaleString()}`}</p>${d.error?`<p class="error">${escape(d.error)}</p>`:''}<button class="ghost" data-action="revoke" data-id="${d.id}">Disconnect browser</button></div>`).join(''):'<p class="muted">No browser paired yet.</p>'}</section><section class="panel connection-note"><h3>A memory, not an AI guess</h3><p class="muted">Dates and places become prompts when the browser exposes them. People, dishes, and stories can be filled in by you. Reveal the saved detail, then decide how well you remembered.</p><p class="muted">No photos are sent to an AI service.</p></section></div></div>`;
}
async function loadPhoto(id){
  current=await api(`/api/photos/${id}`);
  const known=current.questions.map((q,i)=>q.answer?i:-1).filter(i=>i>=0);
  questionIndex=known.length?known[Math.floor(Math.random()*known.length)]:4;
  revealed=false;
}
function renderGame(){
  if(!session||!current)return;
  const q=current.questions[questionIndex];
  app.innerHTML=`<div class="session-top"><button class="ghost" data-action="end">End session</button><span>Memory ${session.index+1} of ${session.ids.length}</span><div class="progress" aria-hidden="true">${session.ids.map((_,i)=>`<i class="${i<=session.index?'done':''}"></i>`).join('')}</div></div><section class="game"><div class="game-photo"><img src="/api/photos/${current.id}/image" alt="Your memory photo — recall its details"></div><div class="game-question"><div class="eyebrow">Take a moment. Look a little closer.</div><label for="question">Choose a detail to recall</label><select id="question">${current.questions.map((x,i)=>`<option value="${i}" ${i===questionIndex?'selected':''}>${escape(x.prompt)}</option>`).join('')}</select><h2>${escape(q.prompt)}</h2><p class="muted">${escape(q.hint)}</p><label for="guess">Your recollection</label><textarea id="guess" placeholder="What comes back to you?"></textarea><div class="actions"><button data-action="reveal">Reveal saved detail</button><button class="ghost" data-action="skip">Skip photo</button></div><div id="answer" hidden></div></div></section>`;
  document.querySelector('#question').onchange=e=>{questionIndex=Number(e.target.value);revealed=false;renderGame();};
}
function reveal(){
  if(revealed)return;revealed=true;const q=current.questions[questionIndex],answer=document.querySelector('#answer');
  answer.hidden=false;answer.className='answer';
  answer.innerHTML=`<p class="eyebrow">${escape(q.source)}</p><p class="saved">${escape(q.answer||'This detail is yours to add.')}</p>${q.answer?'<p class="note">Judge your own recall. Imported details may need correcting.</p>':'<p class="muted">Save what you remember, and revisit it another day.</p>'}<label for="remembered">Save or correct this detail</label><input id="remembered" value="${escape(q.answer||document.querySelector('#guess').value)}" maxlength="1000"><button data-action="save-answer" class="ghost">Save this memory</button><p class="note">How did recalling this photo feel?</p><div class="ratings"><button class="secondary" data-action="rate" data-rating="again">Forgot · revisit soon</button><button class="secondary" data-action="rate" data-rating="hard">With a hint · tomorrow</button><button data-action="rate" data-rating="easy">Remembered</button></div>`;
}
async function advance(rating){
  if(rating)await api(`/api/photos/${current.id}/review`,{rating});
  session.index++;
  if(session.index>=session.ids.length){const total=session.ids.length;session=null;current=null;state=await api('/api/state');app.innerHTML=`<section class="empty"><div class="eyebrow">A little time, well remembered</div><h1>Keep the moments close.</h1><p class="lead">You’ve reached the end of your ${total}-photo session.<br>Your saved details will be here next time.</p><a class="button" href="#library">Visit your memory collection</a><button class="secondary" data-action="home">Back to today</button></section>`;return;}
  await loadPhoto(session.ids[session.index]);renderGame();
}
async function renderEdit(id,version){const photo=await api(`/api/photos/${id}`);if(version!==routeVersion)return;
  app.innerHTML=`<div class="section-head"><div><div class="eyebrow">The details only you know</div><h1>Give this moment a story.</h1></div><a href="#library" class="button secondary">Back to memories</a></div><div class="edit-layout"><div><img src="/api/photos/${id}/image" alt="Photo whose details you are editing"><p class="note">Imported ${when(photo.imported)} · <a href="${escape(photo.source)}" target="_blank" rel="noreferrer">Open in Google Photos</a></p></div><section class="panel"><form id="details-form">${photo.questions.map(q=>`<label for="field-${q.key}">${escape(q.prompt)}</label>${q.key==='description'?`<textarea id="field-${q.key}" name="${q.key}" maxlength="1000">${escape(q.answer)}</textarea>`:`<input id="field-${q.key}" name="${q.key}" value="${escape(q.answer)}" maxlength="1000">`}`).join('')}<div class="actions"><button>Save details</button></div></form><details><summary>Original details from the browser</summary><p class="note">These can include interface text. Confirm useful details above.</p><pre>${escape(photo.metadata.rawDetails||'No details panel was available.')}</pre></details></section></div>`;
  document.querySelector('#details-form').onsubmit=async e=>{e.preventDefault();try{await api(`/api/photos/${id}/notes`,Object.fromEntries(new FormData(e.target)));toast('Memory saved. These details will appear in future questions.');}catch(error){toast(error.message);}};
}
async function render(){const version=++routeVersion;const route=location.hash.slice(1)||'play';session=null;current=null;
  document.querySelectorAll('nav a').forEach(a=>{if(a.hash==='#'+route.split('/')[0])a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
  try{state=await api('/api/state');if(version!==routeVersion)return;if(route==='connect')renderConnect();else if(route==='library')renderLibrary();else if(route.startsWith('edit/'))await renderEdit(route.split('/')[1],version);else renderHome();}catch(error){app.innerHTML=`<div class="empty"><h2>Couldn’t open your memories</h2><p>${escape(error.message)}</p><button data-action="home">Try again</button></div>`;}
}
app.addEventListener('click',async event=>{const button=event.target.closest('[data-action]');if(!button)return;button.disabled=true;
  try{const action=button.dataset.action;
    if(action==='home'||action==='end'){location.hash='play';await render();}
    if(action==='pair'){pairing=await api('/api/pairing',{});renderConnect();}
    if(action==='request'){await api('/api/jobs',{kind:button.dataset.kind});state=await api('/api/state');toast('Photo requested. Keep Google Photos open in your paired browser.');if(location.hash==='#library')renderLibrary();else renderHome();}
    if(action==='start'||action==='single'){
      const candidates=due().length?due():state.photos;
      const ids=action==='single'?[button.dataset.id]:candidates.map(p=>p.id).sort(()=>Math.random()-.5).slice(0,5);
      if(!ids.length)throw new Error('Import a photo to start');session={ids,index:0};await loadPhoto(ids[0]);renderGame();
    }
    if(action==='reveal')reveal();
    if(action==='save-answer'){const value=document.querySelector('#remembered').value;await api(`/api/photos/${current.id}/notes`,{[current.questions[questionIndex].key]:value});current=await api(`/api/photos/${current.id}`);toast('Detail saved for next time.');}
    if(action==='rate')await advance(button.dataset.rating);
    if(action==='skip')await advance();
    if(action==='delete'&&confirm('Remove this photo and its saved memories from the game? Your Google Photos original stays in place.')){await api(`/api/photos/${button.dataset.id}`,undefined,'DELETE');await render();}
    if(action==='revoke'){await api(`/api/devices/${button.dataset.id}`,undefined,'DELETE');await render();}
  }catch(error){toast(error.message);}finally{button.disabled=false;}
});
window.addEventListener('hashchange',render);
setInterval(async()=>{if(!state||session||refreshing||document.hidden||location.hash.startsWith('#edit'))return;refreshing=true;try{const next=await api('/api/state');const changed=JSON.stringify([next.photos,next.devices.map(d=>[d.id,Date.now()-d.seen<75000,d.error]),next.jobs])!==JSON.stringify([state.photos,state.devices.map(d=>[d.id,Date.now()-d.seen<75000,d.error]),state.jobs]);state=next;if(changed){if(location.hash==='#connect')renderConnect();else if(location.hash==='#library')renderLibrary();else renderHome();}}catch{}finally{refreshing=false;}},5000);
await render();
