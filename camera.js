const CameraScan = (() => {
  const normalise = value => value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');

  function readPrinting(text) {
    // Modern footer: a rarity letter, collector number, and set/language codes.
    const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
    for (let index = lines.length - 1; index > 0; index--) {
      const footer = lines[index].match(/^([a-z0-9]{3,6})\s*[•·★*+.:|-]?\s+(EN|FR|DE|IT|ES|PT|JA|KO|RU|ZHS|ZHT)\b/i);
      if (!footer) continue;
      const [, set, language] = footer;
      for (let previous = index - 1; previous >= Math.max(0, index - 3); previous--) {
        const line = lines[previous];
        const number = line.match(/^[CMRULPS]\s*([0-9]{3,5}[a-z]?)\b/i)
          || line.match(/^(\d{2,5}[a-z]?)\s*\/\s*\d{2,5}\b/i);
        if (number) return [set.toLowerCase(), number[1].replace(/^0+(?=\d)/, '').toLowerCase(), language.toLowerCase()];
      }
    }
    return null;
  }

  function matchesTitle(text, card) {
    const lines = text.split('\n').map(normalise).filter(Boolean);
    const names = [card.printed_name, card.name, ...((card.card_faces || []).flatMap(face => [face.printed_name, face.name]))];
    return names.filter(Boolean).some(name => {
      const title = normalise(name);
      return lines.some(line => line === title || (line.startsWith(title) && line.length - title.length <= 4));
    });
  }

  function distance(a, b) {
    return a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
  }

  function frameIsEmpty(current, baseline, width, height) {
    // Check every region so moving a card from the guide to the edge won't re-arm.
    for (let y = 0; y < height; y += 4) {
      for (let x = 0; x < width; x += 4) {
        let change = 0;
        for (let row = y; row < y + 4; row++) {
          for (let i = (row * width + x) * 3; i < (row * width + x + 4) * 3; i++) {
            change += Math.abs(current[i] - baseline[i]);
          }
        }
        if (change / 48 >= 18) return false;
      }
    }
    return true;
  }

  let loading;
  function loadOCR() {
    if (!loading) loading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js';
      script.onload = () => window.Tesseract ? resolve(window.Tesseract) : reject(Error('Scanner failed to load.'));
      script.onerror = () => reject(Error('Could not download the scanner. Check your connection.'));
      document.head.append(script);
    }).catch(error => { loading = null; throw error; });
    return loading;
  }

  return {readPrinting, matchesTitle, distance, frameIsEmpty, loadOCR};
})();

if (typeof module !== 'undefined') module.exports = CameraScan;

function scanCamera() {
  const locations = data.locations.filter(l => l.kind === 'bag' && count(l) < BAG_SIZE);
  modal('Scan cards', `
    <label for="scan-bag">Bag</label>
    <select id="scan-bag"><option value="new">New bag · ${esc(locationName())}</option>${locations.map(l => `<option value="${esc(l.id)}" ${l.id === active ? 'selected' : ''}>${esc(l.name)} · ${count(l)}/${BAG_SIZE}</option>`).join('')}</select>
    <div class="scan-settings">
      <label>Finish<select id="scan-finish"><option value="nonfoil">Nonfoil</option><option value="foil">Foil</option><option value="etched">Etched</option></select></label>
      <label>Condition<select id="scan-condition">${['near_mint','lightly_played','moderately_played','heavily_played','damaged'].map(condition => `<option value="${condition}">${condition.replaceAll('_',' ')}</option>`).join('')}</select></label>
    </div>
    <div id="scan-preview" class="scan-preview" hidden><video playsinline muted autoplay></video><div class="scan-guide" aria-hidden="true"></div></div>
    <p id="scan-status" role="status">Use a flat, plain background and keep your phone steady. Start with the guide empty.</p>
    <div class="toolbar"><button id="scan-start" class="primary">Start camera</button><button id="scan-ready" class="primary" hidden>Guide is empty</button><button id="scan-stop" hidden>Stop camera</button><button id="scan-undo" disabled>Undo last scan</button></div>
    <div id="scan-last" class="scan-last" aria-live="polite"></div>
    <details><summary>How scanning works</summary><p>Align the entire upright card with the guide, and hold it steady. After a scan, remove it completely before presenting the next card, even for duplicates. The scanner checks the printed name and footer. If it can't read both, use Voice / search entry to choose the printing manually. Set foil and condition yourself.</p></details>
  `);
  const dialog = $('#modal');
  dialog.classList.add('scan-dialog');
  const video = $('#scan-preview video'), guide = $('.scan-guide'), bag = $('#scan-bag');
  const start = $('#scan-start'), ready = $('#scan-ready'), stop = $('#scan-stop'), undo = $('#scan-undo');
  const finish = $('#scan-finish'), condition = $('#scan-condition'), status = $('#scan-status');
  const canvas = document.createElement('canvas'), sample = document.createElement('canvas');
  const ctx = canvas.getContext('2d'), sampler = sample.getContext('2d', {willReadFrequently:true});
  sample.width = 24; sample.height = 32;
  const history = [], cache = new Map();
  let stream, worker, timer, wakeLock, generation = 0, baseline, guideBaseline, locked, emptyFrames, evidence, busy = false;

  function halt() {
    generation++;
    clearTimeout(timer);
    stream?.getTracks().forEach(track => track.stop());
    worker?.terminate().catch(() => {});
    wakeLock?.release().catch(() => {});
    stream = worker = wakeLock = null;
    video.srcObject = null;
    baseline = evidence = null;
    locked = busy = false;
    $('#scan-preview').hidden = stop.hidden = ready.hidden = true;
    start.hidden = false;
    start.disabled = false;
    bag.disabled = false;
  }

  function crop() {
    const frame = video.getBoundingClientRect(), box = guide.getBoundingClientRect();
    const scale = Math.max(frame.width / video.videoWidth, frame.height / video.videoHeight);
    return [
      (box.left - frame.left + (video.videoWidth * scale - frame.width) / 2) / scale,
      (box.top - frame.top + (video.videoHeight * scale - frame.height) / 2) / scale,
      box.width / scale, box.height / scale
    ];
  }

  function fingerprint(rect) {
    sampler.drawImage(video, ...rect, 0, 0, sample.width, sample.height);
    const {data: pixels} = sampler.getImageData(0, 0, sample.width, sample.height);
    return pixels.filter((_, i) => i % 4 !== 3);
  }

  function fullFrame() {
    return fingerprint([0, 0, video.videoWidth, video.videoHeight]);
  }

  function textFrame([x, y, width, height]) {
    canvas.width = 960; canvas.height = 410;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(video, x + width * .07, y + height * .047, width * .85, height * .057, 0, 0, 960, 100);
    ctx.drawImage(video, x, y + height * .855, width, height * .145, 0, 205, 960, 200);
    return canvas;
  }

  async function lookup(printing) {
    const path = printing.map(encodeURIComponent).join('/');
    if (cache.has(path)) return cache.get(path);
    const response = await fetch('https://api.scryfall.com/cards/' + path, {signal:AbortSignal.timeout(8000)});
    if (response.status === 404) { cache.set(path, null); return null; }
    if (!response.ok) throw Error('Card lookup is temporarily unavailable. Hold the card to retry.');
    const card = await response.json();
    const paper = card.games?.includes('paper') ? card : null;
    cache.set(path, paper);
    return paper;
  }

  function showLast() {
    const entry = history.at(-1);
    undo.disabled = !entry;
    if (!entry) { $('#scan-last').textContent = ''; return; }
    const {card, location, image} = entry;
    $('#scan-last').innerHTML = `${image ? `<img src="${esc(image)}" alt="">` : ''}<div><strong>${esc(card.name)}</strong><br>${esc(card.setName)} · #${esc(card.number)} · ${esc(card.foil === 'normal' ? 'nonfoil' : card.foil)}<br>${esc(location.name)} · ${count(location)}/${BAG_SIZE}</div>`;
  }

  function save(card) {
    const selectedFinish = finish.value;
    if (!card.finishes.includes(selectedFinish)) {
      status.textContent = 'Select a finish available for this printing.';
      return;
    }
    const location = byId(bag.value) || createLocation(locationName(), 'bag');
    if (count(location) >= BAG_SIZE) { halt(); status.textContent = 'Bag is full. Choose another bag to continue.'; return; }
    if (bag.value === 'new') {
      bag.add(new Option(location.name, location.id));
      bag.value = location.id;
      bag.options[0].textContent = 'New bag · ' + locationName();
    }
    const entry = {id:card.id,name:card.name,set:card.set,setName:card.set_name,number:card.collector_number,
      foil:selectedFinish === 'nonfoil' ? 'normal' : selectedFinish,rarity:card.rarity,condition:condition.value,
      language:card.lang,quantity:1,price:'',currency:'CAD',misprint:'false',altered:'false',signed:'false'};
    location.cards = Core.add(location.cards, [entry]);
    const image = card.image_uris?.small || card.card_faces?.[0]?.image_uris?.small;
    history.push({card:entry,location,image:image?.startsWith('https://cards.scryfall.io/') ? image : ''});
    locked = true;
    evidence = null;
    view = 'storage'; active = location.id;
    persist();
    showLast();
    if (count(location) === BAG_SIZE) {
      halt();
      status.textContent = location.name + ' is full. Select a new bag and restart the camera.';
    } else status.textContent = 'Added ' + card.name + '. Remove the card completely to continue.';
  }

  function tick(token) {
    if (token !== generation) return;
    timer = setTimeout(() => scan(token), 250);
  }

  async function scan(token) {
    if (token !== generation) return;
    try {
      const rect = crop();
      if (locked) {
        if (!CameraScan.frameIsEmpty(fullFrame(), baseline, sample.width, sample.height)) emptyFrames = 0;
        else if (++emptyFrames >= 3) {
          locked = false;
          evidence = null;
          status.textContent = 'Ready. Show the next card.';
        }
        return;
      }
      emptyFrames = 0;
      if (CameraScan.distance(fingerprint(rect), guideBaseline) < 14) {
        evidence = null;
        return;
      }
      const {data: result} = await worker.recognize(textFrame(rect));
      if (token !== generation) return;
      const printing = CameraScan.readPrinting(result.text);
      const card = printing && await lookup(printing);
      if (token !== generation) return;
      if (!card || card.lang !== printing[2] || !CameraScan.matchesTitle(result.text, card)) {
        evidence = null;
        status.textContent = 'Hold the card steady and keep its name and bottom edge clear of glare.';
        return;
      }
      // Two independent frames must identify the same printing before anything is saved.
      if (evidence === card.id) save(card);
      else { evidence = card.id; status.textContent = 'Checking ' + card.name + '…'; }
    } catch (error) {
      if (token === generation) { evidence = null; status.textContent = error.message || 'Scan failed. Try again.'; }
    } finally {
      tick(token);
    }
  }

  start.onclick = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      status.textContent = 'The camera requires HTTPS and a browser with camera access.';
      return;
    }
    if (byId(bag.value) && count(byId(bag.value)) >= BAG_SIZE) {
      status.textContent = 'Choose a bag with space first.';
      return;
    }
    const token = ++generation;
    start.disabled = bag.disabled = true;
    status.textContent = 'Opening the rear camera…';
    try {
      const camera = await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1080}}});
      if (token !== generation) { camera.getTracks().forEach(track => track.stop()); return; }
      stream = camera;
      $('#scan-preview').hidden = false;
      video.srcObject = stream;
      await video.play();
      if (token !== generation) return;
      start.hidden = true;
      ready.hidden = stop.hidden = false;
      status.textContent = 'Clear the entire camera view, then tap Guide is empty.';
      navigator.wakeLock?.request('screen').then(lock => {
        if (token === generation) wakeLock = lock;
        else lock.release().catch(() => {});
      }).catch(() => {});
    } catch (error) {
      if (token !== generation) return;
      halt();
      status.textContent = 'Could not open the camera. Check this site’s camera permission and try again.';
    }
  };

  ready.onclick = async () => {
    if (busy) return;
    busy = true;
    ready.hidden = true;
    baseline = fullFrame();
    guideBaseline = fingerprint(crop());
    emptyFrames = 0;
    const token = generation;
    status.textContent = 'Loading card recognition…';
    try {
      const OCR = await CameraScan.loadOCR();
      if (token !== generation) return;
      const engine = await OCR.createWorker('eng', 1);
      if (token !== generation) { await engine.terminate(); return; }
      worker = engine;
      await worker.setParameters({tessedit_pageseg_mode:'11'});
      tick(token);
    } catch (error) {
      if (token !== generation) return;
      halt();
      status.textContent = error.message || 'Could not start recognition.';
    }
  };
  stop.onclick = () => { halt(); status.textContent = 'Camera stopped. Scanned cards are saved.'; };
  undo.onclick = () => {
    const {card,location} = history.pop();
    const index = location.cards.findIndex(item => Core.key(item) === Core.key(card));
    if (index >= 0 && --location.cards[index].quantity === 0) location.cards.splice(index, 1);
    persist();
    showLast();
    status.textContent = 'Removed ' + card.name + '. Clear the guide before scanning again.';
  };
  dialog.addEventListener('close', () => {
    halt();
    dialog.classList.remove('scan-dialog');
  }, {once:true});
}
