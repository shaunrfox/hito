# Hito

A tiny hitomezashi generator. Type a word across and a word down, and the stitch pattern draws itself.

Each character turns its row or column "on" or "off." Vowels, even digits, spaces, and math symbols are on. Everything else is off. The stitch flips on every other row and column.

## Modes

- Switch with the **Edit | Print** toggle at the top right.
- **Edit** is the original view. Type straight onto the letters across the top and down the side.
- **Print** puts the same layout on a 5 × 7 card (4 × 6 is turned off for now), portrait or landscape. You can keep typing on the card. The pattern prints at 3/16 in cells. Long words shrink it, by up to 20%. Past that, the card is full: typing stops, and a short note suggests a smaller margin or a bigger card. Pick a style: Plain, Running stitch, Seeds, Petals, or Framed. All use the original colors. Press **Print card** to print. Only the card prints, at its real size.

## Links

The URL keeps the current card, so a refresh opens the same thing and a link can be shared. Values that match the default are left out.

| Parameter | Values | Default |
| --- | --- | --- |
| `mode` | `print` | edit |
| `across` | the word across the top | `HITOMEZASHI` |
| `down` | the word down the side | `HITOMEZASHI` |
| `size` | `5x7` (`4x6` is off for now) | `5x7` |
| `orientation` | `portrait`, `landscape` | `portrait` |
| `margin` | inches, in steps of 0.125, from 0.125 to 1 | `0.25` |
| `style` | `plain`, `running`, `seeds`, `petals`, `framed` | `plain` |

Example: `?mode=print&across=Hello&down=World`

## Run it

```sh
npm install
npm run dev
```

Needs Node 22.18 or newer. Everything comes from npm, with no accounts or keys.

There are three pages. Each builds to its own folder:

| Page | Run it | Build it | What you get |
| --- | --- | --- | --- |
| Hito, the live site | `npm run dev` | `npm run build` | `dist/`, a static site for `/hito/` |
| The test print shop | `npm run dev:shop` | `npm run build:shop` | `dist-shop/`, a static site for any address |
| The trial page | `npm run dev:trial` | `npm run build:trial` | `dist-trial/index.html`, one file to open with a double-click |

`npm run build:all` builds all three. The built shop needs a web server, because browsers block its scripts when it is opened from disk: `npm run preview:shop` serves it. Neither the shop nor the trial page loads anything from another site.

Run the tests with `npm test`. Some skip themselves if Playwright or `pdftoppm` (poppler-utils) is missing, and say so.

## Files for a print lab

```sh
node tools/print-file.mjs Olivia Noah --size 8x10 --out prints
node tools/print-file.mjs Olivia Noah --layout lettered --rule hito --style petals
```

This writes two files at the exact paper size: a 300 dpi PNG to send to the lab, and a vector PDF. It reads the names back from the picture's pixels first, and writes nothing if they do not match. It needs `pdftoppm` (poppler-utils). Run it with `--help` for the sizes, layouts, colors, bleed, and JPEG.

- The PNG and JPEG carry an sRGB color profile. A lab that prints in Adobe RGB converts from it.
- Names print as outlines, in any script the fonts below cover, so the lab needs no fonts. A letter that no font has stops the print and is named in the message.
- A print with cells under 1.5 mm is refused. `sizesFor` in `src/print/art.ts` tells which sizes fit two names.

In a browser, `src/print/` does the same up to the SVG and the PDF. `makeLetterer(fromUrl(base))` fetches fonts from `base`, a copy of `node_modules/@fontsource-variable`.

## Deploy

GitHub Pages serves the `gh-pages` branch at https://shaunfox.com/hito/. The build uses the base path `/hito/`.

```sh
npm run build
git worktree add /tmp/hito-pages gh-pages
rsync -a --delete --exclude .git dist/ /tmp/hito-pages/
touch /tmp/hito-pages/.nojekyll
cd /tmp/hito-pages && git add -A && git commit -m "Deploy" && git push origin gh-pages
cd - && git worktree remove /tmp/hito-pages
```

## Stack

Vite, React, and TypeScript, with plain CSS. The print preview is in `src/print/Preview.tsx`.

For lab files: [HarfBuzz](https://github.com/harfbuzz/harfbuzzjs), [bidi-js](https://github.com/lojjic/bidi-js), and [woff2-encoder](https://github.com/itskyedo/woff2-encoder), all MIT. The fonts are Source Code Pro, Source Sans 3, Noto Sans, and Noto Emoji, all under the [SIL Open Font License 1.1](https://openfontlicense.org), which allows selling prints made with them. If the site serves the font files, it must serve their license files too.
