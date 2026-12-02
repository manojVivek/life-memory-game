// Runs in Chrome's isolated world. No Google tokens, internal APIs, or page scripts.
export async function captureGooglePhoto(mode) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const visible = element => { const r=element.getBoundingClientRect(); return r.width>0 && r.height>0 && getComputedStyle(element).visibility!=='hidden' && getComputedStyle(element).display!=='none'; };
  const isPhoto = () => /\/photo\/[^/]+/.test(location.pathname);
  if (mode === 'random') {
    if (isPhoto()) {
      const back=[...document.querySelectorAll('button,[role="button"]')].find(e=>/^(Back|Go back)$/i.test(e.getAttribute('aria-label')||'') && visible(e));
      if (!back) throw new Error('Return to your Google Photos library or an album, then try Pick a photo.');
      back.click();
      for(let n=0;n<30 && isPhoto();n++) await sleep(150);
    }
    // Restrict selection to currently loaded, visible thumbnails. No claim to sample the whole library.
    const candidates=[...document.querySelectorAll('a[href*="/photo/"]')].filter(visible);
    if (!candidates.length) throw new Error('No photo thumbnails found. Open a library or album with visible photos, or open a photo and use Import open photo.');
    candidates[Math.floor(Math.random()*candidates.length)].click();
    for(let n=0;n<40 && !isPhoto();n++) await sleep(150);
  }
  if (!isPhoto()) throw new Error('Open an individual photo in Google Photos first.');
  const source=location.href;
  // The Info button exposes date, description, location and camera/file details.
  const info=[...document.querySelectorAll('button,[role="button"]')].find(e=>/^(Info|Information|Open info|Show info|Photo details)(\b|$)/i.test(e.getAttribute('aria-label')||e.getAttribute('title')||'') && visible(e));
  let openedInfo=false;
  const hasDetails=()=>[...document.querySelectorAll('[role="complementary"],[aria-label="Info"],[aria-label="Information"],[aria-label="Details"]')].some(e=>e.tagName!=='BUTTON' && e.getAttribute('role')!=='button' && visible(e));
  if (info && info.getAttribute('aria-expanded')!=='true' && info.getAttribute('aria-pressed')!=='true' && !hasDetails()) {info.click();openedInfo=true;}
  await sleep(650);
  let best;
  for(let n=0;n<30;n++) {
    const images=[...document.querySelectorAll('img')].filter(e=>visible(e) && e.naturalWidth>200 && /^https:\/\/[^/]*googleusercontent\.com\//.test(e.currentSrc||e.src));
    images.sort((a,b)=>{const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();return y.width*y.height-x.width*x.height;});
    if (images.length) {best=images[0];break;}
    await sleep(150);
  }
  if (!best) throw new Error('The full photo has not loaded, or Google Photos changed its layout. Wait for the image and try again.');
  const candidates=[...document.querySelectorAll('[role="complementary"],[aria-label="Info"],[aria-label="Information"],[aria-label="Details"]')].filter(e=>visible(e)&&e.tagName!=='BUTTON'&&e.getAttribute('role')!=='button');
  const pane=candidates.sort((a,b)=>(b.innerText||'').length-(a.innerText||'').length)[0];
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
  const alt=best.alt||'';
  const datePattern=/\b(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day|sday|nesday|rsday|urday)?[,]?\s+)?(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b|\b\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{4}\b|\b(?:19|20)\d{2}-\d{2}-\d{2}\b/i;
  const date=(text.match(datePattern)||alt.match(datePattern)||[])[0]||'';
  const locationText=labelled(['Location','Place']);
  const metadata={date,location:locationText,description:labelled(['Description','Caption']),alt,filename:lines.find(x=>/\.(jpe?g|png|heic|webp)$/i.test(x))||'',rawDetails:text};
  const imageUrl=best.currentSrc||best.src;
  if (location.href!==source) throw new Error('The photo changed during capture. Try again.');
  if (openedInfo) info.click();
  return {source,imageUrl,metadata};
}
