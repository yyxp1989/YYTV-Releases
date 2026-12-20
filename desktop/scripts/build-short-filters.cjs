const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');
const output = path.resolve(__dirname,'../../.desktop/short-filters');
fs.mkdirSync(output, { recursive: true });
esbuild.buildSync({
  stdin: { contents: "export { VideoUpscaler, ANIME4KJS_SIMPLE_S_2X } from 'anime4k.js';", resolveDir: path.resolve(__dirname,'../..') },
  platform: 'browser', bundle: true, format:'iife', globalName:'YYTVFilters',
  outfile:path.join(output,'anime4k.js'), minify:true,
});
fs.copyFileSync(path.join(__dirname,'../../node_modules/anime4k.js/LICENSE'),path.join(output,'LICENSE'));
