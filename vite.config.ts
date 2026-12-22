import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  root:'apps/web',
  plugins:[react()],
  build:{
    assetsInlineLimit:0,
    outDir:'../../dist/web',
    emptyOutDir:true,
    // Keep the editor engine cacheable across changes to our Markdown UI.
    rolldownOptions:{output:{codeSplitting:{groups:[
      {name:'editor-core', test:/[\\/]@codemirror[\\/](?:state|view)[\\/]/},
    ]}}},
  },
})
