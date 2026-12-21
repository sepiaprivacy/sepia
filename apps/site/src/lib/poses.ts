import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { ImageMetadata } from 'astro'
import type { Pose } from '@sepia/brand'

// Vite imports every pose so Astro can optimise it; unused ones never reach the output.
const files = import.meta.glob<{ default: ImageMetadata }>('../../../../packages/brand/assets/sepia-*.png', { eager: true })

export const poses = Object.fromEntries(
  Object.entries(files).map(([path, mod]) => [path.match(/sepia-([a-z]+)\.png$/)![1], mod.default]),
) as Record<Pose, ImageMetadata>

/** Filesystem path of a pose's source PNG, for build-time image generation (OG cards, icons). */
export const posePath = (pose: Pose) => createRequire(join(process.cwd(), 'package.json')).resolve(`@sepia/brand/assets/sepia-${pose}.png`)
