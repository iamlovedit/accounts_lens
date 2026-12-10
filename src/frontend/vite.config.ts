import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://localhost:5142',
        changeOrigin: true,
      },
    },
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react-vendor',
              test: /node_modules[\\/](react|react-dom|react-router|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: 'antd-icons',
              test: /node_modules[\\/]@ant-design[\\/]/,
              priority: 25,
            },
            {
              name: 'rc-vendor',
              test: /node_modules[\\/](@rc-component|rc-)[\\/]/,
              priority: 22,
            },
            {
              name: 'antd-vendor',
              test: /node_modules[\\/]antd[\\/](?!es[\\/](?:table|qr-code|descriptions|popconfirm|steps)[\\/])/,
              priority: 20,
            },
            {
              name: 'state-vendor',
              test: /node_modules[\\/](@tanstack|zustand)[\\/]/,
              priority: 15,
            },
          ],
        },
      },
    },
  },
})
