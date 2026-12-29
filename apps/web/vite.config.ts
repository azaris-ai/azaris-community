/// <reference types="vitest/config" />
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { mockApi } from './src/mock/plugin'

const devHost = '127.0.0.1:5173'
const backend = 'http://127.0.0.1:3210'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

/** The chat in shared/ is the hosted product's own code. It asks for what it
 * needs as "@/…": this app's answer in src/host/ wins over a file of the same
 * name in shared/. tsconfig.json says the same for types. */
const sharedCode: Plugin = {
  name: 'shared-code',
  enforce: 'pre',
  resolveId(id) {
    const name = id.startsWith('@/') ? id.slice(2) : /^next\/(link|navigation)$/.test(id) ? id : ''
    if (!name) return
    for (const root of ['./src/host/', './shared/']) for (const end of ['.ts', '.tsx']) {
      const file = here(root + name + end)
      if (existsSync(file)) return file
    }
  },
}

export default defineConfig({
  plugins: [sharedCode, tailwindcss(), react(), {
    name: 'community-license',
    generateBundle() {
      const source = readFileSync(new URL('../../packages/ui/LICENSE', import.meta.url))
      this.emitFile({ type: 'asset', fileName: 'LICENSE.txt', source })
    },
  }, process.env.AZARIS_MOCK ? mockApi() : undefined],
  resolve: { dedupe: ['react', 'react-dom'] },
  // Node 25 has its own localStorage, which hides the test browser's.
  test: { execArgv: ['--no-experimental-webstorage'] },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    cors: false,
    fs: { allow: ['.', here('../../packages/ui')] },
    proxy: {
      '/api/': {
        target: backend,
        changeOrigin: true,
        bypass(req) {
          if (req.headers.host !== devHost) return false
          if (req.headers.origin || req.method !== 'GET') {
            if (req.headers.origin !== 'http://' + devHost) return false
            req.headers.origin = backend
          }
        },
      },
    },
  },
})
