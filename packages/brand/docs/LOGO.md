# Logo

The Sepia Privacy logo is a line-drawn mark of Sepia the cuttlefish: a pointed mantle, scalloped fins on each side,
two eyes and three tentacles. The mark and the wordmark "Sepia Privacy" in Geist (weight 500) are the brand's
official logo. The cartoon mascot (`sepia-*.png`, [SEPIA.md](SEPIA.md)) belongs to the app only: it isn't the logo,
and the marketing site doesn't use it. Even in the app it appears only as a small, static illustration in onboarding
and empty states, never animated and never on the sign-in screens.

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

The app (`apps/app`) uses the same files. `node apps/app/scripts/build-brand-assets.mjs` renders them into the app's
`assets/`: `icon.png` (1024 px, the tile with square corners and no transparency), `adaptive-icon.png` (the paper mark alone inside
Android's safe zone, as large in Android's mask as it is in the tile, on an ink background set in `app.json`), `splash-icon.png` (the tile, on paper, or ink in dark
mode) and `favicon.png` (64 px). It also writes `src/logo.ts`, the mark and lockup geometry, which the app draws with
react-native-svg (`LogoMark`, `LogoLockup` in `apps/app/src/components/Logo.tsx`). Re-run it after `build-logo.mjs`, and then
`node apps/app/store/screenshots/graphics.mjs` for Google Play's icon and feature graphic (the lockup in ink on paper).

In the app the lockup heads every screen outside the app itself (sign-in, register, invites, the sign-in callback, the
pages a link from an email opens, goodbye), stands beside onboarding on wide screens, and tops the navigation rail. The
ink panel beside the sign-in screens draws the site's own field shapes (an envelope, a lens, an empty ring:
`apps/app/src/auth/InkField.tsx`), never the cuttlefish. The mark alone is for the waitlist letter. The cartoon mascot
stays in onboarding and empty states only, small and static.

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
