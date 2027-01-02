/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// Served by the venue Relay at /kds/ on the LAN.
export default defineConfig({
  base: '/kds/',
  // Its own for each part of the browser tests that run at the same time (apps/hq/e2e/fresh.mjs).
  ...(process.env.VITE_CACHE_DIR ? { cacheDir: process.env.VITE_CACHE_DIR } : {}),
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      // Behind a sign-in page (Cloudflare Access on a private copy) the manifest needs the page's cookies too.
      useCredentials: true,
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'Tably Kitchen Display',
        short_name: 'KDS',
        description: 'Tably kitchen display',
        theme_color: '#0B0F14',
        background_color: '#0B0F14',
        display: 'standalone',
        orientation: 'landscape',
        start_url: '/kds/',
        scope: '/kds/',
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
      },
      workbox: {
        navigateFallback: '/kds/index.html',
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
      },
    }),
  ],
  server: {
    port: 5176,
    strictPort: true,
    // Phase 1: the KDS talks to the cloud API directly; phase 2 goes through the Relay.
    proxy: { '/api': process.env.VITE_API_PROXY ?? 'http://127.0.0.1:4000' },
  },
  test: {
    environment: 'happy-dom',
  },
});
