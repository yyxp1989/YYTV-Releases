/** Video downloads and persistent video caches belong to the native Mac app. */
export function desktopMediaEnabled(): boolean {
  return typeof window !== 'undefined' && window.location.origin === 'https://libretv.localhost' && window.libreTVDesktop?.platform === 'macos-arm64';
}
