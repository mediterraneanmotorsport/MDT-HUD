import { invoke } from "@tauri-apps/api/core";
import { isNativeTauri } from "./api";
import { renderSessionSummaryBlob, renderSessionSummaryGif } from "./exportSessionImage";
import { config } from "./config.svelte";
import type { LapRecord, SessionSummary } from "./types";
import { dateTime, lapTime } from "./format";
import { formatMdtSetupFilename } from "./setupName";

export interface DiscordPostResult {
  ok: boolean;
  error?: string;
}

export const DEFAULT_BOT_NAME = "Ingeniera MDT";

/** Discord's attachment limit for webhooks is 10 MB; keep a margin. */
const MAX_UPLOAD_BYTES = 9.5 * 1024 * 1024;

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const s = String(reader.result ?? "");
      const idx = s.indexOf(",");
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Error leyendo PNG"));
    reader.readAsDataURL(blob);
  });
}

/**
 * Sends a finished session summary card and rendered PNG graphic to Discord.
 * When no custom webhook is configured, the official protected webhook is resolved
 * exclusively inside the Rust backend (never exposed in JS, config.json, or DevTools).
 */
export async function sendSessionToDiscord(
  session: SessionSummary,
  laps: LapRecord[],
  customWebhook?: string,
): Promise<DiscordPostResult> {
  const customUrl = (customWebhook ?? config.value.discord?.webhookUrl ?? "").trim();

  try {
    const cleanLaps = laps.filter((l) => l.valid && !l.outLap && !l.inLap && l.lapTime > 0);
    const bestLap = cleanLaps.reduce((best, l) => (l.lapTime < best ? l.lapTime : best), session.bestLap || 0);
    const bestStr = bestLap > 0 ? lapTime(bestLap) : "–";
    const driverName = session.driver?.trim() || config.value.general?.teammates?.split(",")[0]?.trim() || "Piloto MDT";
    const trackName = session.track?.trim() || "Circuito";
    const carName = session.car?.trim() || session.vehicleName || "Coche";
    const carClass = session.carClass || "LMU";

    let setupAttachment: [string, string] | null = null;
    if (isNativeTauri() && config.value.discord?.includeSetup) {
      const rawSetup = await invoke<[string, string] | null>("read_active_lmu_setup", {
        track: trackName,
        car: carName,
      }).catch(() => null);
      if (rawSetup && rawSetup[1]) {
        setupAttachment = [formatMdtSetupFilename(carName, trackName, driverName), rawSetup[1]];
      }
    }

    const content =
      `🏁 **Sesión Finalizada · MDT-HUD Telemetría Oficial**\n` +
      `👤 **Piloto:** **${driverName}**\n` +
      `📍 **Circuito:** ${trackName}\n` +
      `🏎️ **Coche:** ${carName} (${carClass})\n` +
      `⏱️ **Mejor Vuelta:** \`${bestStr}\` · **Vueltas completadas:** ${laps.length} (${cleanLaps.length} válidas)\n` +
      (setupAttachment ? `🔧 **Setup adjunto:** \`${setupAttachment[0]}\`\n` : "") +
      `📅 **Fecha:** ${dateTime(session.startedAt)}`;

    const botName = config.value.discord?.botName?.trim() || DEFAULT_BOT_NAME;
    // Animated card (GIF, Discord autoplays it) unless disabled; the PNG still is the fallback.
    let blob: Blob | null = null;
    let ext = "png";
    if (config.value.discord?.animatedCard !== false) {
      try {
        const gif = await renderSessionSummaryGif(session, laps, config.value.general.units);
        if (gif.size < MAX_UPLOAD_BYTES) {
          blob = gif;
          ext = "gif";
        }
      } catch (e) {
        console.warn("[Discord] GIF animado no disponible, se envía PNG:", e);
      }
    }
    if (!blob) blob = await renderSessionSummaryBlob(session, laps, config.value.general.units);
    const filename = `mdt-session-${session.id}.${ext}`;

    if (isNativeTauri()) {
      const imagePngBase64 = await blobToBase64(blob);
      await invoke("send_discord_webhook", {
        customWebhook: customUrl.startsWith("https://") ? customUrl : null,
        username: botName,
        content,
        imagePngBase64,
        filename,
        extraFileName: setupAttachment ? setupAttachment[0] : null,
        extraFileText: setupAttachment ? setupAttachment[1] : null,
      });
      return { ok: true };
    }

    if (!customUrl.startsWith("https://")) {
      return { ok: false, error: "El envío al canal oficial protegido solo está disponible desde la app de escritorio." };
    }
    const formData = new FormData();
    formData.append("username", botName);
    formData.append("content", content);
    formData.append("file", blob, filename);
    const res = await fetch(customUrl, { method: "POST", body: formData });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return { ok: false, error: `Discord respondió error HTTP ${res.status}: ${errText.slice(0, 200)}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Sends a quick test notification to verify the Discord Webhook configuration.
 */
export async function testDiscordWebhook(webhookUrl?: string): Promise<DiscordPostResult> {
  const customUrl = (webhookUrl ?? config.value.discord?.webhookUrl ?? "").trim();
  const botName = config.value.discord?.botName?.trim() || DEFAULT_BOT_NAME;
  const content = `✅ **Conexión Exitosa con MDT-HUD**\nEl Webhook oficial de Discord está correctamente enlazado con **${botName}**. Al terminar una sesión en pista, el sistema generará y enviará automáticamente el gráfico PNG de telemetría con el nombre del piloto (**${config.value.general.teammates || "Piloto MDT"}**), tiempos y mejores vueltas. 🏎️💨`;

  try {
    if (isNativeTauri()) {
      await invoke("send_discord_webhook", {
        customWebhook: customUrl.startsWith("https://") ? customUrl : null,
        username: botName,
        content,
        imagePngBase64: null,
        filename: null,
      });
      return { ok: true };
    }

    if (!customUrl.startsWith("https://")) {
      return { ok: false, error: "Introduce una URL válida de webhook de Discord o prueba desde la app de escritorio." };
    }
    const res = await fetch(customUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: botName, content }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, error: `Discord respondió error HTTP ${res.status}: ${text.slice(0, 200)}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}
