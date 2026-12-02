import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

function pwaServiceWorkerPlugin() {
  let outDir = 'dist';
  let assets = [];

  return {
    name: 'laundry-time-pwa-sw',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    generateBundle(_, bundle) {
      assets = Object.keys(bundle)
        .filter(file => !file.endsWith('.map'))
        .sort()
        .map(file => `./${file}`);
    },
    closeBundle() {
      const swPath = resolve(outDir, 'sw.js');
      const swSource = readFileSync(swPath, 'utf8');
      const version = createHash('sha256')
        .update(assets.join('|'))
        .digest('hex')
        .slice(0, 10);
      const assetList = assets.map(asset => `  ${JSON.stringify(asset)},`).join('\n');
      const updated = swSource
        .replace('__SW_VERSION__', version)
        .replace('  /* __PRECACHE_ASSETS__ */', assetList);
      writeFileSync(swPath, updated, 'utf8');
    },
  };
}

// Three.js only loads with the 3D scene (see src/scene-host.js). Its core and WebGL renderer
// go into separate chunks so each stays under Vite's 500 kB warning and downloads in parallel.
function threeChunks(id) {
  if (!id.includes('/node_modules/three/')) return undefined;
  return id.includes('/three/build/three.core.') ? 'three-core' : 'three-renderer';
}

export default defineConfig({
  plugins: [pwaServiceWorkerPlugin()],
  build: {
    rollupOptions: {
      output: { manualChunks: threeChunks },
    },
  },
});
