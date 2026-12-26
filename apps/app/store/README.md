# What the stores get

Everything App Store Connect and Play Console ask for, in one folder with the code it describes, so a change to the app and a
change to what we say about it are one commit. The rules behind it: [docs/store-review.md](../../../docs/store-review.md). The order
of the steps: [docs/mobile-release.md](../../../docs/mobile-release.md). `test/store.test.ts` holds it to the code and to the stores'
limits.

| File | What | How it gets there |
|---|---|---|
| `privacy.json` | What the app collects. The one source for the iPhone app's privacy manifest and both privacy forms | `app.config.js`, and the next line |
| `privacy.md` | The answers for "App Privacy" and "Data safety", written from it by `node apps/app/scripts/store-privacy.mjs` | typed into both forms |
| `apple.json`, `apple-review-notes.txt` | Name, subtitle, description, keywords, what's new, links, categories, age rating, review notes | `eas metadata:push` ([EAS Metadata](https://docs.expo.dev/eas/metadata/), App Store only) |
| `store.config.js` | Puts them together with what may not be in the repo: our contact for App Review, the company's name, the demo account's key | the same command |
| `google/en-US/` | Title, short and full description, what's new, in the folder names fastlane uses. Expo has nothing for Google's texts | copied into Play Console |
| `google/app-access.txt` | How a reviewer signs in | copied into Play Console |
| `answers.md` | Every other question of both consoles, with its answer | typed in |
| `screenshots/` | The pictures and the scripts that make them | uploaded by hand |

## Pictures

```sh
DATABASE_URL=postgres://… apps/app/store/screenshots/shots.sh
```

It starts a throwaway API with the reviewers' demo account in it, builds the app, signs in on two simulators by typing, as a reviewer would, and
puts each screen in a plain frame with one line of text. Everybody and every company in the pictures is made up. Run it again
when a screen in the listing changes, look at every picture, and commit them.

- `ios/1320x2868` is the 6.9-inch iPhone, `ios/1206x2622` the size Apple requires
  ([sizes](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/)). Apple scales them for the others.
- **`android/1080x2340` are drafts, not for upload.** They are the iPhone's screens without the clock. Google wants the app as it is on Android: take the six
  screens of `frame.mjs` on an emulator with the demo account (`adb exec-out screencap -p > home.png`, and so on), then `shots.sh --android <folder>`.
- `android/feature-graphic.png` (1024 x 500) and `android/icon-512.png` are drawn from the logo by `node apps/app/store/screenshots/graphics.mjs`.
- `capture.sh <simulator> <folder> testDeleteTheAccount` deletes the demo account from inside the app and signs in to the new one.

**No iPad for now** (`supportsTablet: false`): the app was only looked at on an iPad in the iPhone's own frame (iPad Air simulators), and Apple does not let an app that was sold for the iPad stop
supporting it. An iPhone app still runs on an iPad in its own frame, and App Review may use one. Turning it on needs a look at every
screen, the wide layout in both directions, and pictures at 2064 x 2752.
