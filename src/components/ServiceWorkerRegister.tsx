"use client";

import { useEffect } from "react";

/** Registers the offline service worker, then has it save the app for offline use. Production only - dev HMR must stay unmanaged. */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    let timer = 0;
    const start = async () => {
      try {
        await navigator.serviceWorker.register("/sw.js");
        // About 2.5 MB: on a slow connection, or with data saving on, only the pages someone opens are saved.
        const { connection } = navigator as { connection?: { saveData?: boolean; effectiveType?: string } };
        if (connection?.saveData || (connection?.effectiveType ?? "4g") !== "4g") return;
        const { active } = await navigator.serviceWorker.ready;
        // After the page's own downloads.
        timer = window.setTimeout(() => active?.postMessage("save-app"), 3000);
      } catch {
        /* offline support unavailable - ignore */
      }
    };
    // Hydration often finishes after the load event, which then never fires again.
    if (document.readyState === "complete") void start();
    else window.addEventListener("load", start, { once: true });
    return () => {
      window.removeEventListener("load", start);
      window.clearTimeout(timer);
    };
  }, []);

  return null;
}
