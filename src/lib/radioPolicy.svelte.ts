// How much the radio talks, for the spotter and the engineer together: one level (silent →
// full), a switch per topic on top of it, and a minimum gap between non-urgent messages so they
// do not pile up. Answers to the driver's own questions are never held back.

import { config, saveConfig } from "./config.svelte";
import {
  activeScopeOf,
  levelIn,
  RADIO_ORDER as ORDER,
  radioSessionOf,
  topicOnIn,
  type RadioLevel,
  type RadioScope,
  type RadioSession,
  type RadioTopic,
} from "./radioRules";

export { RADIO_TOPICS, radioSessionOf, topicOfSpotterCall } from "./radioRules";
export type { RadioLevel, RadioScope, RadioSession, RadioTopic } from "./radioRules";

export const RADIO_LEVELS: { id: RadioLevel; label: string; hint: string }[] = [
  { id: "silent", label: "Silencio", hint: "Solo coches al lado" },
  { id: "essential", label: "Esencial", hint: "Banderas, tráfico, sanciones, daños y propuestas" },
  { id: "normal", label: "Normal", hint: "Además estrategia, rivales, ahorro, boxes y ánimos" },
  { id: "full", label: "Completo", hint: "Además informes periódicos" },
];

export const RADIO_SCOPES: { id: RadioScope; label: string }[] = [
  { id: "all", label: "Todas las sesiones" },
  { id: "practice", label: "Práctica" },
  { id: "qualifying", label: "Clasificación" },
  { id: "race", label: "Carrera" },
];

class RadioPolicy {
  /** When the last non-urgent message started (shared by spotter and engineer). */
  private lastAt = 0;
  /** The session being driven now (set from the telemetry), null outside a session. */
  session = $state<RadioSession | null>(null);

  setSessionKind(kind: string | null | undefined) {
    const next = radioSessionOf(kind);
    if (next !== this.session) this.session = next;
  }

  /** The session's own settings, if it has them. */
  private own(scope: RadioScope) {
    return scope === "all" ? undefined : config.value.radio?.bySession?.[scope];
  }

  hasOwn(scope: RadioScope): boolean {
    return this.own(scope) != null;
  }

  /** Settings in use now: the current session's own ones if it has them, otherwise the general ones. */
  get activeScope(): RadioScope {
    return activeScopeOf(config.value.radio, this.session);
  }

  levelFor(scope: RadioScope): RadioLevel {
    return levelIn(config.value.radio, scope);
  }

  get level(): RadioLevel {
    return this.levelFor(this.activeScope);
  }

  get minGapMs(): number {
    return (config.value.radio?.minGapSec ?? 15) * 1000;
  }

  /** In `scope`: the topic's own switch if set, otherwise whether that scope's level includes it. */
  topicOnFor(topic: RadioTopic, scope: RadioScope): boolean {
    return topicOnIn(config.value.radio, topic, scope);
  }

  /** Topics changed by hand in `scope` (shown in colour). */
  ownTopics(scope: RadioScope): Partial<Record<string, boolean>> {
    return (scope === "all" ? config.value.radio?.topics : this.own(scope)?.topics) ?? {};
  }

  /** The topic is on with the settings in use now. */
  topicOn(topic: RadioTopic): boolean {
    return this.topicOnFor(topic, this.activeScope);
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

  /** Writes a session's own settings; the first change copies the general ones as its start. */
  private writeOwn(scope: RadioSession, change: (s: { level?: RadioLevel; topics?: Partial<Record<string, boolean>> }) => void) {
    const cur = config.value.radio ?? { level: "normal" };
    const bySession = { ...(cur.bySession ?? {}) };
    const s = bySession[scope] ? { ...bySession[scope] } : { level: cur.level, topics: { ...(cur.topics ?? {}) } };
    change(s);
    bySession[scope] = s;
    config.value.radio = { ...cur, bySession };
    saveConfig();
  }

  /** `scope` defaults to the settings in use now (so «silencio» in a race changes the race's). */
  setLevel(level: RadioLevel, scope: RadioScope = this.activeScope) {
    const cur = config.value.radio ?? { level: "normal" };
    const prev = this.levelFor(scope);
    const beforeSilence = level === "silent" && prev !== "silent" ? prev : cur.beforeSilence;
    if (scope === "all") {
      config.value.radio = { ...cur, level, beforeSilence };
      saveConfig();
      return;
    }
    config.value.radio = { ...cur, beforeSilence };
    this.writeOwn(scope, (s) => (s.level = level));
  }

  setTopic(topic: RadioTopic, on: boolean | null, scope: RadioScope = this.activeScope) {
    if (scope !== "all") {
      this.writeOwn(scope, (s) => {
        const topics = { ...(s.topics ?? {}) };
        if (on == null) delete topics[topic];
        else topics[topic] = on;
        s.topics = topics;
      });
      return;
    }
    const cur = config.value.radio ?? { level: "normal" };
    const topics = { ...(cur.topics ?? {}) };
    if (on == null) delete topics[topic];
    else topics[topic] = on;
    config.value.radio = { ...cur, topics };
    saveConfig();
  }

  /** A session goes back to the general settings. */
  clearSession(scope: RadioSession) {
    const cur = config.value.radio ?? { level: "normal" };
    const bySession = { ...(cur.bySession ?? {}) };
    delete bySession[scope];
    config.value.radio = { ...cur, bySession };
    saveConfig();
  }

  /** The radio is in «Silencio» now (only cars alongside). */
  get muted(): boolean {
    return this.level === "silent";
  }

  /**
   * The quick mute (shortcut, wheel button, palette, quick menu, mobile): «Silencio» on, or back to
   * the level it had before. Returns whether it is muted now.
   */
  toggleSilence(): boolean {
    if (this.muted) {
      const back = config.value.radio?.beforeSilence ?? "normal";
      this.setLevel(back === "silent" ? "normal" : back);
    } else {
      this.setLevel("silent");
    }
    return this.muted;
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
