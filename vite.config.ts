import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalizedId = id.replace(/\\/g, '/');
          // Split static PixiJS scene/assets code without pulling in its lazy renderer or bitmap-font chunks
          if (
            (normalizedId.includes('/node_modules/pixi.js/lib/scene/') &&
              !normalizedId.includes('/text-bitmap/')) ||
            normalizedId.includes('/node_modules/pixi.js/lib/assets/')
          ) {
            return 'pixi';
          }
          return undefined;
        },
      },
    },
  },
});
