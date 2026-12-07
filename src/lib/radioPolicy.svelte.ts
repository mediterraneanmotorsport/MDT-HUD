// How much the radio talks, for the spotter and the engineer together: one level (silent →
// full), a switch per topic on top of it, and a minimum gap between non-urgent messages so they
// do not pile up. Answers to the driver's own questions are never held back.

import { config, saveConfig } from "./config.svelte";

export type RadioLevel = "silent" | "essential" | "normal" | "full";

export type RadioTopic =
  // spotter categories
  | "traffic"
  | "flags"
  | "strategy"
  | "car"
  | "session"
  | "encouragement"
  // engineer
  | "brief"
  | "electronics"
  | "pitEntry"
  | "offers"
  | "rivals"
  | "energyCoach"
  | "coach"
  | "damage"
  | "penalty";

export const RADIO_LEVELS: { id: RadioLevel; label: string; hint: string }[] = [
  { id: "silent", label: "Silencio", hint: "Solo coches al lado" },
  { id: "essential", label: "Esencial", hint: "Banderas, sanciones, daños y propuestas" },
  { id: "normal", label: "Normal", hint: "Además estrategia, rivales, ahorro y boxes" },
  { id: "full", label: "Completo", hint: "Además informes periódicos y ánimos" },
];

export const RADIO_TOPICS: { id: RadioTopic; label: string; from: RadioLevel }[] = [
  { id: "traffic", label: "Coches al lado", from: "silent" },
  { id: "flags", label: "Banderas y lluvia", from: "essential" },
  { id: "penalty", label: "Sanciones y recordatorio para cumplirlas", from: "essential" },
  { id: "damage", label: "Daños (propone repararlos en la parada)", from: "essential" },
  { id: "car", label: "Estado del coche (gomas frías, motor…)", from: "essential" },
  { id: "offers", label: "Propuestas (subir el TC si llueve…)", from: "essential" },
  { id: "strategy", label: "Avisos de box y combustible del spotter", from: "normal" },
  { id: "pitEntry", label: "Leer la parada al entrar a boxes", from: "normal" },
  { id: "rivals", label: "Paradas de rivales (undercut / overcut)", from: "normal" },
  { id: "energyCoach", label: "Ahorro de energía para llegar", from: "normal" },
  { id: "electronics", label: "Confirmar cambios de electrónica (TC 6…)", from: "normal" },
  { id: "coach", label: "Coach de vuelta (dónde pierdes tiempo)", from: "normal" },
  { id: "session", label: "Sesión (salida, inicio de tanda…)", from: "normal" },
  { id: "brief", label: "Informes periódicos del ingeniero", from: "full" },
  { id: "encouragement", label: "Ánimos", from: "full" },
];

const ORDER: RadioLevel[] = ["silent", "essential", "normal", "full"];
const FROM = new Map(RADIO_TOPICS.map((t) => [t.id, t.from]));

class RadioPolicy {
  /** When the last non-urgent message started (shared by spotter and engineer). */
  private lastAt = 0;

  get level(): RadioLevel {
    return config.value.radio?.level ?? "normal";
  }

  get minGapMs(): number {
    return (config.value.radio?.minGapSec ?? 15) * 1000;
  }

  /** The topic is on: its own switch if set, otherwise whether the level includes it. */
  topicOn(topic: RadioTopic): boolean {
    const own = config.value.radio?.topics?.[topic];
    if (own != null) return own;
    return ORDER.indexOf(this.level) >= ORDER.indexOf(FROM.get(topic) ?? "normal");
  }

  /**
   * May something on `topic` be said now? Urgent messages (flags, traffic, penalties) only need the
   * topic on; the rest also need the minimum gap since the last one. Call `spoke()` when saying it.
   */
  allows(topic: RadioTopic, urgent = false): boolean {
    if (!this.topicOn(topic)) return false;
    return urgent || performance.now() - this.lastAt >= this.minGapMs;
  }

  spoke() {
    this.lastAt = performance.now();
  }

  setLevel(level: RadioLevel) {
    const cur = config.value.radio ?? { level: "normal" };
    if (level === "silent" && cur.level !== "silent") cur.beforeSilence = cur.level;
    config.value.radio = { ...cur, level };
    saveConfig();
  }

  setTopic(topic: RadioTopic, on: boolean | null) {
    const cur = config.value.radio ?? { level: "normal" };
    const topics = { ...(cur.topics ?? {}) };
    if (on == null) delete topics[topic];
    else topics[topic] = on;
    config.value.radio = { ...cur, topics };
    saveConfig();
  }

  setMinGap(sec: number) {
    const cur = config.value.radio ?? { level: "normal" };
    config.value.radio = { ...cur, minGapSec: Math.min(120, Math.max(0, Math.round(sec))) };
    saveConfig();
  }

  /**
   * Voice: "silencio", "ya puedes hablar", "habla menos", "habla más". Returns the reply, or null
   * if the phrase is not about the radio.
   */
  voice(q: string): string | null {
    if (/^(silencio|callate|calla|modo silencio|no hables|no me hables|deja de hablar)\b/.test(q)) {
      this.setLevel("silent");
      return "Entendido, silencio. Solo te aviso de coches al lado. Dime «ya puedes hablar» cuando quieras.";
    }
    if (/\b(ya puedes hablar|puedes hablar|vuelve a hablar|habla otra vez|quita el silencio)\b/.test(q)) {
      const back = config.value.radio?.beforeSilence ?? "normal";
      this.setLevel(back === "silent" ? "normal" : back);
      return `De acuerdo, vuelvo a la radio ${RADIO_LEVELS.find((l) => l.id === this.level)!.label.toLowerCase()}.`;
    }
    const less = /\b(habla menos|menos radio|hablas mucho|hablas demasiado|menos mensajes)\b/.test(q);
    const more = /\b(habla mas|mas radio|mas informacion|mas mensajes)\b/.test(q);
    if (less || more) {
      const i = ORDER.indexOf(this.level);
      const next = ORDER[Math.min(ORDER.length - 1, Math.max(0, i + (more ? 1 : -1)))];
      this.setLevel(next);
      const l = RADIO_LEVELS.find((x) => x.id === next)!;
      return `Radio en modo ${l.label.toLowerCase()}: ${l.hint.charAt(0).toLowerCase()}${l.hint.slice(1)}.`;
    }
    return null;
  }
}

export const radio = new RadioPolicy();
