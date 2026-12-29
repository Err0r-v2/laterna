// La bascule fluide dans le lecteur natif (DECISIONS.md §210) : ce que l'hôte lui prête, et ce qu'il fait quand la source
// change — les sous-titres, que le fichier n'apporte plus pendant une version allégée, et la réserve d'avance.
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useT } from "@/components/TranslationProvider";
import type { DirectPlayInfo } from "@/app/api/jellyfin/direct/[itemId]/route";
import { jellyfinAudioIndex, jellyfinSubtitleIndex } from "@/components/player/nativeHostHelpers";
import { negotiateLight } from "@/lib/fluidNegotiation";
import { FluidSwitch, LightUnfit, type FluidState, type TrackChange } from "@/lib/fluidSwitch";
import { fluidTrialMode, runWeakLink } from "@/lib/fluidTrial";
import { timedTrialMode } from "@/lib/labTimedTrial"; // Labo (§207)
import { networkUnstable } from "@/lib/networkTrouble";
import type { SlowLog } from "@/lib/slowLinkPolicy";
import type { SlowLinkRunner } from "@/lib/slowLinkRunner";
import { ExternalSubtitleTrack, isExternalTrack } from "@/lib/webcodecs/externalSubtitles";
import { diagLinkMeasure } from "@/lib/webcodecs/playbackDiagnosis";
import type { PlayerTrack } from "@/lib/webcodecs/playerTrack";
import type { RemuxPlayback } from "@/lib/webcodecs/remuxPlayback";
import { trace } from "@/lib/webcodecs/trace";

export function useFluidSwitch({
  itemId,
  info,
  audioTracks,
  subtitleTracks,
  shown,
  slowLog,
  remuxRef,
  videoElRef,
  needBpsRef,
  autoLighterRef,
  wantedAudioRef,
  blocked,
  report,
  onSource,
  notice,
}: {
  itemId: string;
  info: DirectPlayInfo | undefined;
  audioTracks: PlayerTrack[];
  subtitleTracks: PlayerTrack[];
  /** Les sous-titres à l'écran, le principal et le second. */
  shown: (number | null)[];
  slowLog: SlowLog;
  remuxRef: RefObject<RemuxPlayback | null>;
  videoElRef: RefObject<HTMLVideoElement | null>;
  needBpsRef: RefObject<number | null>;
  autoLighterRef: RefObject<boolean>;
  wantedAudioRef: RefObject<number | null>;
  /** Une erreur ou une coupure à l'écran. */
  blocked: boolean;
  report: (fields: Record<string, unknown>) => void;
  /** La source vient de changer : ce que l'hôte tenait sur l'autre est à reprendre. */
  onSource: (state: FluidState) => void;
  /** Un mot sur l'image : seulement pendant l'essai du labo. */
  notice: (text: string) => void;
}) {
  const t = useT();
  const [source, setSource] = useState<FluidState>("original");
  const fluidRef = useRef<FluidSwitch | null>(null);
  /** Le lien bridé du labo : un scénario par film, que les reconstructions du lecteur ne recommencent pas. */
  const weakRef = useRef<(() => void) | null>(null);
  useEffect(() => () => weakRef.current?.(), []);
  /** Pendant l'essai du labo : dire le passage trois secondes avant qu'il se voie, et quand il se voit. */
  const announceRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const announce = useCallback(
    (to: unknown, at: number) => {
      if (announceRef.current) clearInterval(announceRef.current);
      const name = t(to === "light" ? "lab.light" : "lab.original");
      let warned = false;
      announceRef.current = setInterval(() => {
        const left = at - (videoElRef.current?.currentTime ?? 0);
        if (left > 3.2 && left < 90) return;
        if (left > 0 && !warned) {
          warned = true;
          notice(t("lab.soon", { to: name }));
        }
        if (left > 0 && left < 90) return;
        if (announceRef.current) clearInterval(announceRef.current);
        announceRef.current = null;
        if (left <= 0) notice(t("lab.now", { to: name }));
      }, 100);
    },
    [t, videoElRef, notice]
  );
  useEffect(() => () => void (announceRef.current && clearInterval(announceRef.current)), []);
  const tell = useCallback((key: string, mbps: number) => notice(t(`lab.${key}`, { n: mbps })), [notice, t]);
  const latest = useRef({ info, audioTracks, blocked, report, onSource, announce, tell });
  useEffect(() => {
    latest.current = { info, audioTracks, blocked, report, onSource, announce, tell };
  }, [info, audioTracks, blocked, report, onSource, announce, tell]);

  /** Un lecteur vient de s'ouvrir : la bascule fluide repart de l'original avec lui. */
  const opened = useCallback(
    (playback: RemuxPlayback) => {
      const before = fluidRef.current;
      before?.close();
      fluidRef.current = null;
      setSource("original");
      if (!playback.fluid) return;
      const timed = timedTrialMode(); // Labo (§207)
      const mode = timed ?? fluidTrialMode();
      const fluid = new FluidSwitch({
        trial: timed !== null, // Labo (§207)
        playback: () => (remuxRef.current === playback ? playback : null),
        video: () => videoElRef.current,
        needBps: () => needBpsRef.current,
        measure: diagLinkMeasure,
        allowed: () => autoLighterRef.current,
        blocked: () => latest.current.blocked || document.visibilityState === "hidden",
        unstable: networkUnstable,
        negotiate: async (...asked) => {
          const index = jellyfinAudioIndex(latest.current.audioTracks, latest.current.info?.audio, wantedAudioRef.current ?? playback.currentAudioTrack ?? -1);
          // Jellyfin et le fichier ne comptent pas les mêmes pistes (un son à côté du film) : il servirait la sienne, sous un menu qui en
          // annonce une autre. Le lecteur serveur, lui, montre celle qu'il a reçue.
          if (index === undefined && latest.current.audioTracks.length > 1) throw new LightUnfit("piste audio inconnue de Jellyfin");
          return negotiateLight(itemId, index, ...asked);
        },
        log: () => slowLog,
        trace,
        report: (fields) => {
          latest.current.report(mode ? { ...fields, trial: mode } : fields);
          if (mode && typeof fields.at === "number") latest.current.announce(fields.to, fields.at);
        },
        changed: (state) => {
          setSource(state);
          latest.current.onSource(state);
        },
      });
      // Ce que la reconstruction d'avant avait compté fait partie de la même séance.
      if (before) Object.assign(fluid.counts, before.counts);
      fluidRef.current = fluid;
      fluid.start();
      const needBps = needBpsRef.current;
      if (mode === "faible" && needBps && !weakRef.current) {
        weakRef.current = runWeakLink(
          needBps,
          () => ({
            playing: !!videoElRef.current && !videoElRef.current.paused && videoElRef.current.currentTime > 0,
            light: fluidRef.current?.state === "light",
            leadS: remuxRef.current?.fluid?.leadS ?? 0,
            step: fluidRef.current?.live().shown?.step ?? null,
          }),
          (phase, mbps) => {
            slowLog.note(`essai : lien ${phase}${mbps > 0 ? ` à ${mbps} Mb/s` : ""}`);
            latest.current.tell(phase === "fini" ? "weak_done" : phase === "coupe" ? "weak_cut" : phase === "retabli" ? "weak_good" : "weak_slow", mbps);
          }
        );
      }
    },
    [itemId, slowLog, remuxRef, videoElRef, needBpsRef, autoLighterRef, wantedAudioRef]
  );
  const closed = useCallback(() => {
    fluidRef.current?.close();
  }, []);

  // Le texte des pistes à l'écran, entier : pendant une version allégée, le fichier qui les apportait n'est plus lu.
  // Une piste déjà reçue est gardée tant que ce lecteur vit : la rechoisir ne redemande rien au lien, et n'a pas de blanc (29/12/2026).
  const receivedRef = useRef(new WeakMap<RemuxPlayback, Map<number, ExternalSubtitleTrack>>());
  const wantedText = source === "light" ? shown.filter((id): id is number => id !== null && !isExternalTrack(id)).join(",") : "";
  useEffect(() => {
    const playback = remuxRef.current;
    if (!wantedText || !playback) return;
    const abort = new AbortController();
    const held: number[] = [];
    const received = receivedRef.current.get(playback) ?? new Map<number, ExternalSubtitleTrack>();
    receivedRef.current.set(playback, received);
    const adopt = (track: number, text: ExternalSubtitleTrack) => {
      held.push(track);
      playback.adoptText(track, text);
    };
    for (const track of wantedText.split(",").map(Number)) {
      const known = received.get(track);
      if (known) {
        adopt(track, known);
        continue;
      }
      const index = jellyfinSubtitleIndex(track, subtitleTracks, info?.embeddedSubtitleIndexes, []);
      // Une image (§208), que le lecteur relit d'après l'index du fichier ; ou une piste que Jellyfin ne sait pas nommer.
      if (index === null) continue;
      void ExternalSubtitleTrack.load(
        { id: track, language: null, title: null, url: `/api/jellyfin/stream/subtitle/${itemId}?mediaSourceId=${encodeURIComponent(itemId)}&index=${index}` },
        abort.signal
      )
        .then((text) => {
          if (abort.signal.aborted || remuxRef.current !== playback || text.count === 0) return;
          received.set(track, text);
          adopt(track, text);
        })
        .catch(() => trace(`sous-titre ${track} : texte entier indisponible`));
    }
    return () => {
      abort.abort();
      for (const track of held) playback.adoptText(track, null);
    };
  }, [wantedText, subtitleTracks, info?.embeddedSubtitleIndexes, itemId, remuxRef]);

  /** Un blocage, ou un saut sans image : vrai si la bascule fluide s'en charge — celle d'avant (§78) n'a rien à faire. */
  const urgent = useCallback(() => fluidRef.current?.urgent() ?? false, []);
  /** Sait-elle agir sur le film ouvert ? Faux sans elle, ou après deux échecs : celle d'avant reprend la main. */
  const usable = useCallback(() => fluidRef.current?.usable ?? false, []);
  const fields = useCallback(() => fluidRef.current?.fields() ?? {}, []);
  /** Le spectateur change de piste — voir `FluidSwitch.changeTrack`. */
  const changeTrack = useCallback((track: number) => fluidRef.current?.changeTrack(track) ?? Promise.resolve<TrackChange>("original"), []);
  /** Le lecteur vient de s'ouvrir sur un lien bien trop faible : la version préparée pendant l'ouverture — voir `FluidSwitch.adopt`. */
  const adopt = useCallback(
    (runner: SlowLinkRunner) => {
      const playback = remuxRef.current;
      const fluid = fluidRef.current;
      if (!playback || !fluid) return "no";
      const index = jellyfinAudioIndex(playback.audioTracks, latest.current.info?.audio, playback.currentAudioTrack ?? -1);
      return runner.handOver(index, (given) => fluid.adopt(given.step, given));
    },
    [remuxRef]
  );
  /** Le palier allégé qui joue, ou `null` : l'original. */
  const step = useCallback(() => fluidRef.current?.step ?? null, []);
  /** Le palier sur lequel changer de piste, ou `null` : sur l'original — voir `FluidSwitch.trackStep`. */
  const trackStep = useCallback(() => fluidRef.current?.trackStep ?? null, []);
  /** Ce que le panneau technique en montre, à l'instant où on le lit. */
  const live = useCallback(() => fluidRef.current?.live() ?? null, []);
  return { source, opened, closed, urgent, usable, fields, step, live, changeTrack, trackStep, adopt };
}
