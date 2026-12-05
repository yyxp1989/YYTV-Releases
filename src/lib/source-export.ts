export const SOURCE_JSON_FILENAMES = {
  vod: 'YYTV-点播源.json',
  text: 'YYTV-书源.json',
  comic: 'YYTV-漫画源.json',
  live: 'YYTV-直播源.json',
} as const;

export function downloadSourceFile(file: Blob, filename: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
