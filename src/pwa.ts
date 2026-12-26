/** Store-package and offline plumbing. */

declare global {
  interface Window {
    /** Present only inside an installed PWA on Quest (and some Android wrappers). */
    getDigitalGoodsService?: (paymentMethod: string) => Promise<unknown>;
  }
}

/**
 * Meta's documented check for "launched as an installed app". Tapping the app
 * icon counts as user activation there, so VR may be requested immediately; in a
 * normal tab the same request would be refused, hence the Enter VR button.
 */
export function launchedFromStore(): boolean {
  return window.getDigitalGoodsService !== undefined;
}

export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', async () => {
    try {
      await navigator.serviceWorker.register('./sw.js');
      const reg = await navigator.serviceWorker.ready;
      // The first visit loads before the worker exists, so hand it what was already fetched.
      const urls = performance.getEntriesByType('resource').map((r) => r.name).filter((u) => u.startsWith(location.origin));
      reg.active?.postMessage({ type: 'precache', urls });
    } catch {
      // Offline support is a bonus; the game runs without it.
    }
  });
}
