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

  /** Main window only. */
  async start() {
    if (this.started || !isNativeTauri()) return;
    this.started = true;
    void invoke("set_remote_control", { enabled: this.enabled }).catch(() => {});
    this.token = await invoke<string>("remote_control_token").catch(() => "");
    await listen<Record<string, unknown>>("remote-engineer", (e) => void this.engineer(e.payload ?? {}));
    await listen<number>("remote-pit-changed", (e) => this.pitChangedBy(e.payload));
  }

  /** Says a pit wall change on the radio unless the radio is set to silence. */
  private tell(text: string) {
    if (radio.level === "silent") return;
    void aiEngineer.speakWithRadio(`Desde el muro: ${text}`);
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
  private pitChangedBy(pmc: number) {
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
      this.tell(`parada cambiada, ${parts.join(", ")}.${secs != null && secs > 0.5 ? ` Parada de ${Math.round(secs)} segundos.` : ""}`);
    }, 2500);
  }
}

export const remoteControl = new RemoteControl();
