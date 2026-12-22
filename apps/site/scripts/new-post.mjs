// Start a blog post: pnpm --filter @sepia/site post "My title"
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const title = process.argv.slice(2).join(' ').trim()
const slug = title.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
if (!slug) {
  console.error('Usage: pnpm --filter @sepia/site post "My title"')
  process.exit(1)
}
const now = new Date()
const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
const dir = fileURLToPath(new URL('../src/content/blog/', import.meta.url))
const file = `${dir}${slug}.md`
mkdirSync(dir, { recursive: true })
// 'wx' refuses to overwrite an existing post.
writeFileSync(file, `---
title: ${JSON.stringify(title)}
description: "One or two sentences for the blog index, search results and link previews."
date: ${today}
draft: true
---

Write here.
`, { flag: 'wx' })
console.log(`${file}\nPreview: http://localhost:4321/blog/${slug} (pnpm --filter @sepia/site dev)\nPublish: remove "draft: true" and push to main.`)
