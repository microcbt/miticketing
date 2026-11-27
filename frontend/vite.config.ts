import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:8000' } },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{
            name(moduleId) {
              return /node_modules[/\\](react|react-dom|scheduler)[/\\]/.test(moduleId)
                ? 'react-vendor' : null;
            },
          }],
        },
      },
    },
  },
});
