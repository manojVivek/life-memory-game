// Serialized by lib/browser.js and evaluated inside the Google Photos tab of the server-controlled
// Chrome profile. It must stay self-contained: no imports or outer variables. It reads only what the
// page shows; Google cookies never leave the browser, only the resized image bytes and visible details.
export async function captureGooglePhoto(mode, options = {}) {
  // Chrome drops exceptions thrown by injected functions, so return the reason for the relay to report.
  try { return await run(); } catch (error) { return {error:String(error?.message||error)}; }
  async function run() {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const visible = element => { const r=element.getBoundingClientRect(); return r.width>0 && r.height>0 && getComputedStyle(element).visibility!=='hidden' && getComputedStyle(element).display!=='none'; };
    const isPhoto = () => /\/photo\/[^/]+/.test(location.pathname);
    let thumbnailLabel='';
    if (mode === 'random') {
      if (isPhoto()) {
        // Currently a link labelled "Back to photos and videos"; older layouts used a "Back" button.
        const back=[...document.querySelectorAll('a,button,[role="button"]')].find(e=>/^(Back|Go back|Back to\b.*)$/i.test(e.getAttribute('aria-label')||'') && visible(e));
        if (!back) throw new Error('Return to your Google Photos library or an album, then try Pick a photo.');
        back.click();
        for(let n=0;n<30 && isPhoto();n++) await sleep(150);
      }
      // Thumbnails are labelled "Photo – …" or "Video – …"; videos only give a poster frame, so skip them.
      const isVideo=e=>/^Video\b/i.test(e.getAttribute('aria-label')||'');
      const mediaId=e=>((e.getAttribute('href')||'').match(/photo\/([^/?#]+)/)||[])[1];
      const known=new Set(options.exclude||[]);
      const onScreen=e=>{const r=e.getBoundingClientRect();return visible(e)&&!(r.bottom<=0||r.top>=innerHeight);};
      // The library is one virtualised timeline, newest first, whose scroll height spans the whole
      // library. Jump to a random depth weighted towards older photos (density rises linearly with
      // depth; the newest few percent are skipped): this is a memory game, recent photos test little.
      // Albums and other pages without that timeline fall back to the photos shown.
      // Google keeps stale, hidden copies of the grid after the viewer closes: use the shown one.
      const timeline=[...document.querySelectorAll('*')].filter(e=>e.scrollHeight>e.clientHeight+5000 && /(auto|scroll)/.test(getComputedStyle(e).overflowY) && visible(e)).sort((a,b)=>b.scrollHeight-a.scrollHeight)[0];
      const minDepth=Math.min(Math.max(Number(options.minDepth ?? 0.03),0),0.95);
      let candidates=[];
      for(let attempt=0; attempt<(timeline?5:1) && !candidates.length; attempt++) {
        if (timeline) {
          // After the viewer closes, Google scrolls back to the photo just viewed, asynchronously.
          // Let that settle, then jump, and re-apply the jump if Google moves the grid again.
          for(let n=0,last=-1;n<20 && timeline.scrollTop!==last;n++) {last=timeline.scrollTop;await sleep(150);}
          const depth=minDepth+(1-minDepth)*Math.sqrt(Math.random());
          const target=Math.round(depth*(timeline.scrollHeight-timeline.clientHeight));
          for(let n=0;n<8;n++) {
            if (Math.abs(timeline.scrollTop-target)>timeline.clientHeight) timeline.scrollTop=target;
            await sleep(200);
          }
        }
        // The grid renders a moment after scrolling, returning from the viewer, or opening the tab.
        for(let n=0;n<40;n++) {
          const shown=[...document.querySelectorAll('a[href*="/photo/"]')].filter(e=>(timeline?onScreen(e):visible(e))&&!isVideo(e));
          candidates=shown.filter(e=>!known.has(mediaId(e)));
          if (shown.length) break;
          await sleep(150);
        }
      }
      if (!candidates.length) throw new Error('No photo thumbnails found. Open a library or album with visible photos, or open a photo and use Import open photo.');
      const picked=candidates[Math.floor(Math.random()*candidates.length)];
      // The thumbnail's label ("Photo – Landscape – 13 May 2022, …") is a date fallback for photos whose viewer lacks one.
      thumbnailLabel=picked.getAttribute('aria-label')||'';
      picked.click();
      for(let n=0;n<40 && !isPhoto();n++) await sleep(150);
    }
    if (!isPhoto()) throw new Error('Open an individual photo in Google Photos first.');
    const source=location.href;
    // The Info button exposes date, description, location and camera/file details.
    const info=[...document.querySelectorAll('button,[role="button"]')].find(e=>/^(Info|Information|Open info|Show info|Photo details)(\b|$)/i.test(e.getAttribute('aria-label')||e.getAttribute('title')||'') && visible(e));
    let openedInfo=false;
    const panelAnchors='[aria-label^="Date taken"],textarea[aria-label="Description"],[aria-label="Edit location"]';
    const hasDetails=()=>[...document.querySelectorAll(`[role="complementary"],[aria-label="Info"],[aria-label="Information"],[aria-label="Details"],${panelAnchors}`)].some(e=>e.tagName!=='BUTTON' && e.getAttribute('role')!=='button' && visible(e));
    // A visible "Close info" means Google already has the panel open (it remembers); clicking
    // "Open info" then would close it. Only open it when it is really closed.
    const panelOpen=()=>[...document.querySelectorAll('button,[role="button"]')].some(e=>/^Close info$/i.test(e.getAttribute('aria-label')||'') && visible(e));
    if (info && !panelOpen() && info.getAttribute('aria-expanded')!=='true' && info.getAttribute('aria-pressed')!=='true' && !hasDetails()) {info.click();openedInfo=true;}
    // Wait for the Info panel's labelled fields to render (slower on a freshly opened photo).
    for(let n=0;n<(openedInfo||info?27:5) && !hasDetails();n++) await sleep(150);
    // Some photos (e.g. motion photos) ignore the first click; try the visible Info button once more.
    if (!hasDetails() && !panelOpen()) {
      const again=[...document.querySelectorAll('button,[role="button"]')].find(e=>/^(Info|Information|Open info|Show info|Photo details)(\b|$)/i.test(e.getAttribute('aria-label')||e.getAttribute('title')||'') && visible(e));
      if (again) { again.click(); for(let n=0;n<20 && !hasDetails();n++) await sleep(150); }
    }
    await sleep(250);
    const imageHost=/^https:\/\/(?:[^/]*\.googleusercontent\.com|[^/]*\.usercontent\.google\.com)\//;
    let best;
    for(let n=0;n<70;n++) { // full-size images can take several seconds on a fresh page
      // Google preloads neighbouring photos in hidden/aria-hidden slides; only the shown one counts.
      const images=[...document.querySelectorAll('img')].filter(e=>visible(e) && !e.closest?.('[aria-hidden="true"]') && e.naturalWidth>200 && imageHost.test(e.currentSrc||e.src));
      images.sort((a,b)=>{const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();return y.width*y.height-x.width*x.height;});
      if (images.length) {best=images[0];break;}
      await sleep(150);
    }
    if (!best) throw new Error('The full photo has not loaded, or Google Photos changed its layout. Wait for the image and try again.');
    const candidates=[...document.querySelectorAll('[role="complementary"],[aria-label="Info"],[aria-label="Information"],[aria-label="Details"]')].filter(e=>visible(e)&&e.tagName!=='BUTTON'&&e.getAttribute('role')!=='button');
    // Current layout has no landmark role: climb from a labelled field to the widest ancestor that is still panel-sized.
    const anchor=[...document.querySelectorAll(panelAnchors)].find(visible);
    let infoPanel=null;
    for(let e=anchor?.parentElement;e && e!==document.body && e.getBoundingClientRect().width<=520;e=e.parentElement) infoPanel=e;
    const pane=infoPanel||candidates.sort((a,b)=>(b.innerText||'').length-(a.innerText||'').length)[0];
    // Fallback is only the individual photo viewer, never the library feed.
    const text=(pane?.innerText||document.body.innerText||'').slice(0,12000);
    const lines=text.split('\n').map(x=>x.trim()).filter(Boolean);
    const labelled = labels => {
      for (const label of labels) {
        const element=[...document.querySelectorAll('[aria-label]')].find(e=>(e.getAttribute('aria-label')||'').toLowerCase()===label.toLowerCase() && visible(e) && !['BUTTON'].includes(e.tagName));
        if (element && (element.value || element.textContent)?.trim() && (element.value||element.textContent).trim().toLowerCase()!==label.toLowerCase()) return (element.value||element.textContent).trim().slice(0,1000);
        const index=lines.findIndex(line=>line.toLowerCase()===label.toLowerCase());
        if(index>=0 && lines[index+1] && !/^(Add|Edit|Info|Details|Back|Share|Delete|Download)\b/i.test(lines[index+1])) return lines[index+1].slice(0,1000);
      }
      return '';
    };
    // The viewer labels the shown image like "Photo – Landscape – 15 Oct 2026, 15:10:23": the only place with the year for recent photos.
    const alt=best.alt||best.getAttribute?.('aria-label')||thumbnailLabel;
    const datePattern=/\b(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day|sday|nesday|rsday|urday)?[,]?\s+)?(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b|\b\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{4}\b|\b(?:19|20)\d{2}-\d{2}-\d{2}\b/i;
    // Album entries show date ranges ("9 Jan 2018 – 15 Feb 2021") before the photo's own date, so
    // search the panel text only from its Details section on.
    const detailsText=lines.includes('Details')?lines.slice(lines.indexOf('Details')).join('\n'):text;
    const date=(alt.match(datePattern)||thumbnailLabel.match(datePattern)||detailsText.match(datePattern)||[])[0]||'';
    const fieldText=selector=>{const e=[...document.querySelectorAll(selector)].find(visible);const v=(e?.value??e?.innerText??'').trim();return v && !/^Add\b/i.test(v)?v.slice(0,1000):'';};
    // The location field can add lines such as "Estimated location" and "Learn more"; keep the place.
    const locationText=(fieldText('[aria-label="Edit location"]')||labelled(['Location','Place'])).split('\n')[0].trim();
    // GPS position, from the Info panel map's "Show location of photo on Google Maps" link
    // (".../maps?q=loc:41.8992,12.4768"). Google keeps hidden stale copies for other photos: only the
    // shown one counts. The map can render a moment after the place name.
    const mapLink=()=>[...document.querySelectorAll('a[href*="maps?q=loc:"]')].find(visible);
    for(let n=0;n<10 && locationText && !mapLink();n++) await sleep(150);
    const coordinates=((mapLink()?.getAttribute('href')||'').match(/[?&]q=loc:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/)||[]).slice(1,3).join(',');
    // Labelled Info fields look like "Camera name: Canon EOS 700D" / "Time taken: Sun, 11:35".
    const field=prefix=>{const e=[...document.querySelectorAll(`[aria-label^="${prefix}:"]`)].find(visible);return e?(e.getAttribute('aria-label')||'').slice(prefix.length+1).trim().slice(0,200):'';};
    // Sections of the panel text: People (names Google already knows), Albums, then Details.
    const section=(start,ends)=>{const i=lines.findIndex(l=>l===start);if(i<0)return [];const out=[];for(const l of lines.slice(i+1)){if(ends.includes(l))break;out.push(l);}return out;};
    const headings=['People','Albums','Details','Add a description','Other'];
    const people=section('People',headings).filter(l=>!/faces? available to add|^Add\b|^Edit\b/i.test(l));
    const albums=section('Albums',headings).filter(l=>!/\bitems?\b/i.test(l) && !/^(Shared|Add\b)/i.test(l));
    const metadata={date,location:locationText,description:fieldText('textarea[aria-label="Description"]')||labelled(['Description','Caption']),
      people:people.slice(0,10).join(', '),event:albums.slice(0,5).join(' · '),time:field('Time taken'),camera:field('Camera name'),
      alt,filename:field('Filename')||lines.find(x=>/\.(jpe?g|png|heic|webp)$/i.test(x))||'',coordinates,rawDetails:text};
    const imageUrl=best.currentSrc||best.src;
    if (location.href!==source) throw new Error('The photo changed during capture. Try again.');
    if (openedInfo) info.click();
    // Full-size photo URLs need the signed-in session, so download here in the Photos tab.
    // The bytes, not the cookies, go back to the extension.
    const response=await fetch(imageUrl,{credentials:'include',signal:AbortSignal.timeout(20000)});
    if (!response.ok) throw new Error('Could not download this photo. Reopen it in Google Photos and retry.');
    const blob=await response.blob();
    if (!/^image\//.test(blob.type)) throw new Error('Google Photos did not return an image. Reopen the photo and retry.');
    if (blob.size>25*1024*1024) throw new Error('Image is too large to relay.');
    // Store a JPEG of at most 1600px on the long edge, not the original.
    const bitmap=await createImageBitmap(blob);
    const scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height));
    const canvas=new OffscreenCanvas(Math.max(1,Math.round(bitmap.width*scale)),Math.max(1,Math.round(bitmap.height*scale)));
    canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close?.();
    const jpeg=await canvas.convertToBlob({type:'image/jpeg',quality:0.88});
    const bytes=new Uint8Array(await jpeg.arrayBuffer());let binary='';
    for(let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return {source,metadata,image:`data:image/jpeg;base64,${btoa(binary)}`};
  }
}

// Serialized like captureGooglePhoto and run on photos.google.com/places, in its own tab: the
// names of every place in the library. The list is virtualised (only what is on screen exists in
// the page), so it is read while scrolling through it.
export async function collectGooglePlaces() {
  try {
    const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    let scroller;
    for(let n=0;n<40 && !scroller;n++){
      scroller=[...document.querySelectorAll('*')].filter(e=>e.scrollHeight>e.clientHeight+50 && /(auto|scroll)/.test(getComputedStyle(e).overflowY) && e.getBoundingClientRect().width>0 && e.querySelector('a[href*="search/"]')).sort((a,b)=>b.scrollHeight-a.scrollHeight)[0];
      if(!scroller) await sleep(150);
    }
    if(!scroller) return {error:'The Google Photos Places page did not show any places.'};
    // Place cards link to a search ("./search/…") labelled with the place name; the sidebar's
    // Favourites and Videos searches are outside this scroller.
    const names=new Set();
    const grab=()=>{for(const a of scroller.querySelectorAll('a[href*="search/"]')){const name=(a.getAttribute('aria-label')||a.innerText||'').trim();if(name && name.length<=120) names.add(name);}};
    scroller.scrollTop=0; await sleep(500);
    for(let n=0;n<400;n++){grab();if(scroller.scrollTop+scroller.clientHeight>=scroller.scrollHeight-2)break;scroller.scrollTop+=Math.round(scroller.clientHeight*0.8);await sleep(300);}
    await sleep(400); grab();
    return {places:[...names]};
  } catch(error) { return {error:String(error?.message||error)}; }
}
