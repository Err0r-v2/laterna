/**
 * La version de la bibliothèque : une empreinte de ce que le cinéma peut lire (28/12/2026, DECISIONS.md §211).
 *
 * Écrite par `libraryWatch.ts`, lue par `/api/maintenance`. Une empreinte et rien d'autre : ni titre, ni nombre.
 * Chaque écran relit ensuite par ses routes habituelles, qui retirent ce que son compte ne voit pas (§54).
 *
 * Sans aucun import, pour que la route reste légère ; sur `globalThis`, parce que la surveillance part
 * d'`instrumentation.ts` et que la route a sa propre copie du module (voir `server-cache.ts`).
 */
interface LibraryVersionState {
  version: string | null;
  /** Le webhook peut précéder l’indexation Jellyfin. Son signal reste distinct de l’empreinte du catalogue. */
  importedAt?: string;
  /** Quand un écran a demandé la version pour la dernière fois : sans personne, rien n'est surveillé. */
  askedAt: number;
}

const KEY = Symbol.for("laterna.libraryVersion");
const state = ((globalThis as unknown as Record<symbol, LibraryVersionState | undefined>)[KEY] ??= { version: null, askedAt: 0 });

export const currentLibraryVersion = (): string | null => state.version;

export function noteLibraryImport(): void {
  state.importedAt = crypto.randomUUID();
}

export function setLibraryVersion(version: string | null): void {
  state.version = version;
}

/**
 * Ce que reçoit un écran avec l'état d'exploitation : `/api/maintenance`, et le battement de lecture qui le remplace
 * pendant un film. Rien pour un lien de partage — il n'a qu'un titre, le reste ne le regarde pas — ni tant que rien n'a
 * été relevé.
 */
export function libraryForScreen(role: string, now = Date.now()): { library?: string } {
  if (role === "share") return {};
  state.askedAt = now;
  if (process.env.LIBRARY_HOOK_TOKEN) return { library: (state.version ?? "-") + "." + (state.importedAt ?? "-") };
  return state.version ? { library: state.version } : {};
}

/** Un écran a-t-il demandé la version depuis `withinMs` ? */
export function screensListening(withinMs: number, now = Date.now()): boolean {
  return now - state.askedAt < withinMs;
}

/** Pour les tests. */
export function resetLibraryVersionForTests(): void {
  state.version = null;
  state.importedAt = undefined;
  state.askedAt = 0;
}
