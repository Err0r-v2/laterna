/**
 * Cette page a-t-elle déjà ouvert un HLS natif ? (27/12/2026, DECISIONS.md §209)
 *
 * iOS libère la session HLS d'une page rechargée avec retard : la page suivante attendait donc toujours 3 s avant de
 * poser sa source. Mais une page qui n'a lu que par le lecteur natif (MediaSource) n'a aucune session à rendre — dix
 * essais sur dix sans attente. L'intention de rechargement le dit (`carry.direct.clean`) ; dans le doute, on attend.
 */
let opened = false;

export function noteNativeHlsOpened(): void {
  opened = true;
}

export function nativeHlsOpened(): boolean {
  return opened;
}

/** Pour les tests. */
export function resetNativeHlsOpened(): void {
  opened = false;
}
