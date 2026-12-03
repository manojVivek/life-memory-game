// Serialized by lib/browser.js and evaluated inside the Google Photos tab of the server-controlled
// Chrome profile. It must stay self-contained: no imports or outer variables. It reads only what the
// page shows; Google cookies never leave the browser, only the resized image bytes and visible details.
export async function captureGooglePhoto(mode) {
  // Chrome drops exceptions thrown by injected functions, so return the reason for the relay to report.
  try { return await run(); } catch (error) { return {error:String(error?.message||error)}; }
  async function run() {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const visible = element => { const r=element.getBoundingClientRect(); return r.width>0 && r.height>0 && getComputedStyle(element).visibility!=='hidden' && getComputedStyle(element).display!=='none'; };
    const isPhoto = () => /\/photo\/[^/]+/.test(location.pathname);
    if (mode === 'random') {
      if (isPhoto()) {
        // Currently a link labelled "Back to photos and videos"; older layouts used a "Back" button.
        const back=[...document.querySelectorAll('a,button,[role="button"]')].find(e=>/^(Back|Go back|Back to\b.*)$/i.test(e.getAttribute('aria-label')||'') && visible(e));
        if (!back) throw new Error('Return to your Google Photos library or an album, then try Pick a photo.');
        back.click();
        for(let n=0;n<30 && isPhoto();n++) await sleep(150);
      }
      // Restrict selection to currently loaded, visible thumbnails. No claim to sample the whole library.
      // The grid renders a moment after returning from the viewer or opening the tab.
      let candidates=[];
      // Thumbnails are labelled "Photo – …" or "Video – …"; videos only give a poster frame, so skip them.
      const isVideo=e=>/^Video\b/i.test(e.getAttribute('aria-label')||'');
      for(let n=0;n<40 && !candidates.length;n++) {candidates=[...document.querySelectorAll('a[href*="/photo/"]')].filter(e=>visible(e)&&!isVideo(e));if(!candidates.length) await sleep(150);}
      if (!candidates.length) throw new Error('No photo thumbnails found. Open a library or album with visible photos, or open a photo and use Import open photo.');
      candidates[Math.floor(Math.random()*candidates.length)].click();
      for(let n=0;n<40 && !isPhoto();n++) await sleep(150);
    }
    if (!isPhoto()) throw new Error('Open an individual photo in Google Photos first.');
    const source=location.href;
    // The Info button exposes date, description, location and camera/file details.
    const info=[...document.querySelectorAll('button,[role="button"]')].find(e=>/^(Info|Information|Open info|Show info|Photo details)(\b|$)/i.test(e.getAttribute('aria-label')||e.getAttribute('title')||'') && visible(e));
    let openedInfo=false;
    const panelAnchors='[aria-label^="Date taken"],textarea[aria-label="Description"],[aria-label="Edit location"]';
    const hasDetails=()=>[...document.querySelectorAll(`[role="complementary"],[aria-label="Info"],[aria-label="Information"],[aria-label="Details"],${panelAnchors}`)].some(e=>e.tagName!=='BUTTON' && e.getAttribute('role')!=='button' && visible(e));
    if (info && info.getAttribute('aria-expanded')!=='true' && info.getAttribute('aria-pressed')!=='true' && !hasDetails()) {info.click();openedInfo=true;}
    // Wait for the Info panel's labelled fields to render (slower on a freshly opened photo).
    for(let n=0;n<(openedInfo||info?27:5) && !hasDetails();n++) await sleep(150);
    await sleep(250);
    const imageHost=/^https:\/\/(?:[^/]*\.googleusercontent\.com|[^/]*\.usercontent\.google\.com)\//;
    let best;
    for(let n=0;n<30;n++) {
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
    const alt=best.alt||best.getAttribute?.('aria-label')||'';
    const datePattern=/\b(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day|sday|nesday|rsday|urday)?[,]?\s+)?(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b|\b\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{4}\b|\b(?:19|20)\d{2}-\d{2}-\d{2}\b/i;
    const date=(alt.match(datePattern)||text.match(datePattern)||[])[0]||'';
    const fieldText=selector=>{const e=[...document.querySelectorAll(selector)].find(visible);const v=(e?.value??e?.innerText??'').trim();return v && !/^Add\b/i.test(v)?v.slice(0,1000):'';};
    const locationText=fieldText('[aria-label="Edit location"]')||labelled(['Location','Place']);
    const metadata={date,location:locationText,description:fieldText('textarea[aria-label="Description"]')||labelled(['Description','Caption']),alt,filename:lines.find(x=>/\.(jpe?g|png|heic|webp)$/i.test(x))||'',rawDetails:text};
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
