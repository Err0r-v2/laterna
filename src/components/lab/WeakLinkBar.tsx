"use client";

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useLocale, useT } from "@/components/TranslationProvider";
import { restoreWeakLink, subscribeWeakLink, weakLinkView } from "@/lib/fluidTrial";
import { getDateLocale } from "@/lib/i18n";
import { lighterMaxWidth, stepMbps } from "@/lib/slowLinkPolicy";

const HEIGHTS: Record<number, string> = { 426: "240p", 640: "360p", 854: "480p", 1280: "720p", 1920: "1080p" };

/** En plein écran, le navigateur ne montre que ce qui est dans l'élément agrandi. */
const watchFullscreen = (listener: () => void) => {
  document.addEventListener("fullscreenchange", listener);
  return () => document.removeEventListener("fullscreenchange", listener);
};
const host = (): Element => document.fullscreenElement ?? document.body;

/**
 * Par-dessus le film : le lien simulé, le palier à l'écran, et de quoi rétablir le lien ou le faire retomber. Sous la rangée du
 * haut du lecteur et ses messages, qui annoncent chaque étape.
 */
export function WeakLinkBar() {
  const t = useT();
  const { locale } = useLocale();
  const view = useSyncExternalStore(subscribeWeakLink, weakLinkView, () => null);
  const target = useSyncExternalStore(watchFullscreen, host, () => null);
  if (!view || !target) return null;
  const { phase, mbps, restored, handedOver, light, stepBps } = view;
  // La même unité que le choix du lien, pour comparer d'un coup d'œil : 0,5 de connexion, 0,35 d'image.
  const rate = (bps: number) => t("switchLab.mbps", { n: stepMbps(bps).toLocaleString(getDateLocale(locale)) });
  // Sous 1,5 Mb/s la hauteur ne dépend pas du codec ; au-dessus elle varie, seul le débit est sûr.
  const height = stepBps !== null && stepBps < 1_500_000 ? HEIGHTS[lighterMaxWidth(stepBps, false)] : undefined;
  const picture = handedOver
    ? t("lab.otherPlayer")
    : !light && stepBps === null
      ? t("mseLab.live_original")
      : stepBps === null
        ? t("mseLab.live_light")
        : [rate(stepBps), height].filter(Boolean).join(" · ");
  const connection = mbps === null ? t("lab.realLink") : mbps === 0 ? t("lab.cutLink") : phase === "bon" ? t("lab.goodLink") : rate(mbps * 1e6);
  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 z-[90] flex justify-center px-3 top-[calc(env(safe-area-inset-top)+7.5rem)] [@media(max-height:500px)]:top-[calc(env(safe-area-inset-top)+0.5rem)]">
      <div className="pointer-events-auto flex items-center gap-4 rounded-2xl bg-black/80 py-2 pl-4 pr-2 text-sm text-white ring-1 ring-white/15" data-lab-link="">
        <dl className="grid grid-cols-[auto_auto] gap-x-2 tabular-nums">
          <dt className="text-white/60">{t("lab.link")}</dt>
          <dd className="font-medium">{connection}</dd>
          <dt className="text-white/60">{t("lab.picture")}</dt>
          <dd className="font-medium" aria-live="polite">
            {picture}
          </dd>
        </dl>
        {phase !== "fini" && phase !== "bon" && (
          <button type="button" className="btn btn-ghost btn-sm min-h-10" onClick={() => restoreWeakLink(!restored)}>
            {t(restored ? "lab.weaken" : "lab.restore")}
          </button>
        )}
      </div>
    </div>,
    target
  );
}
