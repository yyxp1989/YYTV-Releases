const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../../.desktop');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function buildMedia() {
  const version = '8.0.1';
  const file = 'ffmpeg-' + version + '.tar.xz';
  const url = 'https://ffmpeg.org/releases/' + file;
  const digest = '05ee0b03119b45c0bdb4df654b96802e909e0a752f72e4fe3794f487229e5a41';
  const output = path.join(root, 'media-tools');
  const work = path.join(root, 'media-build');
  const archive = path.join(work, file);
  const stamp = path.join(output, 'build-id');
  const tools = ['ffmpeg','ffprobe'];
  if (fs.existsSync(stamp) && fs.readFileSync(stamp,'utf8') === hash(__filename) &&
      tools.every(t => fs.existsSync(path.join(output, t)))) return;
  fs.mkdirSync(work, { recursive:true });
  fs.mkdirSync(output, { recursive:true });
  if (!fs.existsSync(archive) || hash(archive) !== digest) {
    execFileSync('/usr/bin/curl', ['-fsSL','--retry','2','--max-time','180',url,'-o',archive]);
  }
  if (hash(archive) !== digest) throw Error('FFmpeg 源码校验失败');
  const cwd = fs.mkdtempSync(path.join(work, 'build-'));
  const run = (cmd, args) => execFileSync(cmd, args, { cwd, stdio:'inherit', env: { ...process.env, MACOSX_DEPLOYMENT_TARGET:'12.0' } });
  try {
    run('/usr/bin/tar', ['-xf',archive,'--strip-components=1']);
    run('./configure', ['--arch=arm64','--disable-autodetect','--disable-network','--disable-doc','--disable-debug',
      '--disable-ffplay','--disable-avdevice','--disable-everything','--enable-ffmpeg','--enable-ffprobe',
      '--enable-protocol=file,fd,pipe','--enable-demuxer=mpegts,mov,aac,mp3,matroska,h264,hevc',
      '--enable-muxer=mp4,null','--enable-parser=h264,hevc,aac,ac3,mpegaudio',
      '--enable-bsf=aac_adtstoasc,h264_mp4toannexb,hevc_mp4toannexb,extract_extradata',
      '--enable-decoder=h264,hevc,aac,ac3,mp3,opus','--enable-encoder=wrapped_avframe,pcm_s16le',
      '--enable-filter=scale,aresample,format,aformat,null,anull']);
    run('/usr/bin/make',['-j8',...tools]);
    for (const tool of tools) {
      run('/usr/bin/lipo',[tool,'-verify_arch','arm64']);
      fs.copyFileSync(path.join(cwd,tool),path.join(output,tool));
    }
    fs.copyFileSync(path.join(cwd,'COPYING.LGPLv2.1'), path.join(output,'COPYING.LGPLv2.1'));
    fs.writeFileSync(path.join(output,'SOURCE.txt'),'FFmpeg ' + version + ' (LGPL v2.1 or later)\n' + url + '\nSHA256 ' + digest + '\nBuild: desktop/scripts/build-media.cjs\n');
    fs.writeFileSync(stamp,hash(__filename));
  } finally { fs.rmSync(cwd,{ recursive:true,force:true }); }
}
if (require.main === module) buildMedia();
module.exports = { buildMedia };
