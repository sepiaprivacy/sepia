// Sepia Privacy's public website (sepiaprivacy.com). Static output, served by the production Caddy (deploy/Caddyfile).
import { defineConfig } from 'astro/config'
import sitemap from '@astrojs/sitemap'

export default defineConfig({
  site: 'https://sepiaprivacy.com',
  output: 'static',
  trailingSlash: 'never',
  build: { format: 'file', inlineStylesheets: 'always' },
  server: { port: 4321 },
  devToolbar: { enabled: false },
  prefetch: false,
  // Legal drafts are noindex until counsel signs off, so they stay out of the sitemap too.
  integrations: [sitemap({ filter: (page) => !/\/(404|privacy|terms)$/.test(page) })],
  image: { responsiveStyles: false },
})
