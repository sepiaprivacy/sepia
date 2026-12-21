# Sepia: character bible

The single source of truth for every image of Sepia, the Sepia Privacy mascot. Every image-generation prompt is built
from this file by `scripts/generate-mascot.mjs`. Change the character here, not in prompts.

> **Where Sepia appears:** only in the app, only in onboarding and empty states, as a small static illustration
> (no animation). Never on the sign-in screens, the site, the app icon or anywhere the logo belongs; the logo is the
> line-drawn mark ([LOGO.md](LOGO.md)).

---

## Who Sepia is

Sepia is a **small, round cartoon cuttlefish** who makes data brokers give your information back.

- **Why a cuttlefish:** cuttlefish are the ocean's best disappearing act. They change color and texture to vanish in
  plain sight, which is what Sepia does for you online. And their ink is *sepia*, the brown ink people once wrote
  letters with. Sepia writes your legal letters in its own ink.
- **Personality in one line:** a tiny, polite, very determined cuttlefish who writes stern letters in its own ink and
  then quietly turns invisible.
- **Energy:** earnest and a little bit smug about it. Not slick, not scary, not a spy. Think a helpful librarian who
  also happens to be a master of camouflage.
- **Voice in the app:** short, warm, plain sentences. "I write the letters." "They have 45 days. I'm counting."

---

## Anatomy and proportions

```
          ~~~~~~~~~~~~~      <- Fin: one wavy frill all around the mantle edge (lighter cream-peach)
        /               \
       |    MANTLE       |   <- Mantle (body): a soft rounded egg / gumdrop shape, wider at the bottom,
       |    ◉       ◉    |      ~60% of total height. Small darker sepia spots scattered on top.
       |      ‿‿         |   <- Eyes on the sides of the lower mantle, big, with W-shaped pupils
        \_______________/       (the cuttlefish trademark), a white highlight at 2 o'clock.
          ) ) ) ( ( (        <- Arms: 8 short stubby rounded arms like a little skirt, ~25% of height.
           ))     ((         <- 2 longer feeding tentacles used as "hands" (hold the pen, wave).
```

- **Total silhouette:** chubby, slightly bottom-heavy, reads as a cute blob at 40px.
- **Eyes:** large, glossy, dark sepia iris with the **W-shaped pupil** drawn simply as a soft "w" or wavy smile shape
  inside the eye. Always visible. This is Sepia's signature.
- **Mouth:** none of a real cuttlefish's beak. A tiny curved line below and between the eyes, only for expressions.
- **Cheeks:** two soft peach blush ovals.
- **Hands:** the two longer tentacles act as arms, with rounded tips. Never claws, never suckers drawn in detail.

## Colors (hex)

| Part | Color |
|---|---|
| Mantle base | warm sepia cream `#E9D3B4` |
| Mantle spots / pattern | sepia brown `#8A5A3B` |
| Fin frill | peach `#F2B9A0` |
| Arms and tentacles | slightly deeper cream `#DDBF98` |
| Eyes | dark sepia `#3B2A20`, highlight white |
| Outlines | dark espresso `#2E211A` |
| Brand accent props (pen nib, envelope seal, shield) | Sepia green `#2F7D5B` |
| Ink | sepia brown `#5A3A26` |

**Color-change trick (special poses only):** when camouflaging, the mantle shifts toward the background color with
soft dotted chromatophore patterns, and the outline gets lighter, but the eyes always stay fully visible.

## Props (use sparingly, one per pose)

- **A quill pen** held in a tentacle, nib tipped in sepia ink.
- **An envelope** sealed with a small green wax seal.
- **A small ink pot.**
- **A tiny shield** with a green check.

## Art style

### Style keywords (in every prompt)

```
2D flat vector illustration, kawaii-inspired cartoon mascot, thick rounded dark espresso outlines,
solid color fills, minimal soft cel shading, no gradients, no texture, sticker-ready, clean silhouette,
friendly and cute, children's book charm, consistent character design
```

### Rules

1. Every shape has a thick outline (3–4 px at 512 px). No outline-less flat style.
2. Two-tone shading at most: base color plus one slightly darker shade on the underside.
3. Always one character, centered, full body visible, a little padding around it.
4. Transparent background (`background: transparent`, PNG). No floor, no scene, no text, no watermark.
5. Never: realistic squid or octopus anatomy, suckers drawn in detail, scary eyes, sharp teeth, horror, anime style,
   3D render look, extra limbs beyond 8 arms and 2 tentacles, human clothing.

---

## Base prompt

```
A cute chubby cartoon cuttlefish mascot named Sepia. Soft rounded egg-shaped mantle in warm sepia cream (#E9D3B4)
with a few small sepia brown spots (#8A5A3B) on top, a wavy peach (#F2B9A0) fin frill around the mantle edge,
eight short stubby rounded arms like a little skirt and two slightly longer tentacles used as arms with rounded tips.
Large glossy dark eyes with cute W-shaped pupils and a white highlight, two soft peach blush cheeks, tiny curved
mouth. Thick rounded dark espresso (#2E211A) outlines. [POSE]. [STYLE KEYWORDS]. Single character, full body,
centered, transparent background.
```

## Poses

| File | Where it's used | Pose modifier |
|---|---|---|
| `sepia-neutral` | Default, settings, empty states | neutral friendly expression, small smile, tentacles relaxed at sides, floating upright |
| `sepia-waving` | Onboarding welcome | waving hello with one tentacle raised, open happy smile, eyes squinted with joy |
| `sepia-writing` | "What your agent does", letters | writing a letter with a quill pen held in one tentacle, nib dipped in sepia ink, focused determined face, a small sealed envelope beside it |
| `sepia-thinking` | Quiz screens | thinking pose, one tentacle tip on its chin, eyes looking up, one brow raised, contemplative |
| `sepia-shocked` | The exposure reveal | shocked, eyes very wide, small round open mouth, both tentacles up beside its face, fin frill ruffled, small sweat drop, mantle flushed slightly red-brown |
| `sepia-proud` | Mailbox reveal, authorization signed | proud confident pose, one tentacle giving a thumbs-up gesture, other on its side, confident smirk, one eye winking |
| `sepia-celebrating` | Launch, first deletion | celebrating, both tentacles raised high, huge open grin, sparkly eyes, small ink-splash confetti |
| `sepia-camouflage` | "We make you disappear", empty dashboard | turning nearly invisible: mantle blending to pale see-through with dotted chromatophore pattern, outline faded, only the big happy eyes and smile fully visible, playful |
| `sepia-shield` | Security, privacy promises | holding a small round shield with a green check mark in one tentacle, steady protective expression |
| `sepia-envelope` | Notifications, mailbox | holding up a sealed envelope with a green wax seal, cheerful, presenting it to the viewer |
| `sepia-sleeping` | Agent idle, nothing to do | sleeping peacefully, eyes closed as curved lines, small "zzz", arms curled, floating slightly tilted |
| `sepia-determined` | Escalations, complaints | determined serious face, brows down, puffing up slightly bigger, inking a stern letter, tiny ink cloud behind |
| `sepia-sad` | Errors, refused requests | sad expression, droopy fin, eyebrows angled up, one small tear, tentacles hanging |
| `sepia-pointing` | Tips, call-outs | pointing to the right with one tentacle, open friendly expression, presenter pose |

Also generated:
- `app-icon` — Sepia's face and upper mantle only, centered on a solid Sepia green (`#2F7D5B`) rounded-square
  background, bold and simple, readable at 64 px (opaque).

## Workflow

1. `node scripts/generate-mascot.mjs sheet` makes 4 candidate reference images of the base design
   (`assets/candidates/`). Pick the one that is most "Sepia" and copy it to `assets/reference.png`.
2. `node scripts/generate-mascot.mjs poses` makes every pose with the reference image attached
   (Nano Banana 3 edit), so the character stays consistent. Re-run a single pose with `--only sepia-writing`.
3. Review in `assets/`. Regenerate any pose that drifts from this bible.
