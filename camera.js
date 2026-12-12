const CameraScan = (() => {
  const normalise = value => value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
  const collector = value => value.toLowerCase().replace(/^0+(?=\d)/, '');

  function readFooter(text) {
    const lines = text.toUpperCase().split('\n').map(line => line.trim()).filter(Boolean);
    const readings = [];
    let set = '', language = '', codeLine = -1;
    for (let i = 0; i < lines.length; i++) {
      const code = lines[i].match(/\b([A-Z0-9]{3,6})\s*[•·★*+#.:|—-]?\s*(EN|FR|DE|IT|ES|PT|JA|KO|RU|ZHS|ZHT)\b/);
      const split = lines[i].match(/^([A-Z0-9]{3,6})\s*[•·★*+#.:|—-]?$/);
      const next = lines[i + 1]?.match(/^(EN|FR|DE|IT|ES|PT|JA|KO|RU|ZHS|ZHT)\b/);
      if (code) { set = code[1].toLowerCase(); language = code[2].toLowerCase(); codeLine = i; }
      else if (split && next) { set = split[1].toLowerCase(); language = next[1].toLowerCase(); codeLine = i; }
      const number = lines[i].match(/^(?:[CMRULPST]\s*|[A-Z]{1,3}\s+)?([0-9OIL|]{2,5}[A-Z]?)\s*(?:\/\s*\d{2,5})?\b/);
      if (number && /\d/.test(number[1])) {
        const digits = number[1].replace(/O/g, '0').replace(/[IL|]/g, '1');
        if (!/^(19|20)\d{2}$/.test(digits)) readings.push({number:collector(digits),line:i});
      }
    }
    const nearby = codeLine < 0 ? readings : readings.filter(reading => reading.line <= codeLine && codeLine - reading.line <= 4);
    return { set, language, numbers: [...new Set(nearby.map(reading => reading.number))] };
  }

  function readPrinting(text) {
    const footer = readFooter(text);
    return footer.set && footer.numbers.length === 1 ? [footer.set, footer.numbers[0], footer.language || 'en'] : null;
  }

  function editDistance(a, b) {
    const costs = Array.from({length:b.length + 1}, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let previous = costs[0];
      costs[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const old = costs[j];
        costs[j] = Math.min(costs[j] + 1, costs[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
        previous = old;
      }
    }
    return costs[b.length];
  }

  function matchesTitle(text, card) {
    const lines = text.split('\n').map(normalise).filter(line => line.length >= 3);
    const names = [card.printed_name, card.name, ...(card.card_faces || []).flatMap(face => [face.printed_name, face.name])];
    return names.filter(Boolean).some(name => {
      const title = normalise(name);
      return lines.some(line => {
        if (line.startsWith(title) && line.length - title.length <= 5) return true;
        return title.length >= 7 && editDistance(line, title) <= Math.floor(title.length * .2);
      });
    });
  }

  function choosePrinting(text, printings) {
    const footer = readFooter(text);
    let candidates = printings.filter(card => !card.digital && card.games?.includes('paper'));
    if (footer.language) candidates = candidates.filter(card => card.lang === footer.language);
    if (footer.set) candidates = candidates.filter(card => card.set === footer.set);
    if (footer.numbers.length) {
      const exact = candidates.filter(card => footer.numbers.includes(collector(card.collector_number)));
      candidates = exact;
    }
    if (!footer.set && !footer.numbers.length && printings.length > 1) return null;
    return candidates.length === 1 ? candidates[0] : null;
  }

  function frameIsEmpty(current, baseline, width, height) {
    // Compensate for exposure changes, then check every part of the view.
    const shifts = [0, 0, 0];
    for (let i = 0; i < current.length; i++) shifts[i % 3] += current[i] - baseline[i];
    for (let channel = 0; channel < 3; channel++) shifts[channel] /= current.length / 3;
    for (let y = 0; y < height; y += 4) {
      for (let x = 0; x < width; x += 4) {
        let difference = 0;
        for (let row = y; row < Math.min(y + 4, height); row++) {
          for (let col = x; col < Math.min(x + 4, width); col++) {
            for (let channel = 0; channel < 3; channel++) {
              const i = (row * width + col) * 3 + channel;
              difference += Math.abs(current[i] - baseline[i] - shifts[channel]);
            }
          }
        }
        if (difference / 48 >= 20) return false;
      }
    }
    return true;
  }

  function prepareText(card, canvas = document.createElement('canvas')) {
    canvas.width = 1100;
    canvas.height = 520;
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(card, 45, 46, 610, 57, 0, 0, 1100, 145);
    // Isolate and enlarge the collector information. Copyright dates and rules
    // text otherwise get interleaved with the collector number by the OCR engine.
    context.drawImage(card, 15, 905, 330, 70, 0, 265, 1100, 230);
    return canvas;
  }

  function createScanGate(width, height) {
    let locked = false, background = null, previous = null, clearFrames = 0;
    const same = (a, b) => frameIsEmpty(a, b, width, height);

    function observe(cardDetected, frame, partiallyVisible = false) {
      if (!locked) {
        // Learn the background opportunistically. A first card can be read
        // immediately, even when it is already there as the camera opens.
        if (!cardDetected && !partiallyVisible && previous && same(frame, previous)) {
          if (++clearFrames >= 3) background = frame;
        } else clearFrames = 0;
        previous = frame;
        return true;
      }
      const empty = !cardDetected && (background ? same(frame, background) : !partiallyVisible);
      const stable = !previous || same(frame, previous);
      previous = frame;
      if (!empty || !stable) { clearFrames = 0; return false; }
      if (++clearFrames < 3) return false;
      locked = false;
      background = frame;
      clearFrames = 0;
      return true;
    }

    return {
      observe,
      lock() { locked = true; clearFrames = 0; previous = null; },
      get locked() { return locked; }
    };
  }

  return { readFooter, readPrinting, matchesTitle, choosePrinting, frameIsEmpty, prepareText, createScanGate };
})();

if (typeof module !== 'undefined') module.exports = CameraScan;

function scanCamera() {
  const locations = data.locations.filter(location => location.kind === 'bag' && count(location) < BAG_SIZE);
  modal('Scan cards', `
    <div class="scan-bag-row"><label for="scan-bag">Bag</label><span id="scan-count" class="muted">0 / ${BAG_SIZE}</span></div>
    <select id="scan-bag"><option value="new">New bag · ${esc(locationName())}</option>${locations.map(location => `<option value="${esc(location.id)}" ${location.id === active ? 'selected' : ''}>${esc(location.name)} · ${count(location)}/${BAG_SIZE}</option>`).join('')}</select>
    <div id="scan-preview" class="scan-preview" hidden>
      <video playsinline muted autoplay></video><div class="scan-guide" aria-hidden="true"></div>
      <div id="scan-notice" class="scan-notice" role="status" hidden></div>
    </div>
    <div class="scan-settings">
      <fieldset class="scan-finish"><legend>Finish</legend><div class="finish-toggle">${[['nonfoil','Nonfoil'],['foil','Foil'],['etched','Etched']].map(([value,label]) => `<label><input type="radio" name="scan-finish" value="${value}" ${value === 'nonfoil' ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div></fieldset>
      <label>Condition<select id="scan-condition">${['near_mint','lightly_played','moderately_played','heavily_played','damaged'].map(value => `<option value="${value}">${value.replaceAll('_',' ')}</option>`).join('')}</select></label>
    </div>
    <p id="scan-status" role="status">Point the camera at an upright card. Cards are added automatically.</p>
    <div class="toolbar"><button id="scan-start" class="primary">Start camera</button><button id="scan-stop" hidden>Stop camera</button><button id="scan-undo" disabled>Undo last scan</button></div>
    <div id="scan-last" class="scan-last" aria-live="polite"></div>
    <details><summary>Recognition details</summary><p id="scan-reading" class="muted">Waiting for a card.</p><pre id="scan-ocr" style="white-space:pre-wrap;font-size:12px"></pre></details>
    <div id="scan-unresolved" hidden><p id="scan-unresolved-name"></p><button id="scan-choose">Choose printing</button><div id="scan-printings" hidden><label for="scan-printing">Printing</label><select id="scan-printing"></select><button id="scan-add-printing" class="primary">Add this printing</button></div></div>
  `);

  const dialog = $('#modal');
  dialog.classList.add('scan-dialog');
  const video = $('#scan-preview video'), bag = $('#scan-bag'), status = $('#scan-status');
  const start = $('#scan-start'), stop = $('#scan-stop'), undo = $('#scan-undo');
  const notice = $('#scan-notice'), condition = $('#scan-condition');
  const sample = document.createElement('canvas');
  sample.width = 32; sample.height = 48;
  const sampler = sample.getContext('2d', {willReadFrequently:true});
  const textImage = document.createElement('canvas');
  textImage.width = 1100; textImage.height = 520;
  const history = [], cache = new Map();
  let stream, worker, vision, timer, noticeTimer, audio, wakeLock;
  let generation = 0, gate = CameraScan.createScanGate(sample.width, sample.height);
  let evidence = '', unresolved = null, scanning = false;
  let manualPrintings = [];
  const finish = () => $('input[name="scan-finish"]:checked').value;

  function updateCount() {
    const location = byId(bag.value);
    $('#scan-count').textContent = `${location ? count(location) : 0} / ${BAG_SIZE}`;
  }

  function halt() {
    generation++;
    scanning = false;
    clearTimeout(timer);
    stream?.getTracks().forEach(track => track.stop());
    worker?.terminate().catch(() => {});
    wakeLock?.release().catch(() => {});
    stream = worker = wakeLock = null;
    video.srcObject = null;
    start.hidden = false;
    start.disabled = false;
    stop.hidden = true;
    bag.disabled = false;
    gate = CameraScan.createScanGate(sample.width, sample.height);
    evidence = '';
    unresolved = null;
    manualPrintings = [];
    $('#scan-unresolved').hidden = true;
    $('#scan-printings').hidden = true;
  }

  function fingerprint() {
    sampler.drawImage(video, 0, 0, sample.width, sample.height);
    const pixels = sampler.getImageData(0, 0, sample.width, sample.height).data;
    return pixels.filter((_, i) => i % 4 !== 3);
  }

  async function getCard(url) {
    if (cache.has(url)) return cache.get(url);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(url, {signal:controller.signal});
      if (response.status === 404) { cache.set(url, null); return null; }
      if (!response.ok) throw Error('Card lookup is unavailable. Hold the card to retry.');
      const result = await response.json();
      cache.set(url, result);
      return result;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function printingsFor(card) {
    let url = card.prints_search_uri;
    const printings = [];
    while (url) {
      if (new URL(url).origin !== 'https://api.scryfall.com') throw Error('Could not load the card printings.');
      const response = await getCard(url);
      if (!response) break;
      printings.push(...response.data.filter(printing => !printing.digital && printing.games.includes('paper')));
      url = response.has_more ? response.next_page : null;
    }
    return printings;
  }

  async function recognise(text, token) {
    const printing = CameraScan.readPrinting(text);
    if (printing) {
      const card = await getCard('https://api.scryfall.com/cards/' + printing.map(encodeURIComponent).join('/'));
      if (token !== generation) return null;
      if (card?.games.includes('paper') && CameraScan.matchesTitle(text, card)) return card;
    }
    const names = text.split('\n').map(line => line.trim()).filter(line => /[a-z]{3}/i.test(line) && line.length >= 5 && line.length < 70).slice(0, 2);
    for (const name of names) {
      const card = await getCard('https://api.scryfall.com/cards/named?fuzzy=' + encodeURIComponent(name));
      if (token !== generation) return null;
      if (!card || !CameraScan.matchesTitle(text, card)) continue;
      const printings = await printingsFor(card);
      if (token !== generation) return null;
      const match = CameraScan.choosePrinting(text, printings);
      if (match) return match;
      unresolved = {card, printings};
      $('#scan-unresolved-name').textContent = card.name + ' recognised. Hold the bottom edge in focus to identify the printing.';
      $('#scan-unresolved').hidden = false;
      status.textContent = card.name + ' recognised. Reading the printing…';
      return null;
    }
    return null;
  }

  function notify(card, location) {
    notice.textContent = `✓ Added ${card.name} · ${count(location)}/${BAG_SIZE}`;
    notice.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice.hidden = true; }, 2500);
    try { navigator.vibrate?.(70); } catch {}
    try {
      if (audio?.state === 'running') {
        const tone = audio.createOscillator(), gain = audio.createGain();
        tone.type = 'sine';
        tone.frequency.setValueAtTime(880, audio.currentTime);
        tone.frequency.setValueAtTime(1175, audio.currentTime + .08);
        gain.gain.setValueAtTime(.12, audio.currentTime);
        gain.gain.exponentialRampToValueAtTime(.001, audio.currentTime + .2);
        tone.connect(gain); gain.connect(audio.destination);
        tone.start(); tone.stop(audio.currentTime + .2);
      }
    } catch {}
  }

  function showLast() {
    const entry = history.at(-1);
    undo.disabled = !entry;
    if (!entry) { $('#scan-last').textContent = ''; return; }
    const {card, location, image} = entry;
    $('#scan-last').innerHTML = `${image ? `<img src="${esc(image)}" alt="${esc(card.name)}">` : ''}<div><strong>${esc(card.name)}</strong><br>${esc(card.setName)} · #${esc(card.number)}<br>${esc(card.foil === 'normal' ? 'Nonfoil' : card.foil)} · ${esc(location.name)}</div>`;
  }

  function save(card) {
    if (gate.locked) return;
    const selectedFinish = finish();
    if (!card.finishes.includes(selectedFinish)) {
      status.textContent = `${card.name} is available in ${card.finishes.join(' or ')}. Change the finish toggle to continue.`;
      return;
    }
    const existing = byId(bag.value);
    const location = existing || {id:uid(),name:locationName(),kind:'bag',cards:[]};
    if (count(location) >= BAG_SIZE) { halt(); status.textContent = 'Bag is full. Choose another bag to continue.'; return; }
    const cardEntry = {id:card.id,name:card.name,set:card.set,setName:card.set_name,number:card.collector_number,
      foil:selectedFinish === 'nonfoil' ? 'normal' : selectedFinish,rarity:card.rarity,condition:condition.value,
      language:card.lang,quantity:1,price:'',currency:'CAD',misprint:'false',altered:'false',signed:'false'};
    const previousCards = location.cards;
    location.cards = Core.add(location.cards, [cardEntry]);
    if (!existing) data.locations.push(location);
    try {
      view = 'storage'; active = location.id;
      persist();
    } catch {
      location.cards = previousCards;
      if (!existing) data.locations.splice(data.locations.indexOf(location), 1);
      halt();
      status.textContent = 'Could not save this card. Check that browser storage is available, then try again.';
      return;
    }
    if (!existing) bag.add(new Option(location.name, location.id));
    bag.value = location.id;
    bag.options[0].textContent = 'New bag · ' + locationName();
    const image = card.image_uris?.small || card.card_faces?.[0]?.image_uris?.small;
    history.push({card:cardEntry,location,image:image?.startsWith('https://cards.scryfall.io/') ? image : ''});
    gate.lock();
    evidence = '';
    $('#scan-unresolved').hidden = true;
    unresolved = null;
    manualPrintings = [];
    $('#scan-printings').hidden = true;
    showLast(); updateCount(); notify(card, location);
    if (count(location) === BAG_SIZE) {
      halt();
      status.textContent = `${location.name} is full at ${BAG_SIZE} cards. Choose another bag to continue.`;
    } else status.textContent = `Added ${card.name}. Remove the card fully from view for the next scan.`;
  }

  async function scan(token) {
    if (token !== generation) return;
    try {
      const cardImage = vision.capture(video);
      const frame = fingerprint();
      const wasLocked = gate.locked;
      if (!gate.observe(!!cardImage, frame, vision.cardPresent)) return;
      if (wasLocked) evidence = '';
      if (!cardImage) {
        evidence = '';
        unresolved = null;
        manualPrintings = [];
        $('#scan-printings').hidden = true;
        $('#scan-unresolved').hidden = true;
        status.textContent = wasLocked ? 'Ready for the next card.' : 'Show the whole card upright, including all four corners.';
        return;
      }
      if (manualPrintings.length) return;
      status.textContent = 'Reading card…';
      const {data: result} = await worker.recognize(CameraScan.prepareText(cardImage, textImage));
      if (token !== generation) return;
      unresolved = null;
      $('#scan-unresolved').hidden = true;
      let text = result.text;
      let card = await recognise(text, token);
      if (token !== generation) return;
      if (!card && !unresolved) {
        // Try the entire rectified card when a tight title crop misses letters.
        status.textContent = 'Trying a full-card reading…';
        const alternate = await worker.recognize(cardImage);
        if (token !== generation) return;
        text = alternate.data.text + '\n' + result.text;
        card = await recognise(text, token);
      }
      if (token !== generation) return;
      $('#scan-ocr').textContent = text.trim() || 'No readable text detected.';
      const footer = CameraScan.readFooter(text);
      $('#scan-reading').textContent = `Card detected. Set: ${footer.set || 'unreadable'}. Number: ${footer.numbers.join(', ') || 'unreadable'}.`;
      if (!card) {
        evidence = '';
        if (!unresolved) status.textContent = 'Card detected, but its name is unreadable. Hold steady and reduce glare. Recognition details show the text read.';
        return;
      }
      if (evidence === card.id) save(card);
      else { evidence = card.id; status.textContent = 'Checking ' + card.name + '…'; }
    } catch (error) {
      if (token === generation) { evidence = ''; status.textContent = error?.message || 'Scan failed. Hold the card to retry.'; }
    } finally {
      if (token === generation) timer = setTimeout(() => scan(token), 180);
    }
  }

  start.onclick = async () => {
    if (!navigator.mediaDevices?.getUserMedia) { status.textContent = 'Open the app in a browser with camera access over HTTPS.'; return; }
    if (byId(bag.value) && count(byId(bag.value)) >= BAG_SIZE) { status.textContent = 'Choose a bag with space first.'; return; }
    const token = ++generation;
    start.disabled = bag.disabled = true;
    stop.hidden = false;
    status.textContent = 'Opening camera…';
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (Audio && !audio) audio = new Audio();
      audio?.resume().catch(() => {});
      const camera = await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1080}}});
      if (token !== generation) { camera.getTracks().forEach(track => track.stop()); return; }
      stream = camera;
      $('#scan-preview').hidden = false;
      video.srcObject = stream;
      await video.play();
      if (token !== generation) return;
      const track = stream.getVideoTracks()[0];
      if (track.getCapabilities?.().focusMode?.includes('continuous')) track.applyConstraints({advanced:[{focusMode:'continuous'}]}).catch(() => {});
      start.hidden = true;
      status.textContent = 'Downloading card recognition…';
      const {cv, OCR} = await CardVision.load();
      if (token !== generation) return;
      const loading = OCR.createWorker('eng', 1, {
        cacheMethod:'none',
        workerPath:'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js',
        corePath:'https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0',
        langPath:'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int',
        logger:message => {
          if (token === generation && !scanning) status.textContent = `Preparing scanner… ${Math.round(message.progress * 100)}%`;
        }
      });
      let loadTimeout;
      let expired = false;
      loading.then(engine => { if (expired || token !== generation) engine.terminate(); }).catch(() => {});
      const engine = await Promise.race([loading, new Promise((_, reject) => {
        loadTimeout = setTimeout(() => { expired = true; reject(Error('Recognition took too long to load. Check your connection and try again.')); }, 60000);
      })]).finally(() => clearTimeout(loadTimeout));
      if (token !== generation) return;
      worker = engine;
      await worker.setParameters({tessedit_pageseg_mode:'11'});
      vision = CardVision.create(cv);
      scanning = true;
      status.textContent = 'Ready. Hold a card upright in view.';
      navigator.wakeLock?.request('screen').then(lock => {
        if (token === generation) wakeLock = lock;
        else lock.release().catch(() => {});
      }).catch(() => {});
      scan(token);
    } catch (error) {
      if (token !== generation) return;
      halt();
      status.textContent = error?.name === 'NotAllowedError' ? 'Allow camera access for this site, then tap Start camera.' : error?.message || 'Could not start recognition. Check your connection and try again.';
    }
  };

  stop.onclick = () => { halt(); status.textContent = 'Camera stopped. Your scanned cards are saved.'; };
  bag.onchange = updateCount;
  document.querySelectorAll('input[name="scan-finish"]').forEach(input => input.onchange = () => { evidence = ''; });
  undo.onclick = () => {
    const entry = history.at(-1);
    if (!entry) return;
    const previousCards = entry.location.cards;
    entry.location.cards = entry.location.cards.map(card => Core.key(card) === Core.key(entry.card) ? {...card,quantity:card.quantity - 1} : card).filter(card => card.quantity > 0);
    try { persist(); }
    catch { entry.location.cards = previousCards; status.textContent = 'Could not save the undo. Try again.'; return; }
    history.pop();
    notice.hidden = true;
    showLast(); updateCount();
    status.textContent = 'Removed ' + entry.card.name + '. Clear the camera view before scanning again.';
  };
  $('#scan-choose').onclick = () => {
    if (!unresolved) return;
    manualPrintings = unresolved.printings;
    $('#scan-printing').innerHTML = manualPrintings.map((card, index) => `<option value="${index}">${esc(card.set_name)} #${esc(card.collector_number)}</option>`).join('');
    $('#scan-printings').hidden = false;
  };
  $('#scan-add-printing').onclick = () => {
    const card = manualPrintings[Number($('#scan-printing').value)];
    if (card && scanning && !gate.locked) save(card);
  };
  dialog.addEventListener('close', () => {
    halt();
    clearTimeout(noticeTimer);
    audio?.close().catch(() => {});
    dialog.classList.remove('scan-dialog');
  }, {once:true});
  updateCount();
}
