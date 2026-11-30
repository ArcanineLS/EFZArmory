# EFZ Armory

A static reference site for the Project Zomboid mod **Escape From Zomboid Firearms** (Workshop `3824755284`, by Manul),
generated straight from the mod's files.

- **Weapons** – all 163 guns with Project Zomboid stats, searchable and sortable.
- **3D build view** – every gun assembled from its real part meshes; pick a preset or click a slot to swap a part and
  watch ergonomics, recoil, range, capacity, weight and noise update (same formulas as the mod's `TW/Core.lua`).
- **Weapon modding screen** – the mod's in-game layout: part cells around the gun tied to their slots, Vital /
  Functional / Gear filters, named builds saved in the browser, and a shareable link for any build.
- **Game build codes** – *Copy game code* gives the mod's own `TWB2|…` code (paste it in-game under Weapon builds →
  Open… → Build code → Open code); *Paste game code* opens a code from the game's Publish… button on the site.
- **Dawn of the Dead server toggle** – overlays that server's armory terminal (ESS Weaponry): prices for guns, parts,
  magazines and ammo, the DOTD level each gun class unlocks at, and what is not sold.
- **Suggest build** – one click builds the gun for a goal (balanced, lowest recoil, best handling, quiet, biggest
  magazine, lightest), respecting slot rules, conflicts and, with the server toggle on, what the armory sells.
- **Parts** – 2,298 attachments: stats, which guns they fit, which slots take them, what mounts on them, conflicts.
- **Ammo** – 31 calibres, every round with its in-game effect and the guns that fire it.

## Run locally

It is plain HTML/JS with no build step, but it loads JSON and models, so it needs a web server:

    python -m http.server 8765

then open http://localhost:8765.

## Publish on GitHub Pages

Push the repository, then *Settings → Pages → Deploy from a branch → main / root*. `.nojekyll` is already in place.

## Regenerate after a mod update

    python tools/build.py "D:/SteamCMD/steamapps/workshop/content/108600/3824755284/mods"
    cd tools && npm install && node meshopt.mjs

For the Dawn of the Dead layer: `python tools/build_dotd.py "<...>/3822887316/mods/SA_ESS_Weaponry"` (writes
`data/dotd.json`; delete that file to hide the toggle).

Needs Python 3 with `numpy` and `Pillow`, and Node.js. `build.py` writes `data/data.json`, converts each part's FBX to
a quantized GLB in `models/`, and shrinks textures and icons to WebP (`tex/`, `icons/`). `meshopt.mjs` then compresses
the GLBs. Add `--data-only` to rebuild just the JSON.

## Layout

    index.html, css/, js/app.js   the site
    data/data.json                weapons, parts, slot filters, calibres
    models/ tex/ icons/           converted game assets (~200 MB)
    vendor/                       three.js r170 + meshopt decoder
    tools/                        the generator

## Credits

Unofficial fan reference. The mod is by Manul; models, textures and item names come from the mod and belong to their
respective owners. Check with the mod author before publishing the converted assets publicly.
