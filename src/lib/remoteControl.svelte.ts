// Pit wall control from a phone or tablet (src/mobile/PitWallControl.svelte), main window side:
// tells the mobile server whether it is allowed, knows the secret code for the pit wall link, and
// carries out what the pit wall asks for the engineer (electronics, energy to finish, profiles).
// The driver always hears on the radio what the pit wall changed.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { aiEngineer } from "./aiEngineer.svelte";
import { api, isNativeTauri } from "./api";
import { config, saveConfig } from "./config.svelte";
import type { ElecOrder } from "./elecVoice";
import { electronics } from "./electronics.svelte";
import { fuelPage } from "./fuelPage.svelte";
import { pitLabel, pitMenu, pitValue } from "./pitMenu.svelte";
import { radio } from "./radioPolicy.svelte";

class RemoteControl {
  /** Secret code carried by the pit wall link. */
  token = $state("");

  get enabled(): boolean {
    return config.value.general.remoteControl ?? false;
  }

  setEnabled(v: boolean) {
    config.value.general.remoteControl = v;
    saveConfig();
    void invoke("set_remote_control", { enabled: v }).catch(() => {});
  }

  /** The pit wall link with the code when control is on (`#pitwall?t=…`). */
  pitwallLink(base: string): string {
    return this.enabled && this.token ? `${base}?t=${this.token}` : base;
  }

  private started = false;
  private pitChanged = new Set<number>();
  private pitTimer: ReturnType<typeof setTimeout> | null = null;
  private deckPttHeld = false;

  /** Main window only. */
  async start() {
    if (this.started || !isNativeTauri()) return;
    this.started = true;
    void invoke("set_remote_control", { enabled: this.enabled }).catch(() => {});
    this.token = await invoke<string>("remote_control_token").catch(() => "");
    await listen<Record<string, unknown>>("remote-engineer", (e) => void this.engineer(e.payload ?? {}));
    await listen<number>("remote-pit-changed", (e) => this.pitChangedBy(e.payload));
    await listen<Record<string, unknown>>("deck-action", (e) => void this.deck(e.payload ?? {}));
    await listen<number>("deck-pit-changed", (e) => this.pitChangedBy(e.payload, "", 4000));
  }

  /** Says a pit wall change on the radio unless the radio is set to silence. */
  private tell(text: string, from = "Desde el muro: ", key?: string) {
    if (radio.level === "silent") return;
    const said = from ? text : text.charAt(0).toUpperCase() + text.slice(1);
    // With a subject, a newer message replaces the one still waiting (several presses in a row),
    // and the same failure is not said again (the radio remembers what it said).
    void aiEngineer.speakWithRadio(`${from}${said}`, key ? { key } : undefined);
  }

  /**
   * A Stream Deck button (streamdeck/com.mdt.hud.sdPlugin, through the mobile server's /__deck/):
   * the driver's own press, so the radio answers without «desde el muro».
   */
  private async deck(req: Record<string, unknown>) {
    const action = String(req.action ?? "");
    const snap = () => api.getSnapshot().catch(() => null);
    if (action === "ask") {
      const text = String(req.text ?? "").trim();
      if (text) void aiEngineer.ask(text, await snap());
    } else if (action === "report") {
      void aiEngineer.ask("", await snap());
    } else if (action === "repeat") {
      void aiEngineer.ask("repite", await snap());
    } else if (action === "ptt_down") {
      // A quick tap can let go before the snapshot arrives: then it never starts listening.
      this.deckPttHeld = true;
      const s = await snap();
      if (this.deckPttHeld) void aiEngineer.beginPushToTalk(s);
    } else if (action === "ptt_up") {
      this.deckPttHeld = false;
      void aiEngineer.endPushToTalk();
    } else if (action === "stop_talking") {
      aiEngineer.stopSpeaking();
    } else if (action === "radio_silence") {
      radio.toggleSilence();
    } else if (action === "elec" && typeof req.id === "string") {
      const order: ElecOrder = { id: req.id as ElecOrder["id"] };
      if (typeof req.delta === "number") order.delta = req.delta;
      const reply = await electronics.apply(order);
      if (reply) this.tell(reply, "", `elec-${order.id}`);
    } else if (action === "energy_finish") {
      const reply = await fuelPage.applyEnergy(await snap());
      if (reply) this.tell(reply, "", "pit-change");
    }
  }

  private async engineer(req: Record<string, unknown>) {
    const action = String(req.action ?? "");
    let reply = "";
    if (action === "elec" && typeof req.id === "string") {
      const order: ElecOrder = { id: req.id as ElecOrder["id"] };
      if (typeof req.delta === "number") order.delta = req.delta;
      if (typeof req.target === "number") order.target = req.target;
      reply = await electronics.apply(order);
    } else if (action === "energyFinish") {
      reply = await fuelPage.applyEnergy(await api.getSnapshot().catch(() => null));
    } else if (action === "profile" && typeof req.name === "string") {
      reply = await electronics.loadProfile(req.name);
    }
    if (reply) this.tell(reply.charAt(0).toLowerCase() + reply.slice(1));
  }

  /** Pit menu taps from the pit wall come in bursts: say them once they stop. */
  private pitChangedBy(pmc: number, from = "Desde el muro: ", quietMs = 2500) {
    this.pitChanged.add(pmc);
    if (this.pitTimer) clearTimeout(this.pitTimer);
    this.pitTimer = setTimeout(async () => {
      const ids = [...this.pitChanged];
      this.pitChanged.clear();
      const menu = await pitMenu.read().catch(() => null);
      if (!menu) return;
      const parts = menu.filter((e) => ids.includes(e["PMC Value"])).map((e) => `${pitLabel(e).replace(/:$/, "").toLowerCase()} ${pitValue(e)}`);
      if (!parts.length) return;
      const secs = await pitMenu.estimate();
      this.tell(`parada cambiada, ${parts.join(", ")}.${secs != null && secs > 0.5 ? ` Parada de ${Math.round(secs)} segundos.` : ""}`, from, "pit-change");
    }, quietMs);
  }
}

export const remoteControl = new RemoteControl();
