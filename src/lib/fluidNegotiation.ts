import { detectCodecSupport } from "@/lib/codecSupport";
import { touchHintHeaders } from "@/lib/deviceLabel";
import { simulateRequestGate, simulateSilence, simulatorActive } from "@/lib/linkSimulator";
import { LightUnfit, SoundTooHeavy, type FluidHost, type Negotiated } from "@/lib/fluidSwitch";
import { isWebKit } from "@/lib/webkitEngine";

/** La version allégée de la bascule fluide (DECISIONS.md §210), demandée par la route de lecture ordinaire. */
export async function negotiateLight(
  itemId: string,
  audioStreamIndex: number | undefined,
  ...[step, at, sound, signal]: Parameters<FluidHost["negotiate"]>
): Promise<Negotiated> {
  const support = await detectCodecSupport();
  if (simulatorActive()) {
    simulateRequestGate();
    await simulateSilence(signal);
  }
  const res = await fetch("/api/jellyfin/playback/start", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...touchHintHeaders() },
    body: JSON.stringify({
      itemId,
      maxBitrate: step.targetBps,
      lighter: true,
      // Rien d'annoncé à Jellyfin : la séance du film reste celle du lecteur.
      prewarm: true,
      audioStreamIndex,
      startTicks: at > 0 ? Math.floor(at * 10_000_000) : undefined,
      codecSupport: { video: support.video, audio: sound ? { [sound.codec]: true } : {} },
      ...(sound?.copied ? { keepAudio: true, soundFixed: isWebKit() } : {}),
      disableAudioCodecs: [],
      forCast: false,
      nativeHls: false,
    }),
    signal,
  });
  if (res.status === 409) throw new SoundTooHeavy("son trop lourd pour ce palier");
  if (!res.ok) throw new Error(`négociation ${res.status}`);
  const data = (await res.json()) as { isDirectPlay?: boolean; manifestUrl?: string; playSessionId?: string; mediaSourceId?: string; audioStreamIndex?: number | null };
  const stop = () => stopAtJellyfin(itemId, data);
  if (data.isDirectPlay || !data.manifestUrl) {
    stop();
    throw new Error("rien à alléger");
  }
  // Une autre piste que celle du menu : jamais. `null` : Jellyfin n'a pas trouvé celle-ci (fichier remplacé), et servirait la sienne.
  if (audioStreamIndex !== undefined && data.audioStreamIndex !== audioStreamIndex) {
    stop();
    throw new LightUnfit("Jellyfin sert une autre piste audio");
  }
  return { manifestUrl: data.manifestUrl, stop };
}

/** L'encodage de cette séance est arrêté chez Jellyfin. Part même pendant une fermeture de page. */
function stopAtJellyfin(itemId: string, data: { manifestUrl?: string; playSessionId?: string; mediaSourceId?: string }): void {
  if (!data.playSessionId) return;
  const deviceId = data.manifestUrl ? new URL(data.manifestUrl, location.href).searchParams.get("DeviceId") : null;
  void fetch("/api/jellyfin/playback/stop", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ itemId, playSessionId: data.playSessionId, mediaSourceId: data.mediaSourceId, deviceId: deviceId ?? "", prewarm: true }),
    keepalive: true,
  }).catch(() => {});
}
