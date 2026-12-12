function voice() {
  // Entries remain a temporary draft until the user verifies every physical card.
  const entries = [];
  let recognition = null,
    listening = false,
    closed = false,
    busy = false,
    review = false;
  const conditions = [
    "near_mint",
    "lightly_played",
    "moderately_played",
    "heavily_played",
    "damaged",
  ];
  const api = ScanLookup.create(),
    requests = new Set();
  const status = (s) => {
    if (!closed && dialog.open && entryRoot.isConnected)
      $("#voice-status").textContent = s;
  };
  const img = (c) => {
    const raw = c?.image_uris?.normal || c?.card_faces?.[0]?.image_uris?.normal;
    try {
      const u = new URL(raw);
      return u.protocol === "https:" && u.hostname === "cards.scryfall.io"
        ? u.href
        : "";
    } catch {
      return "";
    }
  };
  modal(
    "Voice sorting",
    `<p>Read card names one at a time, pausing between cards. You can also paste or type a list. Nothing is added until you verify the batch.</p><label for="voice-target">Storage location</label><select id="voice-target"><option value="new">New bag · ${esc(locationName())}</option>${options(active || "")}</select><div id="capture-controls"><label for="card-name">Card names</label><textarea id="card-name" rows="3" placeholder="Sol Ring&#10;Arcane Signet&#10;1 Forest"></textarea><div class="toolbar"><button id="listen">🎙 Start listening</button><button id="queue-names">Add names</button></div></div><div id="voice-status" class="muted" role="status"></div><div id="voice-tally" class="notice">0 cards captured</div><div id="voice-entries" class="stack"></div><div class="actions"><button id="continue-capture" hidden>＋ Capture more</button><button id="review-voice" class="primary" disabled>Review batch →</button><label id="verification-label" hidden><input type="checkbox" id="verified"> I've checked these cards and printings against the physical batch.</label><button id="commit-voice" class="primary" hidden disabled>Confirm and add</button></div>`,
  );
  const dialog = $("#modal"),
    entryRoot = $("#voice-entries");
  dialog.classList.add("voice-dialog");
  onModalExit(() => {
    closed = true;
    listening = false;
    try {
      recognition?.abort();
    } catch {}
    requests.forEach((request) => request.abort());
    dialog.classList.remove("voice-dialog");
  });
  function stop() {
    listening = false;
    try {
      recognition?.stop();
    } catch {}
    $("#listen").textContent = "🎙 Start listening";
  }
  function selected(e) {
    return e.printings?.[e.selected || 0];
  }
  function countDraft() {
    return entries.reduce(
      (n, e) =>
        n +
        (Number.isSafeInteger(e.quantity) && e.quantity > 0 ? e.quantity : 0),
      0,
    );
  }
  function refresh() {
    if (closed || !dialog.open || !entryRoot.isConnected) return;
    const l = byId($("#voice-target").value),
      room = l ? Math.max(0, capacity(l) - count(l)) : BAG_SIZE,
      n = countDraft(),
      unresolved = entries.filter((e) => !selected(e)).length;
    $("#voice-tally").textContent =
      `${n} cards captured · ${unresolved} awaiting verification${Number.isFinite(room) ? ` · ${room} spaces available` : ""}`;
    $("#review-voice").disabled =
      (!entries.length && !$("#card-name").value.trim()) || busy;
    $("#commit-voice").disabled =
      busy ||
      !entries.length ||
      unresolved > 0 ||
      n > room ||
      entries.some(
        (e) => !Number.isSafeInteger(e.quantity) || e.quantity < 1,
      ) ||
      !$("#verified").checked;
  }
  function renderEntries() {
    if (closed || !dialog.open || !entryRoot.isConnected) return;
    const focused = document.activeElement,
      field = ["voiceName", "voiceQty"].find(
        (key) => focused?.dataset?.[key] !== undefined,
      );
    const focusedEntry = field ? entries[Number(focused.dataset[field])] : null;
    const selection =
      field === "voiceName"
        ? [focused.selectionStart, focused.selectionEnd]
        : null;
    $("#voice-entries").innerHTML = entries
      .map((e, i) => {
        const c = selected(e),
          art = img(c);
        return `<article class="voice-entry" data-voice-entry="${i}"><div class="voice-art">${art ? `<img src="${esc(art)}" alt="${esc(c.name)} card artwork" loading="lazy">` : "<span>✦</span>"}</div><div class="voice-fields"><div class="voice-row"><span class="badge">${String(i + 1).padStart(2, "0")}</span><strong>${esc(c?.name || e.name)}</strong><button class="icon" data-voice-remove="${i}" aria-label="Remove ${esc(e.name)}">×</button></div><small class="muted">Heard: ${esc(e.name)}</small>${c ? `<p class="voice-set">${esc(c.set_name)} · #${esc(c.collector_number)}</p>${review ? `<label>Printing<select data-voice-print="${i}">${e.printings.map((p, j) => `<option value="${j}" ${j === e.selected ? "selected" : ""}>${esc(p.set_name)} #${esc(p.collector_number)} (${esc(p.lang)})</option>`).join("")}</select></label><div class="voice-row"><label>Finish<select data-voice-finish="${i}">${c.finishes.map((f) => `<option ${f === e.finish ? "selected" : ""}>${esc(f)}</option>`).join("")}</select></label><label>Quantity<input data-voice-qty="${i}" type="number" min="1" value="${esc(e.quantityDraft ?? e.quantity)}"></label></div><label>Condition<select data-voice-condition="${i}">${conditions.map((x) => `<option value="${x}" ${x === e.condition ? "selected" : ""}>${esc(x.replaceAll("_", " "))}</option>`).join("")}</select></label>` : ""}` : `<p class="danger">${esc(e.error || "Finding card…")}</p><div class="toolbar"><input aria-label="Correct card name" data-voice-name="${i}" value="${esc(e.correction ?? e.name)}"><button data-voice-retry="${i}">Retry</button></div>`}</div></article>`;
      })
      .join("");
    refresh();
    $("#voice-entries")
      .querySelectorAll("img")
      .forEach((image) => {
        image.onerror = () =>
          image.replaceWith(document.createTextNode("Artwork unavailable"));
      });
    const index = entries.indexOf(focusedEntry);
    if (field && index >= 0) {
      const input = $(
        `[data-${field === "voiceName" ? "voice-name" : "voice-qty"}="${index}"]`,
      );
      input?.focus({ preventScroll: true });
      if (input && selection) input.setSelectionRange(...selection);
    }
  }
  async function fetchCard(url, signal) {
    const result = await api.get(String(url), signal);
    if (!result) throw Error("No card matched. Correct the name and retry.");
    return result;
  }
  async function resolve(e, request, name) {
    const alive = () =>
      !closed &&
      dialog.open &&
      entryRoot.isConnected &&
      entries.includes(e) &&
      e.request === request &&
      !request.signal.aborted;
    if (!alive()) return;
    e.error = "";
    e.printings = null;
    renderEntries();
    try {
      const card = await fetchCard(
        "https://api.scryfall.com/cards/named?fuzzy=" +
          encodeURIComponent(name),
        request.signal,
      );
      if (!alive()) return;
      let url = card.prints_search_uri,
        prints = [];
      const visited = new Set();
      while (url) {
        if (visited.has(url)) {
          api.invalidate(url);
          throw Error(
            "Card service returned a repeated page. Retry this card.",
          );
        }
        visited.add(url);
        const p = await fetchCard(url, request.signal);
        prints.push(
          ...p.data.filter((c) => !c.digital && c.games?.includes("paper")),
        );
        url = p.has_more ? p.next_page : null;
        if (!alive()) return;
      }
      if (!prints.length) throw Error("No paper printings found.");
      e.printings = prints;
      e.selected = Math.max(
        0,
        prints.findIndex((p) => p.id === card.id),
      );
      const c = selected(e);
      e.finish = c.finishes.includes("nonfoil") ? "nonfoil" : c.finishes[0];
      $("#verified").checked = false;
    } catch (err) {
      if (!alive() || err.name === "AbortError") return;
      e.error = err.message;
    }
    renderEntries();
  }
  let queue = Promise.resolve(),
    pending = 0;
  function schedule(e) {
    e.request?.abort();
    const request = new AbortController(),
      name = e.name;
    e.request = request;
    requests.add(request);
    $("#verified").checked = false;
    pending++;
    busy = true;
    refresh();
    queue = queue
      .then(() => (closed ? undefined : resolve(e, request, name)))
      .catch((error) => status(error.message))
      .finally(() => {
        requests.delete(request);
        pending--;
        busy = pending > 0;
        refresh();
      });
  }
  function capture(text) {
    for (const part of text.split(/[\n;]+/)) {
      const value = part.trim();
      if (!value) continue;
      const match = value.match(/^(\d+)\s*x?\s+(.+)$/i);
      const name = match ? match[2] : value,
        quantity = match ? Number(match[1]) : 1;
      if (!Number.isSafeInteger(quantity) || quantity < 1) {
        status("Enter a valid quantity.");
        continue;
      }
      const e = { name, quantity, condition: "near_mint", selected: 0 };
      entries.push(e);
      schedule(e);
    }
    $("#verified").checked = false;
    renderEntries();
  }
  $("#queue-names").onclick = () => {
    capture($("#card-name").value);
    $("#card-name").value = "";
  };
  $("#card-name").oninput = refresh;
  $("#listen").onclick = () => {
    if (listening) {
      stop();
      return;
    }
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Speech) {
      status(
        "Speech recognition is unavailable in this browser. Type or paste the cards instead.",
      );
      return;
    }
    recognition = new Speech();
    recognition.lang = "en-US";
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.onresult = (e) => {
      if (closed || review) return;
      for (let i = e.resultIndex; i < e.results.length; i++)
        if (e.results[i].isFinal) capture(e.results[i][0].transcript);
    };
    recognition.onerror = (e) => {
      status("Microphone: " + e.error);
      if (!closed) {
        listening = false;
        $("#listen").textContent = "🎙 Start listening";
      }
    };
    recognition.onend = () => {
      if (closed || !listening) return;
      try {
        recognition.start();
      } catch {
        listening = false;
        $("#listen").textContent = "🎙 Start listening";
      }
    };
    try {
      recognition.start();
      listening = true;
      $("#listen").textContent = "■ Stop listening";
      status("Listening… pause between each card name.");
    } catch (e) {
      status(e.message);
    }
  };
  $("#review-voice").onclick = () => {
    if ($("#card-name").value.trim()) capture($("#card-name").value);
    $("#card-name").value = "";
    stop();
    review = true;
    $("#capture-controls").hidden = true;
    $("#review-voice").hidden = true;
    $("#continue-capture").hidden = false;
    $("#verification-label").hidden = false;
    $("#commit-voice").hidden = false;
    status(
      "Compare each image to the physical card. Choose the correct printing and finish before confirming.",
    );
    renderEntries();
  };
  $("#continue-capture").onclick = () => {
    review = false;
    $("#capture-controls").hidden = false;
    $("#review-voice").hidden = false;
    $("#continue-capture").hidden = true;
    $("#verification-label").hidden = true;
    $("#commit-voice").hidden = true;
    $("#verified").checked = false;
    renderEntries();
  };
  $("#voice-entries").onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.voiceRemove !== undefined) {
      entries[Number(b.dataset.voiceRemove)]?.request?.abort();
      entries.splice(Number(b.dataset.voiceRemove), 1);
      $("#verified").checked = false;
      renderEntries();
    }
    if (b.dataset.voiceRetry !== undefined) {
      const i = Number(b.dataset.voiceRetry),
        entry = entries[i];
      entry.name = $(`[data-voice-name="${i}"]`).value.trim();
      delete entry.correction;
      if (entry.name) schedule(entry);
    }
  };
  $("#voice-entries").oninput = (event) => {
    if (event.target.dataset.voiceName !== undefined)
      entries[Number(event.target.dataset.voiceName)].correction =
        event.target.value;
    if (event.target.dataset.voiceQty !== undefined) {
      const entry = entries[Number(event.target.dataset.voiceQty)];
      entry.quantityDraft = event.target.value;
      entry.quantity = Number(event.target.value);
      $("#verified").checked = false;
      refresh();
    }
  };
  $("#voice-entries").onchange = (e) => {
    const d = e.target.dataset;
    for (const [key, field] of [
      ["voicePrint", "selected"],
      ["voiceFinish", "finish"],
      ["voiceQty", "quantity"],
      ["voiceCondition", "condition"],
    ])
      if (d[key] !== undefined) {
        const entry = entries[Number(d[key])];
        entry[field] = ["selected", "quantity"].includes(field)
          ? Number(e.target.value)
          : e.target.value;
        if (field === "quantity") delete entry.quantityDraft;
        if (field === "selected") {
          const c = selected(entry);
          entry.finish = c.finishes.includes("nonfoil")
            ? "nonfoil"
            : c.finishes[0];
        }
        $("#verified").checked = false;
        renderEntries();
        break;
      }
  };
  $("#voice-target").onchange = () => {
    $("#verified").checked = false;
    refresh();
  };
  $("#verified").onchange = refresh;
  $("#commit-voice").onclick = () => {
    refresh();
    if ($("#commit-voice").disabled) return;
    try {
      const target = $("#voice-target").value;
      const cards = entries.map((e) => {
        const c = selected(e);
        if (!c?.games?.includes("paper") || !c.finishes.includes(e.finish))
          throw Error("Check each card's printing and finish.");
        return {
          id: c.id,
          name: c.name,
          set: c.set,
          setName: c.set_name,
          number: c.collector_number,
          foil: e.finish === "nonfoil" ? "normal" : e.finish,
          rarity: c.rarity,
          condition: e.condition,
          language: c.lang,
          quantity: e.quantity,
          price: "",
          currency: "CAD",
          misprint: "false",
          altered: "false",
          signed: "false",
        };
      });
      const l = transact((draft) => {
        const location =
          target === "new"
            ? createLocation(Core.nextBag(draft.locations), "bag", draft)
            : draft.locations.find((item) => item.id === target);
        if (!location) throw Error("Location changed. Reopen voice entry.");
        if (count(location) + Core.total(cards) > capacity(location))
          throw Error("Not enough room.");
        location.cards = Core.add(location.cards, cards);
        return location;
      }, false);
      view = "storage";
      active = l.id;
      render();
      close();
      toast(`${Core.total(cards)} verified cards added to ${l.name}`);
    } catch (error) {
      status(error.message);
    }
  };
  refresh();
}
