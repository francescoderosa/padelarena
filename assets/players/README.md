# Player images

Add optional WebP files in this directory using the player's exact `id` from the
stored roster:

To inspect the ids in the browser console, run:

```js
JSON.parse(localStorage.getItem('padelRanking_v2')).players
```

- `<id>_full.webp`: transparent full-body image, used in ranking and match/result views.
- `<id>_closeup.webp`: close-up image, used in the Roster circular avatar.
- `<id>_complete.webp`: optional complete image, used in the player detail modal.

The `_raw.webp` files are original-resolution backups and are not loaded by the app.

Recommended source preparation:

- Export each view as a separate PNG; do not upload the combined two-panel example.
- Keep the full-body image transparent and centered, with the feet visible.
- Use a square canvas for close-ups and keep the face centered.
- The app does not upload, edit, or replace these files. Missing files use the
  player's emoji, so images can be added progressively.

## Normalize full-body images

Before conversion, PNG `*_full.png` sources can be normalized to a shared `704x1024` transparent
canvas, with the visible character set to `1024px` high. The Brawl generator in
`scripts/generate_brawl_assets.py` uses the same dimensions:

```bash
python3 normalize_full_images.py
```

The originals are unchanged. Output files are written to `normalized/`.

To convert PNG sources to the WebP files used by the app:

```bash
python3 scripts/resize-player-images.py
```
