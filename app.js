const $ = (s) => document.querySelector(s),
  esc = (v) =>
    String(v ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
const STORAGE = "chaos-sort-v1",
  config = window.CHAOS_CONFIG || {},
  cloud = !!(config.supabaseUrl && config.supabaseKey);
let data = { locations: [], imports: [] },
  session = null,
  revision = null,
  view = "collection",
  query = "",
  locationFilter = "",
  page = 1,
  active = null,
  lookupText = "",
  lookupResults = [],
  toastTimer,
  storageBaseline = null,
  storageProblem = "",
  modalCleanup = null,
  cloudBusy = false,
  autoSync = null,
  applyingCloud = false;
try {
  storageBaseline = localStorage.getItem(STORAGE);
  if (storageBaseline !== null)
    data = Core.validateCollection(JSON.parse(storageBaseline));
} catch (error) {
  storageProblem =
    error.name === "SecurityError"
      ? "Browser storage is unavailable. Allow site storage and reload before adding cards."
      : "Your saved collection could not be read. Export the saved data in Settings before restoring a valid backup.";
}
try {
  const saved = JSON.parse(localStorage.getItem(STORAGE + "-session"));
  if (saved?.access_token && saved?.user?.id) session = saved;
} catch {}
const BAG_SIZE = 30;
const uid = () => crypto.randomUUID(),
  count = (l) => Core.total(l.cards),
  capacity = (l) => (l.kind === "bag" ? BAG_SIZE : Infinity),
  all = () =>
    data.locations.flatMap((l) => l.cards.map((c) => ({ ...c, location: l }))),
  byId = (id) => data.locations.find((l) => l.id === id);
function toast(s) {
  $("#toast").textContent = s;
  $("#toast").style.display = "block";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("#toast").style.display = "none"), 3500);
}
function commitCollection(next, renderAfter = true, repairing = false) {
  if (storageProblem && !repairing) throw Error(storageProblem);
  const valid = Core.validateCollection(next);
  let current;
  try {
    current = localStorage.getItem(STORAGE);
  } catch {
    throw Error("Browser storage is unavailable. No changes were saved.");
  }
  if (current !== storageBaseline)
    throw Error(
      "Collection changed in another tab. Export a backup and reload before continuing.",
    );
  const serialized = JSON.stringify(valid);
  try {
    localStorage.setItem(STORAGE, serialized);
  } catch (error) {
    throw Error(
      error.name === "QuotaExceededError"
        ? "Browser storage is full. No changes were saved; export a backup before continuing."
        : "Browser storage is unavailable. No changes were saved.",
    );
  }
  data = valid;
  storageBaseline = serialized;
  storageProblem = "";
  if (renderAfter) render();
  if (!applyingCloud) autoSync?.changed();
  return serialized;
}
function transact(update, renderAfter = true) {
  const next = structuredClone(data);
  const result = update(next);
  commitCollection(next, renderAfter);
  return result;
}
function modal(title, body) {
  close();
  $("#modal-title").textContent = title;
  $("#modal-body").innerHTML = body;
  if (!$("#modal").open) $("#modal").showModal();
  $("#modal").scrollTop = 0;
}
let workflowTrigger = null;
function workflow(title, body) {
  close();
  workflowTrigger = document.activeElement;
  const screen = $("#workflow");
  $("#modal-body").replaceChildren();
  $("#workflow-title").textContent = title;
  $("#workflow-body").innerHTML = body;
  screen.hidden = false;
  screen.open = true;
  document.querySelectorAll("body > main, body > aside").forEach(el => el.hidden = true);
  window.scrollTo(0, 0);
  $("#workflow-close").focus();
}
function close() {
  finishModal();
  $("#modal").close();
  const screen = $("#workflow");
  if (screen.open) {
    screen.open = false;
    screen.hidden = true;
    $("#workflow-body").replaceChildren();
    document.querySelectorAll("body > main, body > aside").forEach(el => el.hidden = false);
    const focusTarget = workflowTrigger?.isConnected ? workflowTrigger : $("#view h1");
    if (focusTarget) {
      if (focusTarget.tagName === "H1") focusTarget.tabIndex = -1;
      focusTarget.focus({ preventScroll: true });
    }
  }
}
$("#workflow-close").onclick = close;
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && $("#workflow").open) close();
});
function finishModal() {
  const cleanup = modalCleanup;
  modalCleanup = null;
  cleanup?.();
}
function onModalExit(cleanup) {
  modalCleanup = cleanup;
}
$("#modal").addEventListener("close", () => {
  if (!$("#modal").open && !$("#workflow").open) finishModal();
});
function options(selected = "") {
  return data.locations
    .map(
      (l) =>
        `<option value="${esc(l.id)}" ${l.id === selected ? "selected" : ""}>${esc(l.name)} · ${count(l)}${l.kind === "bag" ? `/${BAG_SIZE}` : ""} cards</option>`,
    )
    .join("");
}
function locationName(kind = "bag") {
  return kind === "bag" ? Core.nextBag(data.locations) : "New deck";
}
function createLocation(name, kind, collection) {
  name = name.trim();
  if (
    !name ||
    collection.locations.some(
      (l) => l.name.toLowerCase() === name.toLowerCase(),
    ) ||
    !["bag", "deck"].includes(kind)
  )
    throw Error("Enter a unique location name.");
  const l = { id: uid(), name, kind, cards: [] };
  collection.locations.push(l);
  return l;
}
function setView(v) {
  if (!["collection", "storage", "lookup", "settings"].includes(v)) return;
  view = v;
  active = null;
  page = 1;
  query = "";
  locationFilter = "";
  render();
}
function table(cards) {
  return `<div class="table-wrap"><table><thead><tr><th>Card</th><th class="hide-mobile">Set / condition</th><th>Qty</th><th>Location</th><th></th></tr></thead><tbody>${cards.map((c) => `<tr><td><a href="https://scryfall.com/card/${encodeURIComponent(c.set.toLowerCase())}/${encodeURIComponent(c.number)}" target="_blank" rel="noopener noreferrer">${esc(c.name)}</a>${c.foil !== "normal" ? ` <span class="foil" aria-label="Foil">Foil</span>` : ""}<small class="mobile-printing">${esc(c.set.toUpperCase())} #${esc(c.number)}</small></td><td class="hide-mobile">${esc(c.set.toUpperCase())} #${esc(c.number)}<small>${esc(c.condition.replaceAll("_", " "))}</small></td><td>${c.quantity}</td><td><button class="link" data-location="${esc(c.location.id)}">${esc(c.location.name)}</button></td><td><button class="icon" aria-label="Edit ${esc(c.name)}" data-edit="${esc(c.location.id)}" data-index="${c.location.cards.findIndex((x) => Core.key(x) === Core.key(c))}">⋯</button></td></tr>`).join("")}</tbody></table></div>`;
}
function collection() {
  const cards = all(),
    filtered = cards
      .filter(
        (c) =>
          (!locationFilter || c.location.id === locationFilter) &&
          `${c.name} ${c.set} ${c.setName} ${c.location.name}`
            .toLowerCase()
            .includes(query.toLowerCase()),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  const pages = Math.max(1, Math.ceil(filtered.length / 30));
  page = Math.min(page, pages);
  return `<div class="page-heading"><div><h1>Collection</h1><p class="collection-summary">${Core.total(cards).toLocaleString()} cards · ${new Set(cards.map(c => c.name)).size.toLocaleString()} unique · ${data.locations.filter(l => l.kind === "bag").length} bags</p></div><div class="toolbar"><button class="primary" data-action="camera">Scan cards</button><button data-action="voice">Voice / search entry</button></div></div><div class="collection-filters toolbar"><input id="search" class="search" placeholder="Search cards, sets or bags" aria-label="Search collection" value="${esc(query)}"><select id="location-filter" aria-label="Filter by location"><option value="">All locations</option>${options(locationFilter)}</select></div>${filtered.length ? table(filtered.slice((page - 1) * 30, page * 30)) : `<div class="empty"><h2>${cards.length ? "No matching cards" : "No cards yet"}</h2><p>${cards.length ? "Try a different search or location." : "Scan cards into a bag, or import a ManaBox CSV."}</p></div>`}<div class="pager"><span class="muted">${filtered.length} entries · ${Core.total(filtered)} cards</span><div><button aria-label="Previous page" data-action="prev" ${page === 1 ? "disabled" : ""}>←</button> <span class="muted">${page} / ${pages}</span> <button aria-label="Next page" data-action="next" ${page === pages ? "disabled" : ""}>→</button></div></div>`;
}
function storage() {
  if (active) {
    const l = byId(active);
    if (!l) {
      active = null;
      return storage();
    }
    return `<button class="link" data-action="back">All locations</button><div class="heading"><div><h1>${esc(l.name)}</h1><p>${count(l)}${l.kind === "bag" ? ` of ${BAG_SIZE}` : ""} cards · ${l.kind === "bag" ? "Storage bag" : "Deck"}</p></div><button data-action="rename">Rename</button></div>${l.kind === "bag" ? `<progress value="${count(l)}" max="${Math.max(BAG_SIZE, count(l))}"></progress>` : ""}<div class="toolbar"><button class="primary" data-action="import">Import into ${esc(l.name)}</button><button data-action="camera">Scan cards</button><button data-action="voice">Voice / search entry</button></div><div class="panel">${l.cards.length ? table(l.cards.map((c) => ({ ...c, location: l }))) : '<div class="empty"><h2>This location is empty</h2><p>Import or add cards to get started.</p></div>'}</div>`;
  }
  return `<div class="heading"><div><h1>Storage</h1><p>Bags hold 30 sleeved cards.</p></div><button class="primary" data-action="new">New location</button></div>${[
    "bag",
    "deck",
  ]
    .map(
      (kind) =>
        `<h2 class="storage-heading">${kind === "bag" ? "Bags" : "Decks"}</h2><div class="location-list">${
          data.locations
            .filter((l) => l.kind === kind)
            .map(
              (l) =>
                `<button class="bag" data-location="${esc(l.id)}"><strong>${esc(l.name)}</strong><span class="meta">${count(l)}${kind === "bag" ? ` / ${BAG_SIZE}` : ""} cards</span>${kind === "bag" ? `<progress aria-label="${esc(l.name)} capacity" value="${count(l)}" max="${Math.max(BAG_SIZE, count(l))}"></progress><span class="location-state">${count(l) >= BAG_SIZE ? "Full" : `${BAG_SIZE - count(l)} spaces`}</span>` : ""}</button>`,
            )
            .join("") || `<p>No ${kind === "bag" ? "bags" : "decks"} yet.</p>`
        }</div>`,
    )
    .join("")}`;
}
function lookup() {
  return `<h1>Decklist lookup</h1><p>Paste a decklist to find the cards you already own.</p><div class="panel"><label for="decklist">Decklist</label><textarea id="decklist" rows="8" placeholder="1 Sol Ring&#10;1 Arcane Signet&#10;4 Forest">${esc(lookupText)}</textarea><div class="actions"><button class="primary" data-action="lookup">Find cards</button></div></div>${lookupResults.length ? `<div class="panel" style="margin-top:18px"><h2>Results</h2><p>${lookupResults.reduce((n, r) => n + Math.min(r.have, r.quantity), 0)} of ${lookupResults.reduce((n, r) => n + r.quantity, 0)} cards available in bags</p><div class="table-wrap"><table><thead><tr><th>Card</th><th>In storage / needed</th><th>Locations</th></tr></thead><tbody>${lookupResults.map((r) => `<tr><td>${esc(r.name)}</td><td class="${r.have < r.quantity ? "danger" : ""}">${r.have} / ${r.quantity}</td><td>${r.matches.map((c) => `<button class="link" data-location="${esc(c.location.id)}">${esc(c.location.name)} (${c.quantity})${c.location.kind === "deck" ? " · deck" : ""}</button>`).join("<br>") || "Not found"}</td></tr>`).join("")}</tbody></table></div></div>` : ""}`;
}
function settings() {
  return `<h1>Settings</h1><p>Manage backups and cross-device sync.</p><div class="panel settings-panel"><h2>Collection data</h2><p>Download your card locations as CSV or keep a complete JSON backup.</p><div class="toolbar"><button data-action="export">Export CSV</button><button data-action="backup">Backup JSON</button><button data-action="restore">Restore backup</button></div></div><div class="panel settings-panel" id="cloud-settings">${config.cloudSync ? cloudSettings() : `<h2>Cloud sync</h2><p>${cloud ? (session ? "Signed in. Pull the latest collection before sorting on another device." : "Sign in to your configured Supabase project.") : (config.cloudAppUrl ? "Use the private cloud version to sync across devices." : "Not configured yet. The app saves to this browser.")}</p>${cloud ? (session ? '<div class="toolbar"><button data-action="pull">Download cloud collection</button><button data-action="push">Save to cloud</button><button data-action="logout">Sign out</button></div>' : '<label for="email">Email</label><input id="email" type="email"><label for="password">Password</label><input id="password" type="password"><div class="actions"><button data-action="login">Sign in</button></div>') : ""}${config.cloudAppUrl ? `<div class="toolbar"><button data-action="transfer-cloud">Move this collection to cloud</button><a class="button-link" href="${esc(config.cloudAppUrl)}" target="_blank" rel="noopener">Open cloud version</a></div>` : ""}`}</div>`;
}
function render() {
  if (locationFilter && !byId(locationFilter)) locationFilter = "";
  if (lookupResults.length)
    lookupResults = Core.decklist(lookupText).map((row) => {
      const matches = all().filter(
        (card) => card.name.toLowerCase() === row.name.toLowerCase(),
      );
      return {
        ...row,
        matches,
        have: Core.total(
          matches.filter((card) => card.location.kind === "bag"),
        ),
      };
    });
  const fn = { collection, storage, lookup, settings }[view];
  $("#view").innerHTML =
    (storageProblem
      ? `<p class="notice" role="alert">${esc(storageProblem)}</p>`
      : "") + fn();
  $("[data-view][aria-current]")?.removeAttribute("aria-current");
  $(`[data-view="${view}"]`).setAttribute("aria-current", "page");
  if (config.cloudSync) updateCloudStatus();
  else $("#sync-label").textContent = session
    ? "Cloud account · manual sync"
    : storageProblem ? "Browser storage needs attention" : "Saved in this browser";
}
function importModal() {
  let pending = null,
    generation = 0;
  workflow(
    "Import ManaBox CSV",
    `<p>Import cards already placed together. Proxies and decklists are skipped.</p><label for="file">ManaBox export</label><input id="file" type="file" accept=".csv,text/csv"><label><input id="lists" type="checkbox"> Include decklist rows (only genuine cards)</label><label for="target">Storage location</label><select id="target"><option value="new">New bag · ${esc(locationName())}</option>${options(active || "")}</select><div id="preview" class="notice">Select a CSV file to preview your batch.</div><label><input id="confirm" type="checkbox"> I have physically placed these cards in this location.</label><div class="actions"><button id="commit-import" class="primary" disabled>Import batch</button></div>`,
  );
  const dialog = $("#workflow"),
    fileInput = $("#file"),
    targetInput = $("#target"),
    listsInput = $("#lists"),
    confirmInput = $("#confirm"),
    preview = $("#preview"),
    button = $("#commit-import");
  const alive = (token) =>
    token === generation && dialog.open && fileInput.isConnected;
  onModalExit(() => {
    generation++;
    pending = null;
  });
  const update = async () => {
    const token = ++generation,
      file = fileInput.files[0],
      target = targetInput.value,
      includeLists = listsInput.checked;
    pending = null;
    button.disabled = true;
    confirmInput.checked = false;
    confirmInput.disabled = true;
    preview.textContent = file
      ? "Reading CSV…"
      : "Select a CSV file to preview your batch.";
    if (!file) return;
    try {
      const raw = await file.text();
      if (!alive(token)) return;
      const result = Core.importCSV(raw, includeLists),
        digest = await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(raw),
        ),
        hash = [...new Uint8Array(digest)]
          .map((x) => x.toString(16).padStart(2, "0"))
          .join(""),
        l = byId(target),
        n = Core.total(result.cards),
        room = l ? Math.max(0, capacity(l) - count(l)) : BAG_SIZE;
      if (!alive(token)) return;
      const err =
        n > room
          ? `This batch exceeds the ${room} available spaces. Export a smaller batch.`
          : n === 0
            ? "No eligible cards found."
            : "";
      const duplicate = data.imports.some((x) => x.hash === hash);
      preview.textContent = `${n} cards · ${result.cards.length} entries · ${result.skipped} skipped. ${err} ${duplicate ? "This exact file was imported before." : ""}`;
      if (
        !err &&
        (!duplicate ||
          confirm(
            "This exact CSV was imported before. Import these additional physical copies anyway?",
          ))
      )
        pending = { ...result, hash, target, file, includeLists };
    } catch (e) {
      if (alive(token)) preview.textContent = e.message;
    }
    if (!alive(token)) return;
    confirmInput.disabled = !pending;
    button.disabled = !pending || !confirmInput.checked;
  };
  for (const id of ["file", "lists", "target"]) $("#" + id).onchange = update;
  $("#confirm").onchange = () =>
    ($("#commit-import").disabled = !pending || !$("#confirm").checked);
  $("#commit-import").onclick = () => {
    if (
      !pending ||
      !confirmInput.checked ||
      pending.file !== fileInput.files[0] ||
      pending.target !== targetInput.value ||
      pending.includeLists !== listsInput.checked
    )
      return;
    try {
      const importedCount = Core.total(pending.cards);
      const l = transact((draft) => {
        const location =
          pending.target === "new"
            ? createLocation(Core.nextBag(draft.locations), "bag", draft)
            : draft.locations.find((item) => item.id === pending.target);
        if (!location)
          throw Error("Storage location changed. Reopen the import.");
        if (count(location) + Core.total(pending.cards) > capacity(location))
          throw Error("Not enough room.");
        location.cards = Core.add(location.cards, pending.cards);
        draft.imports.push({
          hash: pending.hash,
          location: location.id,
          date: new Date().toISOString(),
        });
        return location;
      }, false);
      view = "storage";
      active = l.id;
      render();
      close();
      toast(`${importedCount} cards imported into ${l.name}`);
    } catch (error) {
      preview.textContent = error.message;
    }
  };
}
function newLocation(rename = false) {
  const l = rename ? byId(active) : null;
  modal(
    rename ? "Rename location" : "New location",
    `<label for="kind">Type</label><select id="kind" ${rename ? "disabled" : ""}><option value="bag">Bag (${BAG_SIZE} cards)</option><option value="deck" ${l?.kind === "deck" ? "selected" : ""}>Deck</option></select><label for="name">Name</label><input id="name" value="${esc(l?.name || locationName())}"><div class="actions"><button id="save-location" class="primary">Save location</button></div>`,
  );
  $("#kind").onchange = () =>
    ($("#name").value = locationName($("#kind").value));
  $("#save-location").onclick = () => {
    try {
      const name = $("#name").value.trim();
      const saved = transact((draft) => {
        if (l) {
          if (
            !name ||
            draft.locations.some(
              (x) =>
                x.id !== l.id && x.name.toLowerCase() === name.toLowerCase(),
            )
          )
            throw Error("Enter a unique name.");
          const current = draft.locations.find((item) => item.id === l.id);
          if (!current) throw Error("Location no longer exists.");
          current.name = name;
          return current;
        } else return createLocation(name, $("#kind").value, draft);
      }, false);
      active = saved.id;
      view = "storage";
      render();
      close();
    } catch (e) {
      toast(e.message);
    }
  };
}
function edit(l, index) {
  const c = l?.cards[index];
  if (!c) return;
  modal(
    c.name,
    `<p>${esc(l.name)} · ${c.quantity} copies</p><label for="qty">Quantity to move or remove</label><input id="qty" type="number" min="1" max="${c.quantity}" value="1"><label for="destination">Move to</label><select id="destination"><option value="">Select another location</option>${data.locations
      .filter((x) => x.id !== l.id)
      .map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`)
      .join(
        "",
      )}</select><div class="actions"><button class="danger" id="remove">Remove</button><button class="primary" id="move">Move cards</button></div>`,
  );
  function change(move) {
    const n = Number($("#qty").value),
      dest = byId($("#destination").value);
    if (!Number.isInteger(n) || n < 1 || n > c.quantity)
      return toast("Enter a valid quantity.");
    if (move && (!dest || count(dest) + n > capacity(dest)))
      return toast("Select a location with enough room.");
    if (!move && !confirm(`Remove ${n} copies from your collection?`)) return;
    try {
      transact((draft) => {
        const source = draft.locations.find((item) => item.id === l.id),
          card = source?.cards.find((item) => Core.key(item) === Core.key(c)),
          destination =
            move && draft.locations.find((item) => item.id === dest.id);
        if (!card || n > card.quantity)
          throw Error("Card quantity changed. Reopen this card.");
        if (
          move &&
          (!destination ||
            destination.id === source.id ||
            count(destination) + n > capacity(destination))
        )
          throw Error("Select another location with enough room.");
        if (move)
          destination.cards = Core.add(destination.cards, [
            { ...card, quantity: n },
          ]);
        card.quantity -= n;
        source.cards = source.cards.filter((item) => item.quantity > 0);
      });
      close();
      toast(move ? "Cards moved" : "Cards removed");
    } catch (error) {
      toast(error.message);
    }
  }
  $("#remove").onclick = () => change(false);
  $("#move").onclick = () => change(true);
}
function download(name, text, type) {
  const a = document.createElement("a"),
    url = URL.createObjectURL(new Blob([text], { type }));
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function restore() {
  modal(
    "Restore backup",
    '<p>This replaces your current local collection. Export a backup first if needed.</p><input id="backup-file" type="file" accept=".json"><div class="actions"><button class="danger" id="restore-confirm">Replace local collection</button></div>',
  );
  const fileInput = $("#backup-file"),
    button = $("#restore-confirm"),
    dialog = $("#modal");
  button.onclick = async () => {
    if (button.disabled) return;
    button.disabled = true;
    try {
      const f = fileInput.files[0];
      if (!f) return;
      const d = Core.validateCollection(JSON.parse(await f.text()));
      if (!dialog.open || !fileInput.isConnected || f !== fileInput.files[0])
        return;
      if (!confirm("Replace the current local collection?")) return;
      commitCollection(d, false, true);
      active = null;
      locationFilter = "";
      page = 1;
      render();
      close();
      toast("Backup restored");
    } catch (e) {
      toast(e.message);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };
}
function downloadBackup() {
  if (storageProblem) {
    if (storageBaseline === null)
      return toast(
        "Saved data is unavailable. Check browser storage access and reload.",
      );
    return download(
      "chaos-sort-recovery.json",
      storageBaseline,
      "application/json",
    );
  }
  download(
    "chaos-sort.json",
    JSON.stringify(data, null, 2),
    "application/json",
  );
}
async function request(
  path,
  method = "GET",
  body,
  token = session?.access_token,
) {
  const controller = new AbortController(),
    timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const r = await fetch(config.supabaseUrl.replace(/\/$/, "") + path, {
      method,
      headers: {
        apikey: config.supabaseKey,
        Authorization: "Bearer " + (token || config.supabaseKey),
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    if (!r.ok)
      throw Error(
        `Cloud request failed (${r.status}). Check configuration or sign in again.`,
      );
    return r.status === 204 ? null : await r.json();
  } catch (error) {
    if (error.name === "AbortError")
      throw Error("Cloud request timed out. Retry when connected.");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
async function cloudAction(action) {
  if (cloudBusy) return toast("A cloud request is already running.");
  cloudBusy = true;
  try {
    if (action === "login") {
      const authenticated = await request(
        "/auth/v1/token?grant_type=password",
        "POST",
        { email: $("#email").value, password: $("#password").value },
        null,
      );
      if (!authenticated?.user?.id || !authenticated.access_token)
        throw Error("Invalid sign-in response. Try signing in again.");
      localStorage.setItem(STORAGE + "-session", JSON.stringify(authenticated));
      session = authenticated;
      revision = null;
      render();
      toast("Signed in. Download cloud data before editing.");
      return;
    }
    if (action === "logout") {
      session = null;
      revision = null;
      try {
        localStorage.removeItem(STORAGE + "-session");
      } finally {
        render();
      }
      render();
      return;
    }
    if (!session?.user?.id || !session.access_token)
      throw Error("Sign in before syncing your collection.");
    const startingData = data;
    const path =
      "/rest/v1/collections?user_id=eq." + encodeURIComponent(session.user.id);
    const rows = await request(path);
    const current = rows[0];
    if (action === "pull") {
      if (!current) return toast("No cloud collection yet. Save yours first.");
      if (!confirm("Replace local data with the cloud collection?")) return;
      commitCollection(current.payload, true, true);
      revision = current.revision;
      toast("Cloud collection downloaded");
    }
    if (action === "push") {
      if (storageProblem) throw Error(storageProblem);
      if (current && revision !== current.revision)
        throw Error(
          "Cloud collection has changed. Back up local changes and download the latest collection first.",
        );
      const next = uid();
      const payload = { payload: startingData, revision: next };
      const result = current
        ? await request(
            path + "&revision=eq." + encodeURIComponent(revision),
            "PATCH",
            payload,
          )
        : await request("/rest/v1/collections", "POST", {
            user_id: session.user.id,
            ...payload,
          });
      if (!result?.length)
        throw Error(
          "Cloud changed during save. Download the latest collection.",
        );
      revision = next;
      toast(
        data === startingData
          ? "Collection saved to cloud"
          : "Cloud snapshot saved. Save again to include newer local changes.",
      );
    }
  } catch (e) {
    toast(e.message);
  } finally {
    cloudBusy = false,
  autoSync = null,
  applyingCloud = false;
  }
}
$("#import-open").onclick = importModal;
document.addEventListener("click", (e) => {
  try {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.view) return setView(b.dataset.view);
    if (b.dataset.location) {
      view = "storage";
      active = b.dataset.location;
      return render();
    }
    if (b.dataset.edit)
      return edit(byId(b.dataset.edit), Number(b.dataset.index));
    const a = b.dataset.action;
    if (!a) return;
    switch (a) {
      case "sync-now": return autoSync?.sync();
      case "cloud-download":
        if (confirm("Replace this device’s collection with the cloud version? A local backup will download first.")) {
          downloadBackup();
          return autoSync?.sync("download");
        }
        return;
      case "cloud-upload":
        if (confirm("Replace the cloud collection with this device’s version? Other devices will receive it. Keep a backup of any unsynced cards on those devices first.")) return autoSync?.sync("upload");
        return;
      case "transfer-cloud": return transferToCloud();
      case "import":
        return importModal();
      case "camera":
        return scanCamera();
      case "voice":
        return voice();
      case "new":
        return newLocation();
      case "rename":
        return newLocation(true);
      case "back":
        active = null;
        return render();
      case "prev":
        page--;
        return render();
      case "next":
        page++;
        return render();
      case "lookup": {
        const text = $("#decklist").value,
          rows = Core.decklist(text);
        lookupText = text;
        lookupResults = rows.map((r) => {
          const matches = all().filter(
            (c) => c.name.toLowerCase() === r.name.toLowerCase(),
          );
          return {
            ...r,
            matches,
            have: Core.total(matches.filter((c) => c.location.kind === "bag")),
          };
        });
        return render();
      }
      case "export":
        return download(
          "chaos-sort.csv",
          Core.csvExport(data.locations),
          "text/csv",
        );
      case "backup":
        return downloadBackup();
      case "restore":
        return restore();
      default:
        if (cloud) return cloudAction(a);
    }
  } catch (error) {
    toast(error.message);
  }
});
document.addEventListener("input", (e) => {
  if (e.target.id === "search") {
    query = e.target.value;
    page = 1;
    const pos = e.target.selectionStart;
    render();
    $("#search").focus();
    $("#search").setSelectionRange(pos, pos);
  }
});
document.addEventListener("change", (e) => {
  if (e.target.id === "location-filter") {
    locationFilter = e.target.value;
    page = 1;
    render();
  }
});
render();

function cloudSettings() {
  const state = autoSync?.getState() || { status: "loading", message: "Connecting…" };
  return `<h2>Cloud sync</h2><p role="status">${esc(state.message)}</p><p>Changes save automatically. Keep this page open until it says “All changes synced” before switching devices.</p><div class="toolbar"><button data-action="sync-now">Sync now</button>${state.status === "auth" ? '<a class="button-link" href="/signin-with-chatgpt?return_to=/" target="_top">Sign in</a>' : ""}</div>${(state.status === "conflict" || storageProblem) ? '<p class="notice" role="alert">Download a backup before choosing a version. Your local saved data remains available.</p><div class="toolbar"><button data-action="backup">Back up this device</button><button data-action="cloud-download">Use cloud version</button><button data-action="cloud-upload">Use this device’s version</button></div>' : ""}`;
}
function updateCloudStatus() {
  const state = autoSync?.getState() || { status: "loading", message: "Connecting…" };
  $("#sync-label").textContent = state.status === "synced" ? "All changes synced" : state.status === "conflict" ? "Sync needs attention" : state.status === "offline" ? "Saved on this device · offline" : state.status === "pending" ? "Sync pending" : state.message;
  const banner = $("#cloud-banner");
  if (banner) {
    banner.hidden = !["conflict", "offline", "auth"].includes(state.status);
    banner.textContent = state.message;
  }
  if (view === "settings" && $("#cloud-settings")) $("#cloud-settings").innerHTML = cloudSettings();
}
async function nativeCloudRequest(method = "GET", body) {
  const response = await fetch("/api/collection", {
    method, credentials: "same-origin", cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  let result;
  try { result = await response.json(); } catch { throw Error("Sign in again or retry sync. Cards remain saved on this device."); }
  if (!response.ok) throw Object.assign(Error(result.error || "Could not sync. Retry when connected."), { status: response.status });
  return result;
}
if (config.cloudSync) {
  autoSync = CloudSync.create({
    getLocal: () => {
      if (storageProblem) throw Error(storageProblem);
      if (localStorage.getItem(STORAGE) !== storageBaseline) throw Error("Another tab changed this collection. Reload this page before syncing.");
      return data;
    },
    validate: Core.validateCollection,
    readMeta: () => {
      try {
        const meta = JSON.parse(localStorage.getItem(STORAGE + "-cloud"));
        if (meta && typeof meta.account === "string" && typeof meta.base === "string" && (meta.revision === null || typeof meta.revision === "string")) return meta;
      } catch {}
      return null;
    },
    writeMeta: meta => localStorage.setItem(STORAGE + "-cloud", JSON.stringify(meta)),
    getRemote: () => nativeCloudRequest(),
    putRemote: (payload, revision) => nativeCloudRequest("PUT", { payload, revision }),
    canApply: () => !$("#scan-screen") && !$("#workflow").open && !$("#modal").open,
    applyRemote: payload => {
      applyingCloud = true;
      try { commitCollection(payload, true, true); } finally { applyingCloud = false; }
    },
    onState: updateCloudStatus,
  });
  autoSync.sync();
  setInterval(() => { if (!document.hidden) autoSync.sync(); }, 12000);
  window.addEventListener("online", () => autoSync.sync());
  document.addEventListener("visibilitychange", () => { if (!document.hidden) autoSync.sync(); });
  window.addEventListener("beforeunload", event => {
    if (autoSync.getState().status !== "synced") { event.preventDefault(); event.returnValue = ""; }
  });
}
function transferToCloud() {
  if (storageProblem) return toast(storageProblem);
  const origin = new URL(config.cloudAppUrl).origin;
  const popup = window.open(origin + "/?transfer=1", "chaos-cloud");
  if (!popup) return toast("Allow the new tab to open, then try again.");
  const receive = event => {
    if (event.origin !== origin || event.source !== popup || event.data?.type !== "chaos-ready") return;
    popup.postMessage({ type: "chaos-import", payload: data }, origin);
  };
  window.addEventListener("message", receive);
  setTimeout(() => window.removeEventListener("message", receive), 10 * 60 * 1000);
  toast("Sign in on the cloud page, then confirm the transfer there.");
}
if (config.cloudSync && new URLSearchParams(location.search).has("transfer") && window.opener) {
  const source = "https://forkbiscuit.github.io";
  const handshake = setInterval(() => window.opener?.postMessage({ type: "chaos-ready" }, source), 1000);
  const receive = event => {
    if (event.origin !== source || event.source !== window.opener || event.data?.type !== "chaos-import") return;
    try {
      const incoming = Core.validateCollection(event.data.payload);
      clearInterval(handshake);
      window.removeEventListener("message", receive);
      workflow("Move collection to cloud", `<p>${Core.total(incoming.locations.flatMap(l => l.cards))} cards in ${incoming.locations.length} locations are ready to transfer.</p><p>This replaces the collection on this device. A backup downloads before replacing any existing cards.</p><div class="actions"><button id="confirm-transfer" class="primary">Import and sync</button></div>`);
      $("#confirm-transfer").onclick = async () => {
        try {
          if (data.locations.length) downloadBackup();
          commitCollection(incoming);
          close();
          setView("settings");
          await autoSync.sync();
          toast("Collection imported. Check the sync status before switching devices.");
          history.replaceState(null, "", "/");
        } catch (error) { toast(error.message); }
      };
    } catch (error) { toast(error.message); }
  };
  window.addEventListener("message", receive);
  setTimeout(() => { clearInterval(handshake); window.removeEventListener("message", receive); }, 10 * 60 * 1000);
}
