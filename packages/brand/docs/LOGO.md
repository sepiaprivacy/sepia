# Logo

The Sepia Privacy logo is a line-drawn mark of Sepia the cuttlefish: a pointed mantle, scalloped fins on each side,
two eyes and three tentacles. The mark and the wordmark "Sepia Privacy" in Geist (weight 500) are the brand's
official logo. The cartoon mascot (`sepia-*.png`, [SEPIA.md](SEPIA.md)) belongs to the app only: it isn't the logo,
and the marketing site doesn't use it.

## Files

All in `packages/brand/assets/`, written by `node packages/brand/scripts/build-logo.mjs`. Don't edit the SVGs by hand;
change the paths in the script and run it again.

| File | Use |
| --- | --- |
| `logo-mark.svg` | The mark in ink (#1F1B18), for paper or light backgrounds. |
| `logo-mark-light.svg` | The mark in paper (#F1EEE7), for ink or dark backgrounds. |
| `logo-lockup.svg` | Mark and wordmark side by side, ink. The wordmark is outlined, so it needs no font. |
| `logo-lockup-light.svg` | The same lockup in paper, for dark backgrounds. |
| `logo-tile.svg` | The mark in paper on a rounded ink square: favicons, app icons, avatars. |

The site serves `logo-tile.svg` as `/favicon.svg`, with PNG fallbacks at `/favicon.png` (64 px) and
`/apple-touch-icon.png` (180 px, square corners, since iOS applies its own mask). The OG cards use `logo-mark.svg`.

## Using it

- **Two colours only.** Ink on light, paper on dark. No sepia, no gradients, no outlines or shadows added to the mark.
- **Clear space.** Keep at least a quarter of the mark's height empty on every side.
- **Smallest size.** The mark at 16 px is only legible as the tile; use the plain mark at 20 px or more. Use the
  lockup at 24 px tall or more.
- **Don't** redraw the mark, change its stroke weight (except as the tile does), stretch it, rotate it, set the
  wordmark in another typeface, or put the mark inside a different shape.
- **In running text** the name is always "Sepia Privacy" in full. "Sepia" alone is fine once the context is set.
- **Self-hosted copies.** The code is MIT-licensed; the name and the logo are not. A copy run for other people should
  use its own name and mark.
