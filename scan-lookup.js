const ScanLookup = (() => {
  function delay(milliseconds, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted)
        return reject(new DOMException("Cancelled", "AbortError"));
      const abort = () => {
        clearTimeout(timer);
        reject(new DOMException("Cancelled", "AbortError"));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", abort);
        resolve();
      }, milliseconds);
      signal?.addEventListener("abort", abort, { once: true });
    });
  }

  function create(fetcher = fetch) {
    const cache = new Map();
    let nextRequest = 0;
    async function get(url, signal) {
      if (new URL(url).origin !== "https://api.scryfall.com")
        throw Error("Invalid card lookup URL.");
      if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
      const cached = cache.get(url);
      if (cached && cached.until > Date.now()) return cached.value;
      for (let attempt = 0; attempt < 2; attempt++) {
        const scheduled = Math.max(Date.now(), nextRequest);
        nextRequest = scheduled + 110;
        await delay(Math.max(0, scheduled - Date.now()), signal);
        const controller = new AbortController();
        const abort = () => controller.abort();
        signal?.addEventListener("abort", abort, { once: true });
        const timer = setTimeout(abort, 6000);
        try {
          if (signal?.aborted)
            throw new DOMException("Cancelled", "AbortError");
          const response = await fetcher(url, { signal: controller.signal });
          if (
            response.status === 404 ||
            (new URL(url).pathname.endsWith("/named") &&
              response.status === 422)
          ) {
            if (cache.size >= 256) cache.delete(cache.keys().next().value);
            cache.set(url, { value: null, until: Date.now() + 60000 });
            return null;
          }
          if (!response.ok)
            throw Error(
              response.status === 429
                ? "Card service is busy. Retrying…"
                : "Card lookup failed. Retrying…",
            );
          const value = await response.json();
          if (cache.size >= 256) cache.delete(cache.keys().next().value);
          cache.set(url, { value, until: Date.now() + 1800000 });
          return value;
        } catch (error) {
          if (signal?.aborted)
            throw new DOMException("Cancelled", "AbortError");
          if (attempt === 1)
            throw Error(
              "Card lookup unavailable. Check your connection; the scanner will retry.",
            );
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
        }
        await delay(350, signal);
      }
    }
    return { get, invalidate: (url) => cache.delete(url) };
  }

  function reader(api, parser) {
    async function printings(card, footer, signal) {
      const start = new URL(card.prints_search_uri);
      if (footer.set)
        start.searchParams.set(
          "q",
          start.searchParams.get("q") + " set:" + footer.set,
        );
      async function pages(url) {
        const result = [];
        const visited = new Set();
        while (url) {
          if (visited.has(url)) {
            api.invalidate?.(url);
            throw Error(
              "Card service returned a repeated page. Retry this card.",
            );
          }
          visited.add(url);
          const page = await api.get(url, signal);
          if (!page) break;
          result.push(
            ...page.data.filter(
              (item) => !item.digital && item.games.includes("paper"),
            ),
          );
          url = page.has_more ? page.next_page : null;
        }
        return result;
      }
      const filtered = await pages(start.href);
      return filtered.length || !footer.set
        ? filtered
        : pages(card.prints_search_uri);
    }
    async function resolve(text, signal, options = {}) {
      const footer = parser.readFooter(text),
        printing = parser.readPrinting(text);
      if (printing) {
        const card = await api.get(
          "https://api.scryfall.com/cards/" +
            printing.map(encodeURIComponent).join("/"),
          signal,
        );
        if (card?.games.includes("paper") && parser.matchesTitle(text, card))
          return { card };
        if (options.deferOnMiss) return {};
      }
      if (options.exactOnly) return {};
      const names = text
        .split("\n")
        .map((line) => line.trim())
        .filter(
          (line) =>
            /[a-z]{4}/i.test(line) && line.length >= 5 && line.length < 70,
        )
        .slice(0, 4);
      for (const name of names) {
        const card = await api.get(
          "https://api.scryfall.com/cards/named?fuzzy=" +
            encodeURIComponent(name),
          signal,
        );
        if (!card || !parser.matchesTitle(text, card)) continue;
        if (
          options.deferOnMiss &&
          card.type_line?.includes("Basic Land") &&
          !footer.set
        )
          return {};
        const choices = await printings(card, footer, signal);
        const match = parser.choosePrinting(text, choices);
        return match ? { card: match } : { name: card.name, choices };
      }
      return {};
    }
    return { resolve };
  }
  return { create, reader };
})();
if (typeof module !== "undefined") module.exports = ScanLookup;
