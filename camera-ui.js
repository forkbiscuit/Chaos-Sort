function scanCamera() {
  if (document.querySelector("#scan-screen")) return;
  const locations = data.locations.filter(
    (item) => item.kind === "bag" && count(item) < BAG_SIZE,
  );
  const trigger = document.activeElement;
  const screen = document.createElement("section");
  screen.id = "scan-screen";
  screen.className = "scan-screen";
  screen.setAttribute("aria-labelledby", "scan-title");
  screen.tabIndex = -1;
  screen.innerHTML = `
    <header class='scan-header'><h2 id='scan-title'>Scan cards</h2><span id='scan-count'></span><span class='scan-condition-chip' aria-label='Condition: Near Mint' title='All scanned cards are Near Mint'>NM</span><button id='scan-close' class='icon' aria-label='Close'>×</button></header>
    <div class='scan-topbar'><label class='scan-sr-only' for='scan-bag'>Bag</label><select id='scan-bag'><option value='new'>New bag · ${esc(locationName())}</option>${locations.map((item) => `<option value='${esc(item.id)}' ${item.id === active ? "selected" : ""}>${esc(item.name)}</option>`).join("")}</select></div>
    <div id='scan-preview' class='scan-preview'><video playsinline muted autoplay></video><div class='scan-guide' aria-hidden='true'></div><p id='scan-status' role='status'>Point at an upright card, then start.</p><div id='scan-notice' class='scan-notice' role='status' hidden></div>
    <div id='scan-last' class='scan-last' aria-live='polite' hidden></div>
    <div id='scan-unresolved' hidden><p id='scan-unresolved-name'></p><label for='scan-printing'>Choose printing</label><select id='scan-printing'></select><button id='scan-add-printing' class='primary'>Add this printing</button></div></div>
    <div class='scan-footer'><fieldset class='scan-finish'><legend class='scan-sr-only'>Next card finish</legend><div class='finish-toggle'>${[
      ["nonfoil", "Nonfoil"],
      ["foil", "Foil"],
    ]
      .map(
        ([value, label]) =>
          `<label><input type='radio' name='scan-finish' value='${value}' ${value === "nonfoil" ? "checked" : ""}><span>${label}</span></label>`,
      )
      .join("")}</div></fieldset>
    <div class='toolbar scan-controls'><button id='scan-start' class='primary'>Start camera</button><button id='scan-stop' hidden>Stop camera</button><button id='scan-resume' hidden>Card removed? Resume</button><button id='scan-undo' disabled>Undo last scan</button></div>
    <details class='scan-diagnostics'><summary>Recognition details</summary><p id='scan-reading' class='muted'>Waiting for a card.</p><pre id='scan-ocr' style='white-space:pre-wrap;font-size:12px'></pre></details></div>`;
  const background = [...document.body.children].filter((item) =>
    item.matches("main, aside"),
  );
  const priorInert = background.map((item) => item.inert);
  background.forEach((item) => (item.inert = true));
  document.body.classList.add("scanner-open");
  document.body.append(screen);
  const body = screen;
  const element = (id) => body.querySelector("#" + id);
  const video = body.querySelector("video"),
    bag = element("scan-bag"),
    status = element("scan-status");
  const start = element("scan-start"),
    stop = element("scan-stop"),
    resume = element("scan-resume");
  const notice = element("scan-notice"),
    undo = element("scan-undo"),
    last = element("scan-last");
  const unknown = element("scan-unresolved"),
    printing = element("scan-printing");
  const history = [],
    reader = ScanLookup.reader(ScanLookup.create(), CameraScan);
  let stream, worker, vision, wakeLock, audio, pollTimer, noticeTimer;
  let generation = 0,
    running = false,
    closed = false,
    busy = false;
  let gate = CameraScan.createScanGate(),
    scene = 0,
    current = null,
    job = null;
  let choices = null,
    pendingFinish = null,
    nextAttempt = 0,
    lastSave = 0;
  let stored = localStorage.getItem(STORAGE),
    dirty = false;
  const alive = (token) => !closed && token === generation;
  const settings = () => ({
    finish: body.querySelector("input[name=scan-finish]:checked").value,
    condition: "near_mint",
  });
  const jobAlive = (task) =>
    alive(task.generation) &&
    !task.abort.signal.aborted &&
    task.scene === scene &&
    current &&
    CameraScan.similarity(task.sample, current.sample) > 0.86 &&
    CameraScan.similarity(task.sceneView, vision?.sceneSample(video)) > 0.86;
  const say = (message, task) => {
    if (!closed && (!task || jobAlive(task))) status.textContent = message;
  };

  function updateCount() {
    for (const option of bag.options) {
      const location = byId(option.value);
      if (location)
        option.textContent = `${location.name} · ${count(location)}/${BAG_SIZE}`;
    }
    const total = count(byId(bag.value) || { cards: [] });
    element("scan-count").textContent = `${total} / ${BAG_SIZE}`;
    bag.options[0].textContent = "New bag · " + locationName();
  }

  function write(location, cards) {
    const baseline = stored || JSON.stringify({ locations: [], imports: [] });
    if (
      localStorage.getItem(STORAGE) !== stored ||
      JSON.stringify(data) !== baseline
    )
      throw Error(
        "Collection changed in another tab. Reload before continuing.",
      );
    const updated = { ...location, cards };
    const next = {
      ...data,
      locations: byId(location.id)
        ? data.locations.map((item) =>
            item.id === location.id ? updated : item,
          )
        : [...data.locations, updated],
    };
    const serialized = JSON.stringify(next);
    localStorage.setItem(STORAGE, serialized);
    stored = serialized;
    data = next;
    dirty = true;
    view = "storage";
    active = location.id;
    return updated;
  }

  function cancelReading() {
    job?.abort.abort();
    choices = pendingFinish = null;
    nextAttempt = 0;
    unknown.hidden = true;
  }

  function halt(message) {
    generation++;
    running = false;
    cancelReading();
    clearTimeout(pollTimer);
    job = null;
    busy = false;
    if (stream)
      for (const track of stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
    worker?.terminate().catch(() => {});
    vision?.dispose();
    wakeLock?.release().catch(() => {});
    stream = worker = vision = wakeLock = null;
    video.srcObject = null;
    current = null;
    scene++;
    gate.reset();
    start.hidden = false;
    start.disabled = false;
    stop.hidden = true;
    bag.disabled = false;
    resume.hidden = true;
    if (message) say(message);
  }

  function notify(card, location, milliseconds) {
    notice.textContent = `✓ Added ${card.name} · ${count(location)}/${BAG_SIZE}`;
    notice.dataset.durationMs = Math.round(milliseconds);
    notice.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      notice.hidden = true;
    }, 1500);
    element("scan-reading").textContent =
      `Saved ${card.set.toUpperCase()} #${card.number} · ${Math.round(milliseconds)} ms from stable card to save.`;
    try {
      navigator.vibrate?.(50);
    } catch {}
    try {
      if (audio?.state === "running") {
        const tone = audio.createOscillator(),
          gain = audio.createGain();
        tone.frequency.value = 1046;
        gain.gain.setValueAtTime(0.1, audio.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.12);
        tone.connect(gain);
        gain.connect(audio.destination);
        tone.start();
        tone.stop(audio.currentTime + 0.12);
      }
    } catch {}
  }

  function showLast() {
    const entry = history.at(-1);
    undo.disabled = !entry;
    last.hidden = !entry;
    if (!entry) {
      last.textContent = "";
      return;
    }
    const card = entry.item,
      location = byId(entry.location);
    last.innerHTML = `<div class='scan-thumbnail'><span>MTG</span>${entry.image ? `<img src='${esc(entry.image)}' alt='${esc(card.name)}'>` : ""}</div><div class='scan-last-copy'><strong>${esc(card.name)}</strong><small>${esc(card.setName)} · #${esc(card.number)} · ${esc(location.name)}</small></div><label class='scan-last-finish'><span>Last card</span><select aria-label='Last card finish'>${entry.finishes
      .filter((value) => value === "nonfoil" || value === "foil")
      .map(
        (value) =>
          `<option value='${value}' ${value === (card.foil === "normal" ? "nonfoil" : card.foil) ? "selected" : ""}>${value === "nonfoil" ? "Nonfoil" : "Foil"}</option>`,
      )
      .join("")}</select></label>`;
    const image = last.querySelector("img");
    if (image) image.onerror = () => image.remove();
    last.querySelector("select").onchange = (event) => {
      try {
        const location = byId(entry.location);
        const cards = location.cards
          .map((item) =>
            Core.key(item) === Core.key(entry.item)
              ? { ...item, quantity: item.quantity - 1 }
              : item,
          )
          .filter((item) => item.quantity > 0);
        const edited = {
          ...entry.item,
          foil:
            event.target.value === "nonfoil" ? "normal" : event.target.value,
        };
        write(location, Core.add(cards, [edited]));
        entry.item = edited;
        showLast();
        say("Last card finish corrected.");
      } catch (error) {
        halt(error.message);
        showLast();
      }
    };
  }

  function save(card, task, selected = task.settings) {
    if (!jobAlive(task) || gate.locked) return;
    if (!card.finishes.includes(selected.finish)) {
      if (
        !card.finishes.some((value) => value === "nonfoil" || value === "foil")
      ) {
        say(
          "This printing is etched-only. Remove it and scan another card.",
          task,
        );
        nextAttempt = performance.now() + 1500;
        return;
      }
      pendingFinish = { card, task };
      say(
        `${card.name} is available in ${card.finishes.join(" or ")}. Select that finish to add it.`,
        task,
      );
      return;
    }
    const location = byId(bag.value) || {
      id: uid(),
      name: locationName(),
      kind: "bag",
      cards: [],
    };
    if (count(location) >= BAG_SIZE) {
      halt("Bag is full. Choose another bag.");
      return;
    }
    const item = {
      id: card.id,
      name: card.name,
      set: card.set,
      setName: card.set_name,
      number: card.collector_number,
      foil: selected.finish === "nonfoil" ? "normal" : selected.finish,
      rarity: card.rarity,
      condition: selected.condition,
      language: card.lang,
      quantity: 1,
      price: "",
      currency: "CAD",
      misprint: "false",
      altered: "false",
      signed: "false",
    };
    let updated;
    try {
      updated = write(location, Core.add(location.cards, [item]));
    } catch (error) {
      halt(
        error.name === "QuotaExceededError"
          ? "Browser storage is full. Export a backup before continuing."
          : error.message,
      );
      return;
    }
    if (bag.value === "new") bag.add(new Option(updated.name, updated.id));
    bag.value = updated.id;
    const image =
      card.image_uris?.small || card.card_faces?.[0]?.image_uris?.small;
    history.push({
      item,
      location: updated.id,
      finishes: card.finishes,
      image: image?.startsWith("https://cards.scryfall.io/") ? image : "",
    });
    gate.lock();
    lastSave = performance.now();
    try {
      vision.remember();
    } catch {
      halt("Card saved. Tracking stopped; restart the camera to continue.");
      showLast();
      updateCount();
      notify(item, updated, performance.now() - task.started);
      return;
    }
    cancelReading();
    showLast();
    updateCount();
    notify(item, updated, performance.now() - task.started);
    if (count(updated) >= BAG_SIZE)
      halt(
        `${updated.name} is full at ${BAG_SIZE} cards. Choose another bag to continue.`,
      );
    else say(`Added ${item.name}. Remove it from view for the next card.`);
  }

  async function read(task) {
    busy = true;
    let watchdog;
    const engine = worker;
    const ocr = (image) =>
      Promise.race([
        engine.recognize(image),
        new Promise((_, reject) => {
          watchdog = setTimeout(
            () =>
              reject(
                Error("Text recognition stalled. Restart the camera to retry."),
              ),
            12000,
          );
        }),
      ]).finally(() => clearTimeout(watchdog));
    try {
      say("Reading card…", task);
      let text = (await ocr(CameraScan.prepareText(task.image))).data.text;
      if (!jobAlive(task)) return;
      let result = await reader.resolve(text, task.abort.signal, {
        deferOnMiss: true,
      });
      if (!jobAlive(task)) return;
      if (
        !result.card &&
        !CameraScan.readPrinting(text) &&
        task.image.height > 980
      ) {
        say("Reading the collector footer…", task);
        text +=
          "\n" +
          (await ocr(CameraScan.prepareText(task.image, undefined, true))).data
            .text;
        if (!jobAlive(task)) return;
        result = await reader.resolve(text, task.abort.signal, {
          exactOnly: true,
        });
        if (!jobAlive(task)) return;
      }
      if (!result.card) {
        say("Trying a full-card reading…", task);
        text += "\n" + (await ocr(task.image)).data.text;
        if (!jobAlive(task)) return;
        result = await reader.resolve(text, task.abort.signal);
      }
      if (!jobAlive(task)) return;
      element("scan-ocr").textContent = text.trim() || "No readable text.";
      const footer = CameraScan.readFooter(text);
      element("scan-reading").textContent =
        `Set ${footer.set || "unreadable"} · number ${footer.numbers.join(", ") || "unreadable"}`;
      if (result.card) {
        save(result.card, task);
        return;
      }
      if (result.name && result.choices.length) {
        choices = { task, cards: result.choices };
        element("scan-unresolved-name").textContent =
          result.name +
          " recognised. Choose its printing or hold the bottom edge clear.";
        printing.innerHTML = result.choices
          .map(
            (card, index) =>
              `<option value='${index}'>${esc(card.set_name)} #${esc(card.collector_number)} · ${esc(card.lang)}</option>`,
          )
          .join("");
        unknown.hidden = false;
        say(result.name + " recognised. Printing needs verification.", task);
        nextAttempt = performance.now() + 1500;
      } else {
        say(
          "Name unreadable. Hold the full card steady and avoid glare.",
          task,
        );
        nextAttempt = performance.now() + 600;
      }
    } catch (error) {
      if (error.message?.includes("recognition stalled")) {
        if (alive(task.generation)) halt(error.message);
        return;
      }
      if (!jobAlive(task) || error.name === "AbortError") return;
      say(error.message || "Could not read this card. Retrying…", task);
      nextAttempt = performance.now() + 1000;
    } finally {
      if (job === task) {
        job = null;
        busy = false;
      }
    }
  }

  function poll(token) {
    if (!alive(token) || !running) return;
    try {
      // During OCR, monitor the existing card region cheaply rather than
      // competing with the text worker by running full edge detection again.
      if (busy && job) {
        if (!jobAlive(job)) {
          scene++;
          cancelReading();
          current = null;
        }
        return;
      }
      const image = vision.capture(video),
        now = performance.now();
      if (gate.locked) {
        const visible = !!image || vision.hasTrackedCard();
        if (gate.observe(visible, now)) {
          resume.hidden = true;
          current = null;
          scene++;
          say("Ready for the next card.");
        } else {
          resume.hidden = now - lastSave < 1800;
          element("scan-reading").textContent = visible
            ? "Waiting for the saved card to leave the camera view."
            : "Card removed. Preparing next scan…";
        }
        return;
      }
      if (!image) {
        if (current) {
          scene++;
          cancelReading();
          current = null;
        }
        if (!busy) {
          say(
            history.length
              ? "Ready for the next card."
              : "Looking for a card. Keep its full border inside the camera view.",
          );
          element("scan-reading").textContent =
            "Camera is running. No complete card outline detected yet.";
        }
        return;
      }
      const sample = CameraScan.sampleCard(image);
      if (!current || CameraScan.similarity(sample, current.sample) < 0.86) {
        scene++;
        cancelReading();
        current = { sample, stable: 1, seen: now };
      } else {
        current.sample = sample;
        current.stable++;
      }
      if (busy || pendingFinish || now < nextAttempt || current.stable < 2)
        return;
      const snapshot = document.createElement("canvas");
      snapshot.width = image.width;
      snapshot.height = image.height;
      snapshot.getContext("2d").drawImage(image, 0, 0);
      const task = {
        generation: token,
        scene,
        sample,
        sceneView: vision.sceneSample(video),
        started: current.seen,
        image: snapshot,
        settings: settings(),
        abort: new AbortController(),
      };
      job = task;
      read(task);
    } catch (error) {
      halt(
        "Camera tracking failed. Restart the camera. " + (error.message || ""),
      );
    } finally {
      if (alive(token) && running)
        pollTimer = setTimeout(() => poll(token), 70);
    }
  }

  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      say("Camera access requires HTTPS and a supported browser.");
      return;
    }
    if (count(byId(bag.value) || { cards: [] }) >= BAG_SIZE) {
      say("Choose a bag with space.");
      return;
    }
    const token = ++generation;
    start.disabled = true;
    bag.disabled = true;
    stop.hidden = false;
    say("Opening camera…");
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (Audio && !audio) audio = new Audio();
      audio?.resume().catch(() => {});
      const camera = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      });
      if (!alive(token)) {
        camera.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = camera;
      video.muted = true;
      video.playsInline = true;
      element("scan-preview").hidden = false;
      video.srcObject = stream;
      for (const track of stream.getTracks())
        track.onended = () =>
          halt("Camera interrupted. Tap Start camera to resume.");
      let previewTimeout;
      await Promise.race([
        video.play(),
        new Promise((_, reject) => {
          previewTimeout = setTimeout(
            () =>
              reject(
                Error(
                  "Camera preview did not start. Tap Start camera to retry.",
                ),
              ),
            10000,
          );
        }),
      ]).finally(() => clearTimeout(previewTimeout));
      if (!alive(token)) return;
      const track = stream.getVideoTracks()[0];
      if (track.getCapabilities?.().focusMode?.includes("continuous"))
        track
          .applyConstraints({ advanced: [{ focusMode: "continuous" }] })
          .catch(() => {});
      start.hidden = true;
      say("Loading recognition…");
      const { cv, OCR } = await CardVision.load();
      if (!alive(token)) return;
      let expired = false,
        timeout;
      const loading = OCR.createWorker("eng", 1, {
        cacheMethod: "none",
        workerPath:
          "https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js",
        corePath: "https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0",
        langPath:
          "https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int",
        logger: (message) => {
          if (alive(token) && !running)
            say(
              "Preparing scanner… " + Math.round(message.progress * 100) + "%",
            );
        },
        errorHandler: () => {
          if (alive(token))
            halt("Text recognition failed. Tap Start camera to retry.");
        },
      });
      loading
        .then((engine) => {
          if (expired || !alive(token)) engine.terminate();
        })
        .catch(() => {});
      const engine = await Promise.race([
        loading,
        new Promise((_, reject) => {
          timeout = setTimeout(() => {
            expired = true;
            reject(
              Error("Recognition load timed out. Tap Start camera to retry."),
            );
          }, 45000);
        }),
      ]).finally(() => clearTimeout(timeout));
      if (!alive(token)) return;
      worker = engine;
      await worker.setParameters({ tessedit_pageseg_mode: "11" });
      vision = CardVision.create(cv);
      gate.reset();
      current = null;
      nextAttempt = 0;
      running = true;
      navigator.wakeLock
        ?.request("screen")
        .then((lock) => {
          if (alive(token)) wakeLock = lock;
          else lock.release().catch(() => {});
        })
        .catch(() => {});
      say("Ready. Show a card.");
      poll(token);
    } catch (error) {
      if (!alive(token)) return;
      halt(
        error?.name === "NotAllowedError"
          ? "Camera permission denied. Allow access for this site and restart."
          : error?.message || "Could not start. Tap Start camera to retry.",
      );
    }
  }

  start.onclick = startCamera;
  stop.onclick = () => halt("Camera stopped. Scanned cards are saved.");
  resume.onclick = () => {
    cancelReading();
    scene++;
    current = null;
    gate.reset();
    resume.hidden = true;
    say("Ready. Show the next card.");
  };
  undo.onclick = () => {
    const entry = history.at(-1);
    if (!entry) return;
    try {
      const location = byId(entry.location);
      const cards = location.cards
        .map((item) =>
          Core.key(item) === Core.key(entry.item)
            ? { ...item, quantity: item.quantity - 1 }
            : item,
        )
        .filter((item) => item.quantity > 0);
      write(location, cards);
      history.pop();
      notice.hidden = true;
      showLast();
      updateCount();
      say("Last scan removed. Remove the card before scanning again.");
    } catch (error) {
      halt(error.message);
    }
  };
  bag.onchange = updateCount;
  body.querySelectorAll("input[name=scan-finish]").forEach(
    (input) =>
      (input.onchange = () => {
        if (pendingFinish) {
          const pending = pendingFinish;
          pendingFinish = null;
          save(pending.card, pending.task, settings());
        }
      }),
  );
  printing.onfocus = () => {
    nextAttempt = Infinity;
  };
  element("scan-add-printing").onclick = () => {
    if (choices) save(choices.cards[Number(printing.value)], choices.task);
  };
  const visibility = () => {
    if (document.hidden && (running || start.disabled))
      halt(
        "Camera paused while this tab was hidden. Tap Start camera to resume.",
      );
  };
  document.addEventListener("visibilitychange", visibility);
  function closeScanner() {
    if (closed) return;
    closed = true;
    halt();
    clearTimeout(noticeTimer);
    document.removeEventListener("visibilitychange", visibility);
    document.removeEventListener("keydown", keyboard);
    window.removeEventListener("pagehide", closeScanner);
    audio?.close().catch(() => {});
    screen.remove();
    document.body.classList.remove("scanner-open");
    background.forEach((item, index) => (item.inert = priorInert[index]));
    if (dirty) render();
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    else
      document
        .querySelector('[data-action="camera"]')
        ?.focus({ preventScroll: true });
  }
  function keyboard(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeScanner();
    }
  }
  element("scan-close").onclick = closeScanner;
  document.addEventListener("keydown", keyboard);
  window.addEventListener("pagehide", closeScanner);
  updateCount();
  element("scan-close").focus({ preventScroll: true });
}
