import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = import.meta.dirname;
const isGitHubPages = process.env.GITHUB_PAGES === 'true';
const isStaticMode = process.env.VITE_STATIC_MODE === 'true' || isGitHubPages;

function copyDataForStaticBuild(): Plugin {
  return {
    name: 'copy-fy2027-data-for-static-build',
    apply: 'build',
    closeBundle() {
      if (!isStaticMode) return;
      const srcDir = path.join(rootDir, 'data');
      const outDir = path.join(rootDir, 'dist', 'data');
      fs.mkdirSync(outDir, { recursive: true });
      for (const file of [
        'icd10cm-fy2027.tsv',
        'icd10cm-fy2027-rules.json',
        'icd10cm-fy2027-manifest.json',
      ]) {
        const from = path.join(srcDir, file);
        if (fs.existsSync(from)) {
          fs.copyFileSync(from, path.join(outDir, file));
        }
      }
    },
  };
}

export default defineConfig({
  base: isGitHubPages ? '/Medical-code/' : '/',
  plugins: [react(), tailwindcss(), copyDataForStaticBuild()],
  resolve: {
    alias: {
      '@': path.resolve(rootDir, 'src'),
    },
  },
  server: {
    port: 3000,
    host: '0.0.0.0',
  },
});
