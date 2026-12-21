// Where paper meets ink. No rule between scenes: the ink side creeps into the paper side as a front warped by 2D
// noise (so it bulges and folds rather than stepping), with droplets thrown ahead of it as metaballs that merge in as
// it arrives. The edge feathers into the paper as a density ramp of glyphs, the way ink wicks into fibre, and a few
// words of the law show through the wet ink. The front advances as you scroll past.

import { atlas, INK, LEGAL, noise, PAPER, RAMP, rng, SEPIA, sstep, type Atlas } from './glyphs'
import { fit, monoReady, motion, passProgress, whileVisible } from './engine'

export function edges() {
  document.querySelectorAll<HTMLCanvasElement>('canvas[data-edge]').forEach(edge)
}

interface Drop { c: number; k: number; r: number; at: number }

function edge(canvas: HTMLCanvasElement, n: number) {
  // paper-ink: the ink is below and creeps up. ink-paper: the ink is above and runs down.
  const inkBelow = canvas.dataset.edge === 'paper-ink'
  let w = 0, h = 0, dpr = 1, A: Atlas | undefined, ctx: CanvasRenderingContext2D | undefined
  let cols = 0, rows = 0, cell = 12
  let drops: Drop[] = []
  const seed = 31 + n * 17

  const layout = () => {
    cell = w < 700 ? 9 : 11
    cols = Math.ceil(w / cell)
    rows = Math.ceil(h / cell)
    const r = rng(seed)
    // Droplets thrown ahead of the front: metaballs that merge into it as it arrives.
    drops = Array.from({ length: Math.round(cols / 7) }, () => ({
      c: r() * cols, k: rows * (0.25 + r() * 0.55), r: 0.9 + Math.pow(r(), 2) * 3.2, at: r() * 0.7,
    }))
  }

  const draw = (time: number, p: number) => {
    if (!A || !ctx) return
    const t = time / 1000
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    ctx.fillStyle = PAPER
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = INK
    // The front, in rows from the ink side, warped by 2D noise so it bulges and folds instead of stepping.
    const front = rows * (0.22 + 0.3 * p)
    const cs = Math.ceil(cell * dpr) + 1
    for (let k = 0; k < rows; k++) {
      const r = inkBelow ? rows - 1 - k : k
      const y = (r * cell + cell / 2) * dpr
      for (let c = 0; c < cols; c++) {
        const warp = (noise(c * 0.045 + seed, k * 0.09 + t * 0.07) - 0.5) * rows * 0.5 + (noise(c * 0.16, k * 0.2 - t * 0.2) - 0.5) * 3
        let v = (front + warp - k) / 2.2
        if (v < -3) {
          let m = 0
          for (const d of drops) {
            const g = sstep(d.at, d.at + 0.3, p)
            if (g <= 0) continue
            const dc = c - d.c, dk = (k - d.k) * 1.15
            const q = dc * dc + dk * dk
            if (q < 40) m += (d.r * d.r * g) / (q + 0.01)
          }
          v = Math.max(v, m - 1)
        }
        if (v < -1.1) continue
        const x = (c * cell + cell / 2) * dpr
        const hsh = Math.sin(c * 12.9898 + k * 78.233 + seed) * 43758.5453
        const rnd = hsh - Math.floor(hsh)
        if (v > 0.25) {
          ctx.globalAlpha = 1
          ctx.fillRect(c * cell * dpr, r * cell * dpr, cs, cs)
          // Near the edge, a letter or two of the law shows through the wet ink.
          if (v < 2.2 && rnd > 0.9) {
            const ch = LEGAL[(c + k * 7) % LEGAL.length]!
            if (ch !== ' ') { ctx.globalAlpha = 0.45; A.stamp(ctx, A.index(ch), 0, x, y) }
          }
          continue
        }
        // Feathered edge: ink wicking into the paper, as a density ramp of glyphs.
        const D = sstep(-1.1, 0.25, v)
        if (D < 0.1) continue
        const idx = Math.min(RAMP.length - 1, Math.floor(D * RAMP.length))
        ctx.globalAlpha = 0.3 + D * 0.7
        A.stamp(ctx, A.index(RAMP[idx]!), rnd > 0.97 ? 2 : 1, x, y)
      }
    }
    ctx.globalAlpha = 1
  }

  monoReady.then(() => {
    ctx = fit(canvas, (nw, nh, nd) => {
      w = nw; h = nh; dpr = nd
      layout()
      A = atlas(LEGAL + RAMP, [PAPER, INK, SEPIA], w < 700 ? 9 : 11, dpr, 560)
      if (!motion) draw(0, 0.7)
    }, 1.75)
    whileVisible(canvas, (time) => draw(time, passProgress(canvas, 1.0, 0.1)))
  })
}
