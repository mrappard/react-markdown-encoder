// Dev-only playground: `npm run dev`.
// Not published: `package.json#files` only lists the library files.
import react from '@vitejs/plugin-react'
import {defineConfig} from 'vite'

export default defineConfig({
  plugins: [react()],
  root: import.meta.dirname,
  server: {port: 5173}
})
