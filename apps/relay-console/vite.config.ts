/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The Relay console (design relay-console-overview), served by the Relay at /console/ on the venue PC.
export default defineConfig({
  base: '/console/',
  plugins: [react(), tailwindcss()],
  server: {
    port: 5177,
    strictPort: true,
    proxy: { '/relay': process.env.VITE_RELAY_PROXY ?? 'http://127.0.0.1:4100' },
  },
  test: {
    environment: 'happy-dom',
  },
});
