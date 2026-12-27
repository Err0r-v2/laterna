/** Côté écran : apprendre que la bibliothèque a changé — voir `libraryEvents.ts`. */
export const LIBRARY_EVENTS_URL = "/api/library/events";

/** La dernière version vue par cette page, gardée quand le flux se ferme (film, onglet caché). */
let seen: string | null = null;

export function resetLibraryStreamForTests(): void {
  seen = null;
}

/** Ouvre le flux tant que la page est visible. Rend de quoi le fermer. */
export function followLibrary(onChange: () => void): () => void {
  if (typeof EventSource === "undefined") return () => {};
  let source: EventSource | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;

  const close = () => {
    clearTimeout(retry);
    source?.close();
    source = null;
  };
  const open = () => {
    if (source || document.visibilityState === "hidden") return;
    source = new EventSource(LIBRARY_EVENTS_URL);
    source.addEventListener("library", (event) => {
      failures = 0;
      const version = (event as MessageEvent<string>).data;
      const changed = seen !== null && seen !== version;
      seen = version;
      if (changed) onChange();
    });
    // Le même recul que `SSENotifier` : 15 s, puis le double, jusqu'à cinq minutes.
    source.onerror = () => {
      close();
      retry = setTimeout(open, Math.min(15_000 * 2 ** failures++, 300_000));
    };
  };
  const onVisibility = () => {
    close();
    open();
  };

  open();
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    close();
  };
}
