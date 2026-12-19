// The main window grows its content with the window: the pages are laid out for about
// 1280×800 and keep a maximum width, so on a big or maximized window they were a small island
// in the middle. Here the whole page is zoomed (the webview's own zoom, like Ctrl+'+' in a
// browser: text, cards and pictures stay sharp and keep their proportions). Ajustes → General →
// «Tamaño de la interfaz» picks automatic (default) or a fixed size.

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isNativeTauri } from "./api";
import { config } from "./config.svelte";

/** Size the pages are designed for (CSS px at 100 %). */
const BASE_W = 1280;
const BASE_H = 800;
const MAX_ZOOM = 1.6;

/** The fixed sizes offered in Ajustes (besides automatic). */
export const UI_SCALES = [0.9, 1, 1.1, 1.25, 1.5, 1.75];

/** Automatic zoom for a window of this size at 100 %: never below 1, in steps of 5 %. */
export function zoomFor(width: number, height: number): number {
  const z = Math.min(width / BASE_W, height / BASE_H, MAX_ZOOM);
  return Math.max(1, Math.round(z * 20) / 20);
}

let current = 1;
let started = false;

/** Applies the configured size now (call after changing it in Ajustes). */
export function applyUiZoom() {
  if (!started) return;
  const setting = config.value.general?.uiScale ?? "auto";
  // innerWidth shrinks as the zoom grows: undo it to get the window's size at 100 %.
  const z =
    typeof setting === "number" && setting > 0
      ? Math.min(2, Math.max(0.75, setting))
      : zoomFor(window.innerWidth * current, window.innerHeight * current);
  if (Math.abs(z - current) < 0.01) return;
  current = z;
  void getCurrentWebview()
    .setZoom(z)
    .catch(() => {});
}

/** Main window only. Follows the window size from now on. */
export function startUiZoom() {
  if (started || !isNativeTauri()) return;
  started = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener("resize", () => {
    clearTimeout(timer);
    timer = setTimeout(applyUiZoom, 120);
  });
  applyUiZoom();
}
