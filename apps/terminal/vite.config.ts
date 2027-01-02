/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// Served by the venue Relay at /terminal/ on the LAN; installable and offline-first.
export default defineConfig({
  base: '/terminal/',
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
        name: 'Tably Terminal',
        short_name: 'Terminal',
        description: 'Tably staff point of sale',
        theme_color: '#0F766E',
        background_color: '#ffffff',
        display: 'standalone',
        orientation: 'any',
        start_url: '/terminal/',
        scope: '/terminal/',
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
      },
      workbox: {
        navigateFallback: '/terminal/index.html',
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
      },
    }),
  ],
  server: {
    port: 5175,
    strictPort: true,
    // Phase 1: the terminal calls the cloud API directly; phase 2 goes through the Relay.
    proxy: { '/api': process.env.VITE_API_PROXY ?? 'http://127.0.0.1:4000' },
  },
  test: {
    environment: 'happy-dom',
    setupFiles: ['fake-indexeddb/auto'],
  },
});
