# Chaos Sort

A lightweight, responsive Magic: The Gathering physical collection index. No build step or dependencies. Your real inventory is never bundled into the repository.

## Run

Serve the repository using `python3 -m http.server 8000` and visit `http://localhost:8000`. Deploy the same files as a static site (e.g. Vercel, framework preset **Other**). HTTPS is needed for microphone access and file fingerprints outside localhost.

## Sorting workflow

1. Scan up to 30 physical cards into a fresh ManaBox binder and export its CSV.
2. Select Import cards and choose a new bag or an existing location. The preview excludes proxies and list rows by default, checks capacity, and warns about repeat files.
3. Label the physical bag with its app name and confirm the import. Never import the full historical collection as a single bag.
4. Search your collection or paste a decklist to find storage locations. Deck locations separately track genuine cards in assembled decks.
5. Use Voice / search entry to read card names one at a time, pausing between names, or paste one name per line. Matching artwork appears as cards are recognised. Review the batch, correct any unmatched names and verify each printing, finish, condition and quantity. Confirm and add only after comparing against the physical cards. Speech recognition depends on browser support and may use a browser speech service; typed entry is always available. Chrome/Edge on HTTPS or localhost are recommended. Scryfall requests need an internet connection.

## Camera scanning

On a phone, open **Scan with camera**, choose a bag, select the foil/nonfoil toggle and tap **Start camera**. Point at an upright card with all four corners visible, including while recognition loads. The scanner detects its edges and straightens the image. After two readings agree, the card is added automatically and an **Added** message, sound and supported vibration confirm the save. Remove the card completely from view before presenting another copy, including duplicates.

Recognition runs in the browser and checks the printed name, set and collector number with Scryfall. Artwork downloads are optional display images. An unclear printing stays on screen for another reading and offers **Choose printing**. Recognition details show the actual text and printing information read by the camera. Foil and condition are selected by hand. Camera sessions stop when a bag reaches 30 cards. Bags created under the old limit can still be opened and exported.

## Private cross-device sync (optional)

The first draft uses local browser storage until you configure a Supabase project. To enable manual cloud sync:

1. Create a Supabase project and run `supabase.sql` in its SQL editor. The table is protected by row-level security.
2. Create your email/password user using Supabase Authentication. Disable public signups if this is a personal app.
3. Populate `config.js` using the project URL and publishable (or legacy anon) key. Never use a service-role key. Deploy the site.
4. In Settings, sign in and save to cloud from the first device. On another device, sign in and download the cloud collection before editing. Save whenever you finish sorting. Conflicting cloud versions are rejected; back up local changes before downloading.

Sync is manual in this draft, not real-time; an expired session requires signing in again. Sign-in protects cloud records but does not encrypt the local browser cache. Use a private device.

## Tests

Run `node --test core.test.js camera.test.js`. The app starts empty; no personal CSV is committed.
