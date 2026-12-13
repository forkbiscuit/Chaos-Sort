# Chaos Sort

A lightweight, responsive Magic: The Gathering physical collection index. No build step or dependencies. Your real inventory is never bundled into the repository.

The interface uses compact collection totals, a searchable card table and storage rows with bag capacity. Import and voice entry are dedicated pages; their pending work is cancelled when closed. The full-screen scanner keeps the camera prominent, with Near Mint as the default and Nonfoil/Foil controls. Colours and spacing use the shared stylesheet tokens.

## Run

Serve the repository using `python3 -m http.server 8000` and visit `http://localhost:8000`. Deploy the same files as a static site (e.g. Vercel, framework preset **Other**). HTTPS is needed for microphone access and file fingerprints outside localhost.

## Sorting workflow

1. Scan up to 30 physical cards into a fresh ManaBox binder and export its CSV.
2. Select Import cards and choose a new bag or an existing location. The preview excludes proxies and list rows by default, checks capacity, and warns about repeat files.
3. Label the physical bag with its app name and confirm the import. Never import the full historical collection as a single bag.
4. Search your collection or paste a decklist to find storage locations. Deck locations separately track genuine cards in assembled decks.
5. Use Voice / search entry to read card names one at a time, pausing between names, or paste one name per line. Matching artwork appears as cards are recognised. Review the batch, correct any unmatched names and verify each printing, finish, condition and quantity. Confirm and add only after comparing against the physical cards. Speech recognition depends on browser support and may use a browser speech service; typed entry is always available. Chrome/Edge on HTTPS or localhost are recommended. Scryfall requests need an internet connection.

## Camera scanning

The camera opens as a dedicated full-screen view, with compact controls and an NM chip at the top. All camera scans use Near Mint condition. The finish toggle offers Nonfoil and Foil. Close or Escape returns to the collection and releases the camera. The preview fills its available area; recognition and removal tracking use the same visible camera crop.

On a phone, open **Scan cards**, choose a bag, select **Next card finish** and tap **Start camera**. Point at an upright card with all four corners visible, including while recognition loads. The scanner straightens the card, waits for two stable camera observations, then checks one OCR reading against Scryfall. An **Added** message, sound and supported vibration confirm that the card has been saved. Remove it completely from view, then present the next card, including duplicates. The empty view needs to be visible briefly (at least 120 ms across multiple observations); there is no multi-second cooldown.

Recognition runs in the browser and checks the printed name, set and collector number with Scryfall. Artwork is an optional thumbnail and cannot block a scan. An unclear printing offers **Choose printing**. Recognition details show the text and printing information read by the camera. Finish is captured at the start of each reading; changing the toggle affects the next reading. **Last card finish** corrects the last saved copy, and **Undo last scan** removes it. Camera sessions stop when a bag reaches 30 cards. Bags created under the old limit can still be opened and exported.

The scanner follows the saved card's image features while it leaves the frame, rather than comparing the table with an old background image. If tracking remains stuck after removal, **Card removed? Resume** appears as an explicit recovery control. A stop, close, interrupted camera or hidden tab cancels pending work. Loading and OCR timeouts leave a restart control. Scans require readable text and an internet connection; the first start downloads the recognition libraries and language model. This is browser OCR, with printing verification when the text is unclear. It cannot identify foil or condition visually.

See [SCANNER_AUDIT.md](SCANNER_AUDIT.md) for the issues addressed, test coverage and measured replay timings.

See [APP_AUDIT.md](APP_AUDIT.md) for collection, import, backup, voice and cloud-client fixes. All inventory changes use a shared save transaction; failed writes leave the current inventory unchanged. Invalid saved data remains available through a recovery Backup JSON download instead of being overwritten. Cloud downloads and restored backups are validated before saving.

Sleeve reflections can break an otherwise clear border. The detector preserves clean outlines and recovers the outside of broken, concave outlines. OCR receives both the original title and a cleaned title strip, then re-reads the collector area or full card if a printing cannot be verified. A later successful reading takes precedence over an earlier bad footer. **Looking for a card** means the camera is running but an outline has not been found; it does not imply that the card was read.

## Automatic cloud sync

The private app is hosted at https://chaos-sort-robert.forkbiscuit.chatgpt.site and uses ChatGPT sign-in. Open the same address with the same account on phone and desktop. GitHub Pages remains the browser-local version.

On the original GitHub Pages app, open Settings and select **Move this collection to cloud**. Keep that tab open, sign in on the new page, and confirm the transfer there. If the browser blocks the transfer window or drops its opener during sign-in, download **Backup JSON** on the old app and use **Restore backup** in the cloud app. No collection data is bundled into source or URLs.

Changes save locally first and sync automatically after a short debounce. The app checks for updates every 12 seconds while visible, when reopened and on reconnect. Keep the page open until **All changes synced** before changing devices; closing a mobile browser can suspend pending requests. The scanner still needs network access for recognition assets and card metadata.

If both devices edit the same starting collection, sync stops and Settings offers explicit version selection. Back up unsynced changes on both devices before choosing. This is collection-level conflict protection, not automatic merging. Cloud updates wait until scanning or entry has finished. Failed writes, invalid payloads and expired sessions preserve local data.

The Worker API scopes each row to verified Sites identity. Writes require same-origin JSON and an atomic revision match. The D1 database is provisioned by `.openai/hosting.json`; ordered schema migrations are in `drizzle/`. `node scripts/build.mjs` embeds the static app and API in `dist/server/index.js` and copies migrations into the deployable archive. The preview uses a separate local SQLite database and simulated identity; preview data is ignored by Git.

The optional legacy Supabase configuration in `config.js` and `supabase.sql` is retained for self-hosting. It is separate from the deployed automatic cloud service.

## Tests

Run `npm test` (Node 22 or later). The app starts empty; no personal CSV or card photos are committed.

After installing Playwright/WebKit as below, run `node app-browser-check.cjs` for the app workflows and injected storage/network failures. Cloud tests are mocked; they do not connect to a configured Supabase account.

For the camera integration check, install Playwright separately (`npm install --no-save playwright` and `npx playwright install --with-deps webkit`). Supply portrait phone photos of Dawnstrike Vanguard (EOE #10) and Memorial Vault (EOE #145):

```sh
node scanner-browser-check.cjs /path/to/dawnstrike.jpeg /path/to/memorial.jpeg
```

The runner uses real OCR and Scryfall metadata, feeds the photos through a canvas video stream in WebKit, deliberately blocks artwork, and exercises a 30-card bag plus recovery cases. It requires `curl` and internet access; downloaded public test resources are cached under `/tmp/chaos-photo-resources`. Set `FLOW_CARD_LIMIT=3` for a shorter recovery-focused run. Replay timings measure the execution machine, not a physical iPhone's autofocus or CPU.

The sleeved Forest (HOB #193) regression uses its original screenshot as the third argument. `REGRESSION_FLOW=1` verifies automatic saving, holding, partial removal, full removal/re-entry, NM and both finishes. `DETECTION_ONLY=1` checks detection and OCR directly; the optional fourth argument is the earlier low-resolution Mountain screenshot. These historical screenshot crops are fixed test inputs; personal images are not committed.

```sh
REGRESSION_FLOW=1 node scanner-browser-check.cjs /path/to/dawnstrike.jpeg /path/to/memorial.jpeg /path/to/forest-screenshot.webp
```
