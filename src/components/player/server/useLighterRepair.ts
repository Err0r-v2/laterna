import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { useT } from "@/components/TranslationProvider";
import type { StartOpts } from "@/components/player/server/startOpts";
import { LighterRepairs, classifyTrouble, type Repair, type Trouble } from "@/lib/lighterRepair";
import { askReady, newReadyKey, type StartData } from "@/lib/lighterReady";
import { reportPlayback } from "@/lib/reportPlayback";
import { serverFailureFields, type ServerPlayerContext } from "@/lib/serverPlayerLog";
import { LIGHTER_FLOOR_BPS } from "@/lib/slowLinkPolicy";

/** La séance de bascule en cours, telle que `startPlayback` l'a posée : ce qu'une réparation rejoue ou remplace. */
export interface AssuredSession {
  key: string;
  body: Record<string, unknown>;
  data: StartData;
  generation: number;
  targetBps: number;
  /** La position de la première image, `null` avant elle. */
  pictureAt: number | null;
  /** Le chien de garde a déjà accordé son délai de plus. */
  extended: boolean;
}

const LINK_WAIT_MS = 60_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * La réparation d'une bascule rechargée (DECISIONS.md §209), avant l'échelle du son et à sa place : comprendre ce qui a
 * cassé d'après le relevé du relais, puis repartir par la même méthode. Rend `true` si elle prend la panne en charge.
 */
export function useLighterRepair(deps: {
  assuredRef: RefObject<AssuredSession | null>;
  playbackGeneration: RefObject<number>;
  castActiveRef: RefObject<boolean>;
  lastKnownTime: RefObject<number>;
  lastPlaybackOpts: RefObject<StartOpts | undefined>;
  startPlaybackRef: RefObject<(opts?: StartOpts) => Promise<void>>;
  logContext: RefObject<ServerPlayerContext>;
  note: (event: string) => void;
  lowerToFloor: () => void;
  setReconnecting: Dispatch<SetStateAction<boolean>>;
  setLoading: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setNeedsReauth: Dispatch<SetStateAction<boolean>>;
  t: ReturnType<typeof useT>;
}): { repair: RefObject<(code: number | null) => boolean>; repairs: RefObject<LighterRepairs> } {
  const repairs = useRef(new LighterRepairs());
  const busyFor = useRef<number | null>(null);
  const repair = useRef<(code: number | null) => boolean>(() => false);

  useEffect(() => {
    const run = async (held: AssuredSession, code: number | null) => {
      const { generation } = held;
      const current = () => deps.playbackGeneration.current === generation && !deps.castActiveRef.current;
      const at = deps.lastKnownTime.current || deps.lastPlaybackOpts.current?.resumeAt || 0;
      const ask = () => askReady(held.body, { key: held.key, seconds: at, waitMs: 1_000, held: held.data });
      const answer = await ask();
      if (!current()) return;
      const online = typeof navigator === "undefined" || navigator.onLine !== false;
      const trouble: Trouble = classifyTrouble({ code, online, status: answer?.status ?? null, requests: answer?.requests ?? [] });
      const played = held.pictureAt === null ? 0 : at - held.pictureAt;
      const action: Repair = repairs.current.next(trouble, Date.now(), played, held.targetBps <= LIGHTER_FLOOR_BPS);
      const what = `${code === null ? "sans image" : `code ${code}`}, ${trouble} → ${action}`;
      deps.note(`réparation ${repairs.current.count} : ${what}`);
      const last = answer?.requests.slice(-6).map((r) => `${r.kind}${r.n ?? ""}:${r.status}${r.whole ? "" : "…"}`).join(" ");

      if (action === "reconnexion" || action === "fini") {
        reportPlayback("error", serverFailureFields(deps.logContext.current, `version allégée : ${trouble}, réparations épuisées`, { code: code ?? 0, repairs: repairs.current.count, ...(last ? { requests: last } : {}) }));
        deps.setReconnecting(false);
        deps.setLoading(false);
        if (action === "reconnexion") deps.setNeedsReauth(true);
        else deps.setError(deps.t(trouble === "trop lent" ? "player.slowLink.failed" : trouble === "lien" ? "player.playbackInterruptedCheckConnection" : "player.playbackInterrupted"));
        return;
      }
      if (action === "attendre") await sleep(3_000);
      if (action === "attendre le réseau") {
        const since = Date.now();
        while (current() && Date.now() - since < LINK_WAIT_MS) {
          await sleep(3_000);
          if (current() && (await ask())) break;
        }
        repairs.current.waited(Date.now() - since);
      }
      if (!current()) return;
      if (action === "palier le plus bas") deps.lowerToFloor();
      const same = action === "attendre" || action === "attendre le réseau" || action === "même séance";
      const opts = deps.lastPlaybackOpts.current;
      // Relue : le spectateur a pu sauter ailleurs pendant l'attente du réseau.
      const from = deps.lastKnownTime.current || at;
      await deps.startPlaybackRef.current({
        ...opts,
        resumeAt: from,
        lighterKey: same ? held.key : newReadyKey(),
        ...(action === "son ré-encodé" || action === "image en H.264" ? { forceAudioTranscode: true } : {}),
        ...(action === "image en H.264" ? { videoH264Only: true } : {}),
        cause: { why: "repair", rung: repairs.current.count, trigger: `${what}${last ? ` [${last}]` : ""}` },
      });
    };

    repair.current = (code) => {
      const held = deps.assuredRef.current;
      if (!held || held.generation !== deps.playbackGeneration.current || deps.castActiveRef.current) return false;
      // Une panne se dit souvent deux fois : la première est déjà en réparation.
      if (busyFor.current === held.generation) return true;
      busyFor.current = held.generation;
      deps.setReconnecting(true);
      deps.setLoading(true);
      void run(held, code)
        .catch(() => {
          // Une réparation qui lève ne laisse jamais la roue tourner sans fin.
          deps.setReconnecting(false);
          deps.setLoading(false);
          deps.setError(deps.t("player.playbackInterrupted"));
        })
        .finally(() => {
          if (busyFor.current === held.generation) busyFor.current = null;
        });
      return true;
    };
  });

  return { repair, repairs };
}
