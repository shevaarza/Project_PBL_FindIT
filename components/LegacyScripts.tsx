'use client';

import { useEffect } from 'react';

/**
 * Loads the interface scripts of the original FindIT (Bootstrap + public/assets/js/app.js:
 * validation, bell polling, photo crop, onboarding tour, ...). They are plain browser scripts that
 * attach to the server-rendered markup, so they are started once React has finished hydrating
 * (otherwise React would see their DOM changes as a mismatch). app.js starts itself on
 * DOMContentLoaded, which has already happened by then, so the event is fired once by hand.
 */
export default function LegacyScripts() {
  useEffect(() => {
    const w = window as unknown as { __finditLegacyLoaded?: boolean };
    if (w.__finditLegacyLoaded) return;
    w.__finditLegacyLoaded = true;

    const load = (src: string) =>
      new Promise<void>((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error('Could not load ' + src));
        document.body.appendChild(s);
      });

    (async () => {
      try {
        await load('/assets/vendor/bootstrap/js/bootstrap.bundle.min.js');
        await load('/assets/js/app.js');
        document.dispatchEvent(new Event('DOMContentLoaded'));
      } catch (e) {
        console.error('[FindIT]', e);
      }
    })();
  }, []);

  return null;
}
