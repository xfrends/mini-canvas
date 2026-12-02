// @ts-check
import { defineConfig } from 'astro/config';
import node from '@astrojs/node';

// Full SSR with the standalone Node adapter: one Node process serves the UI + API.
export default defineConfig({
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  // Listen on loopback only; a reverse proxy is the only way in from the network.
  server: { host: '127.0.0.1', port: 4321 },
  // Listening stays on loopback; a reverse proxy may put the app on a domain (see README).
  // Astro's form origin check is off because it compares against Request.url, which Astro can
  // only build correctly for hosts known at build time. src/middleware.ts does the cross-site
  // check instead, against the Host header, for every state-changing request.
  security: { checkOrigin: false, allowedDomains: [{ hostname: '127.0.0.1' }, { hostname: 'localhost' }] },
  devToolbar: { enabled: false },
});
