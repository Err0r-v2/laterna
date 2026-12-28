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
  /** Quand un écran a demandé la version pour la dernière fois : sans personne, rien n'est surveillé. */
  askedAt: number;
}

const KEY = Symbol.for("laterna.libraryVersion");
const state = ((globalThis as unknown as Record<symbol, LibraryVersionState | undefined>)[KEY] ??= { version: null, askedAt: 0 });

export const currentLibraryVersion = (): string | null => state.version;

export function setLibraryVersion(version: string | null): void {
  state.version = version;
}

/** Ce qu'un écran reçoit — `undefined` tant que rien n'a été relevé, et le champ ne part pas. */
export function libraryVersionForScreen(now = Date.now()): string | undefined {
  state.askedAt = now;
  return state.version ?? undefined;
}

/** Un écran a-t-il demandé la version depuis `withinMs` ? */
export function screensListening(withinMs: number, now = Date.now()): boolean {
  return now - state.askedAt < withinMs;
}

/** Pour les tests. */
export function resetLibraryVersionForTests(): void {
  state.version = null;
  state.askedAt = 0;
}
