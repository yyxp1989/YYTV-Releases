const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');
const output = path.resolve(__dirname,'../../.desktop/short-filters');

// anime4k.js 1.1.9 ships generated shader modules. Fail closed on upstream
// changes so the standalone highlight pass can never be silently dropped.
function replaceOnce(source, match, replacement) {
  if (source.split(match).length !== 2) throw Error('请核对 Anime4K 着色器接口：' + match);
  return source.replace(match, () => replacement);
}

// SIMPLE_S_2X computes the 5x5 luminance maximum before restoration. Use
// that same texture at the same UV in the 2x output pass, before resampling.
// This avoids a full-size floating-point write/read and its extra rounding.
function fuseHighlights(source) {
  const program = source.match(/this\.(program_\d+)_conv2d_last_tf_TextureLocation =/)?.[1];
  if (!program) throw Error('未找到 Anime4K 超分输出程序');
  if (source.includes('gl.uniform1i(this.' + program + '_conv2d_last_tf1_TextureLocation')) {
    throw Error('请核对 Anime4K 超分纹理绑定');
  }
  const sampler = 'uniform sampler2D conv2d_last_tf;';
  const location = `this.${program}_conv2d_last_tf_TextureLocation =`;
  const size = `gl.uniform2f(this.${program}_conv2d_last_tf_SizeLocation, conv2d_last_tf.width, conv2d_last_tf.height);`;
  const done = `this.${program}_intermediate_texture_cached_width = conv2d_last_tf.width * 2;`;
  const width = 'width: conv2d_last_tf.width * 2,';
  source = replaceOnce(source, sampler, 'uniform sampler2D STATSMAX;\n' + sampler);
  source = replaceOnce(source, 'gl_FragColor = vec4(c0, c1, c2, c3) + MAIN_tex(MAIN_pos);', `
    vec4 pixel = vec4(c0, c1, c2, c3) + MAIN_tex(MAIN_pos);
    float luma = dot(vec4(0.299, 0.587, 0.114, 0.0), pixel);
    float peak = texture2D(STATSMAX, MAIN_pos).x;
    gl_FragColor = vec4(pixel.rgb - (luma - min(luma, peak)), 1.0);`);
  source = replaceOnce(source, location, `
    this.peakLocation = gl.getUniformLocation(this.${program}, "STATSMAX");
    ${location}`);
  source = replaceOnce(source, size, `${size}
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, textures.get("STATSMAX").texture);
    gl.uniform1i(this.peakLocation, 2);`);
  source = replaceOnce(source, done, `
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE1);
    ${done}`);
  const output = source.indexOf(done);
  return source.slice(0, output) + replaceOnce(source.slice(output), width, 'highlightsClamped: true, ' + width);
}

const highlights = {
  name: 'short-player-highlights',
  setup(build) {
    build.onLoad({ filter: /Anime4K_Upscale_CNN_x2_S\.mjs$/ }, ({ path }) =>
      ({ contents: fuseHighlights(fs.readFileSync(path, 'utf8')) }));
    build.onLoad({ filter: /Anime4K_Clamp_Highlights\.mjs$/ }, ({ path }) => {
      const hook = 'hook_PREKERNEL(textures, framebuffer) {';
      return { contents: replaceOnce(fs.readFileSync(path, 'utf8'), hook,
        hook + '\nif (textures.get("PREKERNEL")?.highlightsClamped) return;') };
    });
  },
};

async function bundle() {
  fs.mkdirSync(output, { recursive: true });
  const result = await esbuild.build({
    stdin: { contents: "export { VideoUpscaler, ANIME4KJS_SIMPLE_S_2X } from 'anime4k.js';", resolveDir: path.resolve(__dirname,'../..') },
    platform: 'browser', bundle: true, format:'iife', globalName:'YYTVFilters',
    plugins:[highlights], minify:true, write:false,
  });
  const script = result.outputFiles[0].text;
  if (script.split('highlightsClamped').length !== 3) throw Error('Anime4K 高光处理未正确合并');
  fs.writeFileSync(path.join(output,'anime4k.js'), script);
  fs.copyFileSync(path.join(__dirname,'../../node_modules/anime4k.js/LICENSE'),path.join(output,'LICENSE'));
}

bundle().catch(error => { console.error(error); process.exitCode = 1; });
