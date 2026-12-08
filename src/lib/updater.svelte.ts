import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { openUrl } from "@tauri-apps/plugin-opener";
import { check, type Update } from "@tauri-apps/plugin-updater";
import changelog from "../../CHANGELOG.md?raw";
import { compareVersions, parseChangelog, type ChangelogRelease } from "./changelog";
import { config, saveConfig } from "./config.svelte";
import { api, isNativeTauri } from "./api";

export type UpdatePhase = "idle" | "checking" | "available" | "downloading" | "upToDate" | "error" | "outdated";

export const updater = $state({
  version: "",
  phase: "idle" as UpdatePhase,
  /** Version offered by the latest GitHub release. */
  available: "",
  notes: "",
  /** Download progress, 0..1 (0 while the total size is unknown). */
  progress: 0,
  error: "",
  /** Releases since the version the user last saw, newest first. */
  changelog: [] as ChangelogRelease[],
  changelogOpen: false,
  /** Download in bytes, and its speed (bytes/s, smoothed), for the update animation. */
  received: 0,
  total: 0,
  speed: 0,
  /** Download done: the installer is about to close the app. */
  installing: false,
  /** The update animation can be hidden to keep using the app while it downloads. */
  hideAnimation: false,
  /** First launch after an update: the version it came from, while its animation plays. */
  revealFrom: "",
});

/** Shows the release notes once the post-update animation ends (or right away without it). */
let changelogAfterReveal = false;
export function endReveal() {
  updater.revealFrom = "";
  if (changelogAfterReveal) updater.changelogOpen = true;
  changelogAfterReveal = false;
}

let pending: Update | null = null;

const inTauri = () => isNativeTauri();

/** Native Linux packages or direct GitHub releases fallback. */
async function checkLatestRelease() {
  const latest = await api.latestRelease();
  if (compareVersions(latest.version, updater.version) > 0) {
    updater.available = latest.version;
    updater.notes = latest.notes;
    updater.phase = "outdated";
  } else {
    updater.phase = "upToDate";
  }
}

/** Direct download & launch of the release installer in case auto-update bundle signature is bypassed. */
export async function downloadLatestRelease() {
  const v = updater.available || "1.0.6";
  const url = `https://github.com/mediterraneanmotorsport/MDT-HUD/releases/download/v${v}/MDT-HUD_${v}_x64-setup.exe`;
  try {
    await openUrl(url);
  } catch {
    await openUrl(`https://github.com/mediterraneanmotorsport/MDT-HUD/releases/tag/v${v}`);
  }
}

export async function checkForUpdate() {
  if (updater.phase === "checking" || updater.phase === "downloading") return;
  if (!inTauri()) {
    updater.version ||= "1.0.7";
    updater.phase = "upToDate";
    return;
  }
  updater.version ||= await getVersion();
  updater.phase = "checking";
  updater.error = "";
  try {
    if ((await api.getStatus()).experimentalLinux) {
      await checkLatestRelease();
      return;
    }
    pending = await check();
    if (pending) {
      updater.available = pending.version;
      updater.notes = pending.body ?? "";
      updater.phase = "available";
    } else {
      updater.phase = "upToDate";
    }
  } catch (e) {
    try {
      await checkLatestRelease();
    } catch {
      updater.error = String(e);
      updater.phase = "error";
    }
  }
}

/** Downloads and runs the installer. On Windows the installer closes the app itself. */
export async function installUpdate() {
  if (!pending || updater.phase === "downloading") return;
  updater.phase = "downloading";
  updater.progress = 0;
  updater.received = 0;
  updater.total = 0;
  updater.speed = 0;
  updater.installing = false;
  updater.hideAnimation = false;
  let total = 0;
  let received = 0;
  let mark = { t: performance.now(), bytes: 0 };
  try {
    await pending.downloadAndInstall((event) => {
      if (event.event === "Started") updater.total = total = event.data.contentLength ?? 0;
      else if (event.event === "Progress") {
        received += event.data.chunkLength;
        updater.received = received;
        if (total) updater.progress = received / total;
        const now = performance.now();
        if (now - mark.t >= 500) {
          const inst = ((received - mark.bytes) * 1000) / (now - mark.t);
          updater.speed = updater.speed ? updater.speed * 0.6 + inst * 0.4 : inst;
          mark = { t: now, bytes: received };
        }
      } else if (event.event === "Finished") {
        updater.progress = 1;
        updater.installing = true;
      }
    });
    await relaunch();
  } catch (e) {
    updater.error = String(e);
    updater.phase = "error";
  }
}

export async function initUpdater() {
  if (!inTauri()) return;
  updater.version = await getVersion();
  const general = config.value.general;
  // Include every release since the last one the user saw, in case they skipped updates.
  updater.changelog = parseChangelog(changelog, updater.version, general.lastSeenVersion);
  if (general.lastSeenVersion !== updater.version) {
    const notes = general.showChangelog && updater.changelog.length > 0;
    // Coming from an older version (not a fresh install): the "new version" animation first.
    const reduced = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (general.lastSeenVersion && general.updateAnimation !== false && !reduced) {
      updater.revealFrom = general.lastSeenVersion;
      changelogAfterReveal = notes;
    } else {
      updater.changelogOpen = notes;
    }
    general.lastSeenVersion = updater.version;
    saveConfig();
  }
  await checkForUpdate();
}
