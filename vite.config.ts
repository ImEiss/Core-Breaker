import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  // Relative paths so the same build works on GitHub Pages, a custom domain or a store package.
  base: './',
  // WebXR needs a secure context, so dev is HTTPS for headset testing over Wi-Fi. `npm run dev:http` turns it off.
  plugins: mode === 'http' || mode === 'test' ? [] : [basicSsl()],
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
}));
