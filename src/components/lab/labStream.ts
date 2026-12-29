// Labo (§207) : commun aux essais avec et sans rechargement.

/** La séance Jellyfin d'un essai, de quoi l'arrêter. */
export interface LabStream {
  itemId: string;
  playSessionId: string;
  mediaSourceId: string;
  deviceId: string;
}

/** Arrête le transcodage chez Jellyfin par la route des préchauffages : ni rapport, ni position. */
export function stopStream(stream: LabStream): Promise<boolean> {
  return fetch("/api/jellyfin/playback/stop", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...stream, prewarm: true }),
    keepalive: true,
  }).then(
    (res) => res.ok,
    () => false
  );
}
