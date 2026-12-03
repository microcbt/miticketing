import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://127.0.0.1:8000' } },
  preview: { proxy: { '/api': 'http://127.0.0.1:8000' } },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              debugName: 'vendor-chunks',
              name(moduleId) {
                if (/node_modules[/\\](react|react-dom|scheduler)[/\\]/.test(moduleId)) {
                  return 'react-vendor';
                }
                if (/node_modules[/\\](react-router|react-router-dom)[/\\]/.test(moduleId)) {
                  return 'router-vendor';
                }
                return null;
              },
            },
          ],
        },
      },
    },
  },
});
