import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// https://vite.dev/config/
export default defineConfig({
  define: {
    'process.env': {}
  },
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_TARGET || process.env.API_TARGET || 'http://localhost:3001',
        changeOrigin: true
      },
      '/hubspot/callback': {
        target: process.env.VITE_API_TARGET || process.env.API_TARGET || 'http://localhost:3001',
        changeOrigin: true,
        rewrite: (path) => path.replace('/hubspot/callback', '/api/auth/hubspot/callback')
      }
    }
  },
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks: {
          reactVendor: ['react', 'react-dom', 'react-router-dom'],
          uiVendor: ['lucide-react'],
          utilsVendor: ['axios']
        }
      }
    }
  }
});
