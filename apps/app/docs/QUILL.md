# Quill, the Broker Hub guide

Quill is a small hedgehog postie who writes your letters.

- **Why a hedgehog:** it protects itself by curling up behind its spines. That is the product: you, made a lot
  harder to sell.
- **Why "Quill":** a hedgehog's spines are quills, and a quill is a pen. Quill writes the deletion letters.
- **The satchel:** Broker Hub green, with an envelope poking out. The letters go out from your own private mailbox.

## Personality

Calm, warm, a little dry. Quill is on your side and slightly indignant on your behalf, never preachy, never scary.
Quill speaks rarely and briefly ("Hi, I'm Quill. I write the letters."), in the first person, and never about legal
details: the screens carry the facts, Quill carries the feeling.

## Look

Flat vector, thick rounded dark-brown outlines (`#3A2A20`), solid fills. A spiky warm-brown hood of 12 spines
(`#6E4A33`, lighter inner layer `#93694B`) frames a round cream face and body (`#F6E7D2`, belly `#FCF4E8`). Small
round ears with pink insides, big glossy black eyes with a white highlight at 2 o'clock, a dark button nose, pink
blush. The green satchel strap runs across the body to a bag at the right hip. The outline keeps Quill readable on
both light and dark backgrounds.

## Poses (`src/guide/Quill.tsx`)

| Pose | Used for | What changes |
|---|---|---|
| `waving` | Welcome, sign-in, notifications | Right arm up with motion lines; gentle side-to-side wiggle |
| `thinking` | Quiz questions, "creating your mailbox", empty states | Eyes glance up, one brow raised, hand to chin, thought bubbles |
| `shocked` | The gut-punch reveal | Spines bristle out, wide eyes, "O" mouth, arms up, sweat drop, quick shake |
| `proud` | "What your agent does", mailbox reveal, "nothing needs you" | Happy closed eyes, hands on hips, a gold sparkle |
| `celebrating` | Launch | Arms up, open smile, confetti; a small hop |
| `neutral` | Name, approve | Friendly default |

`<Quill pose size />` pops in with a spring on every pose change and breathes gently; all motion is skipped when
the OS asks for reduced motion. Quill is decorative (hidden from screen readers); what Quill "says" is ordinary
on-screen text. `<QuillArt>` is the static SVG; `assets/icon.png` and `assets/favicon.png` are the same drawing
(waving) on Broker Hub green, rendered to PNG.
