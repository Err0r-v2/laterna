/**
 * `EXT-X-START` dans une liste maître (RFC 8216 §4.3.5.2) : où le lecteur doit commencer, `PRECISE=YES` — il ne
 * montre rien d'avant cet instant. Pour la bascule allégée sur WebKit (DECISIONS.md §209 ; essayé d'abord au
 * labo de l'époque, §207) : `#t=` laisse Safari demander d'abord le segment 0, et Jellyfin lancer un ffmpeg au début du film pour rien.
 *
 * Texte rendu tel quel si ce n'est pas une liste, si elle porte déjà la balise, ou si la position ne vaut rien.
 */
export function withStartTag(playlist: string, seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return playlist;
  if (!playlist.startsWith("#EXTM3U") || playlist.includes("#EXT-X-START:")) return playlist;
  const end = playlist.indexOf("\n");
  if (end < 0) return playlist;
  // La fin de ligne de la liste, reprise : Jellyfin écrit `\n`, un autre serveur pourrait écrire `\r\n`.
  const eol = playlist[end - 1] === "\r" ? "\r\n" : "\n";
  return `${playlist.slice(0, end + 1)}#EXT-X-START:TIME-OFFSET=${Math.floor(seconds * 1000) / 1000},PRECISE=YES${eol}${playlist.slice(end + 1)}`;
}
