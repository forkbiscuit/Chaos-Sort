(function (root) {
  function parseCSV(text) {
    const rows = [];
    let row = [],
      cell = "",
      quoted = false,
      closedQuote = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '"') {
        if (quoted && text[i + 1] === '"') {
          cell += '"';
          i++;
        } else if (quoted) {
          quoted = false;
          closedQuote = true;
        } else if (!cell && !closedQuote) quoted = true;
        else throw Error("Invalid quotation in CSV.");
      } else if (!quoted && c === ",") {
        row.push(cell);
        cell = "";
        closedQuote = false;
      } else if (!quoted && (c === "\n" || c === "\r")) {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cell);
        if (row.some((value) => value.trim())) rows.push(row);
        row = [];
        cell = "";
        closedQuote = false;
      } else {
        if (closedQuote) {
          if (c.trim())
            throw Error("Unexpected text after a quoted CSV value.");
        } else cell += c;
      }
    }
    if (quoted) throw Error("Unclosed quotation in CSV.");
    row.push(cell);
    if (row.some((value) => value.trim())) rows.push(row);
    return rows;
  }
  function total(cards) {
    return cards.reduce((n, c) => {
      const next = n + c.quantity;
      if (
        !Number.isSafeInteger(c.quantity) ||
        c.quantity < 1 ||
        !Number.isSafeInteger(next)
      )
        throw Error("Invalid card quantity.");
      return next;
    }, 0);
  }
  function importCSV(text, includeLists = false) {
    const rows = parseCSV(text.replace(/^\uFEFF/, "")),
      headers = (rows.shift() || []).map((h) => h.trim().toLowerCase());
    for (const h of ["Name", "Quantity", "Scryfall ID"])
      if (!headers.includes(h.toLowerCase()))
        throw Error("Missing ManaBox column: " + h);
    if (
      new Set(headers.filter(Boolean)).size !== headers.filter(Boolean).length
    )
      throw Error("Duplicate CSV column.");
    let skipped = 0;
    const cards = [];
    for (const row of rows) {
      const values = Object.fromEntries(
        headers.map((h, i) => [h, (row[i] || "").trim()]),
      );
      const columns = [
        "Name",
        "Quantity",
        "Scryfall ID",
        "Proxy",
        "Binder Type",
        "Set code",
        "Set name",
        "Collector number",
        "Foil",
        "Rarity",
        "Condition",
        "Language",
        "Purchase price",
        "Purchase price currency",
        "Binder Name",
        "Misprint",
        "Altered",
        "Signed",
      ];
      const o = Object.fromEntries(
        columns.map((name) => [name, values[name.toLowerCase()] || ""]),
      );
      const quantity = Number(o.Quantity);
      if (
        /^(true|yes|1)$/i.test(o.Proxy) ||
        (!includeLists && o["Binder Type"].toLowerCase() === "list")
      ) {
        skipped +=
          Number.isSafeInteger(quantity) && quantity > 0 ? quantity : 1;
        continue;
      }
      if (
        !Number.isSafeInteger(quantity) ||
        quantity < 1 ||
        !o.Name.trim() ||
        !o["Scryfall ID"]
      )
        throw Error("Invalid card row: " + o.Name);
      const foil = (o.Foil || "normal").toLowerCase();
      if (!["normal", "nonfoil", "foil", "etched"].includes(foil))
        throw Error("Invalid card finish: " + o.Name);
      cards.push({
        name: o.Name,
        set: o["Set code"] || "",
        setName: o["Set name"] || "",
        number: o["Collector number"] || "",
        id: o["Scryfall ID"],
        foil: foil === "nonfoil" ? "normal" : foil,
        rarity: o.Rarity || "",
        condition: o.Condition || "",
        language: o.Language || "",
        quantity,
        price: o["Purchase price"] || "",
        currency: o["Purchase price currency"] || "",
        binder: o["Binder Name"] || "",
        misprint: o.Misprint || "false",
        altered: o.Altered || "false",
        signed: o.Signed || "false",
      });
    }
    return { cards, skipped };
  }
  function key(c) {
    return JSON.stringify([
      c.id,
      c.foil,
      c.condition,
      c.language,
      c.price,
      c.currency,
      c.misprint,
      c.altered,
      c.signed,
    ]);
  }
  function add(cards, incoming) {
    total(cards);
    total(incoming);
    const result = cards.map((c) => ({ ...c }));
    const matches = new Map();
    for (const card of result)
      if (!matches.has(key(card))) matches.set(key(card), card);
    for (const c of incoming) {
      const id = key(c),
        match = matches.get(id);
      if (match) {
        if (!Number.isSafeInteger(match.quantity + c.quantity))
          throw Error("Card quantity is too large.");
        match.quantity += c.quantity;
      } else {
        const copy = { ...c };
        result.push(copy);
        matches.set(id, copy);
      }
    }
    return result;
  }
  function nextBag(locations) {
    let n = 1;
    while (
      locations.some(
        (l) =>
          l.name.trim().toLowerCase() === `bag ${String(n).padStart(3, "0")}`,
      )
    )
      n++;
    return `Bag ${String(n).padStart(3, "0")}`;
  }
  function csvExport(locations) {
    const headings = [
      "Location",
      "Name",
      "Set code",
      "Set name",
      "Collector number",
      "Foil",
      "Rarity",
      "Quantity",
      "Scryfall ID",
      "Condition",
      "Language",
      "Purchase price",
      "Purchase price currency",
      "Misprint",
      "Altered",
      "Signed",
    ];
    const quote = (s) => '"' + String(s ?? "").replaceAll('"', '""') + '"';
    return [
      headings,
      ...locations.flatMap((l) =>
        l.cards.map((c) => [
          l.name,
          c.name,
          c.set,
          c.setName,
          c.number,
          c.foil,
          c.rarity,
          c.quantity,
          c.id,
          c.condition,
          c.language,
          c.price,
          c.currency,
          c.misprint,
          c.altered,
          c.signed,
        ]),
      ),
    ]
      .map((r) => r.map(quote).join(","))
      .join("\r\n");
  }
  function decklist(text) {
    const counts = new Map();
    for (const line of text.split(/\r?\n/)) {
      const v = line.trim();
      if (
        !v ||
        v.startsWith("//") ||
        /^(commander|deck|sideboard|maybeboard|mainboard):?$/i.test(v)
      )
        continue;
      const m = v.match(/^(\d+)\s*x?\s+(.+)$/i);
      const name = (m ? m[2] : v).replace(/\s+\([A-Z0-9]+\).*$/i, "").trim();
      const quantity = m ? Number(m[1]) : 1;
      if (!name || !Number.isSafeInteger(quantity) || quantity < 1)
        throw Error("Invalid decklist quantity: " + v);
      const k = name.toLowerCase();
      const old = counts.get(k);
      counts.set(k, {
        name,
        quantity: (old?.quantity || 0) + quantity,
      });
      if (!Number.isSafeInteger(counts.get(k).quantity))
        throw Error("Decklist quantity is too large.");
    }
    return [...counts.values()];
  }
  function validateCollection(value) {
    if (
      !value ||
      typeof value !== "object" ||
      !Array.isArray(value.locations) ||
      !Array.isArray(value.imports)
    )
      throw Error("Invalid collection backup.");
    const ids = new Set();
    const locations = value.locations.map((location) => {
      if (
        !location ||
        typeof location.id !== "string" ||
        !location.id.trim() ||
        ids.has(location.id) ||
        typeof location.name !== "string" ||
        !location.name.trim() ||
        !["bag", "deck"].includes(location.kind) ||
        !Array.isArray(location.cards)
      )
        throw Error("Invalid or duplicate collection location.");
      ids.add(location.id);
      const cards = location.cards.map((card) => {
        if (
          !card ||
          typeof card.id !== "string" ||
          !card.id.trim() ||
          typeof card.name !== "string" ||
          !card.name.trim()
        )
          throw Error("Invalid card in collection backup.");
        const result = { ...card };
        for (const field of [
          "id",
          "name",
          "set",
          "setName",
          "number",
          "foil",
          "rarity",
          "condition",
          "language",
          "price",
          "currency",
          "misprint",
          "altered",
          "signed",
        ]) {
          const fallback =
            field === "foil"
              ? "normal"
              : ["misprint", "altered", "signed"].includes(field)
                ? "false"
                : "";
          const item = card[field] ?? fallback;
          if (!["string", "number", "boolean"].includes(typeof item))
            throw Error("Invalid card field: " + field);
          result[field] = String(item);
        }
        if (result.foil === "nonfoil") result.foil = "normal";
        if (!["normal", "foil", "etched"].includes(result.foil))
          throw Error("Invalid card finish.");
        return result;
      });
      total(cards);
      return { ...location, cards: add([], cards) };
    });
    for (const entry of value.imports)
      if (!entry || typeof entry !== "object" || typeof entry.hash !== "string")
        throw Error("Invalid import history.");
    total(locations.flatMap((location) => location.cards));
    return {
      ...value,
      locations,
      imports: value.imports.map((item) => ({ ...item })),
    };
  }
  const api = {
    parseCSV,
    importCSV,
    total,
    add,
    key,
    nextBag,
    csvExport,
    decklist,
    validateCollection,
  };
  if (typeof module !== "undefined") module.exports = api;
  else root.Core = api;
})(globalThis);
