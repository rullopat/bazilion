import { DEFAULT_WEB_PORT, isLoopbackHost } from '@bazilion/api-types'
import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const webHost = process.env.BAZILION_HOST ?? '127.0.0.1'
// One id per build, shared by the page and the web server, so an open tab can tell that the server
// now runs a newer build (src/lib/build.ts). The config is read once for the client and again for
// the server: the first read keeps its id in the environment of the build, for the second.
process.env.BAZILION_BUILD_ID ||= new Date().toISOString()
const build = process.env.BAZILION_BUILD_ID
if (process.env.BAZILION_PUBLIC_ORIGIN && !isLoopbackHost(webHost)) {
  throw new Error('BAZILION_PUBLIC_ORIGIN requires the web dev server to bind loopback only')
}

export default defineConfig({
  define: { __BAZILION_BUILD__: JSON.stringify(build) },
  // The web app binds Bazilion's own port unless BAZILION_HOST/BAZILION_PORT say otherwise.
  server: { host: webHost, port: Number(process.env.BAZILION_PORT ?? DEFAULT_WEB_PORT) },
  resolve: {
    // Start's internals and application routes must share one React/router
    // context even when another workspace package resolves a different version.
    dedupe: ['react', 'react-dom', '@tanstack/react-router'],
  },
  // Order matters: viteReact must follow tanstackStart.
  plugins: [
    tailwindcss(),
    // src/start.ts checks Origin and CSRF for server functions itself.
    tanstackStart({ serverFns: { disableCsrfMiddlewareWarning: true } }),
    viteReact(),
  ],
})
