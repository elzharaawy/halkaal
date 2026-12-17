/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// Served by the venue Relay at /kds/ on the LAN.
export default defineConfig({
  base: '/kds/',
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'Tably Kitchen Display',
        short_name: 'KDS',
        description: 'Tably kitchen display',
        theme_color: '#0F766E',
        background_color: '#ffffff',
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
  server: { port: 5176, strictPort: true },
  test: {
    environment: 'happy-dom',
  },
});
