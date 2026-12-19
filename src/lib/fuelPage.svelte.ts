// "Carburante" MFD page: energy use, laps left, what the stop needs to reach the end, and a row to
// set it in LMU's pit menu from the wheel. Up/down choose the row, left/right change the margin or
// (right) apply. Same press handling as the other MFD control pages: one window acts, and a press
// LMU's own hidden MFD took on another page is put back.

import { invoke } from "@tauri-apps/api/core";
import { api, isNativeTauri } from "./api";
import { config, saveConfig } from "./config.svelte";
import { electronics } from "./electronics.svelte";
import { energyOrder, energyToFinish } from "./pitAdvisor";
import { LMU_REACTION_MS, pitMenu, type PitMenuEntry, type PitNav } from "./pitMenu.svelte";
import { parsePitCommand } from "./pitVoice";
import type { Snapshot } from "./types";

export type FuelRow = "margin" | "apply";

class FuelPageController {
  cursor = $state<FuelRow>("apply");
  message = $state("");
  busy = $state(false);

  private renderers = 0;
  private channel: BroadcastChannel | null = null;

  constructor() {
    if (typeof window !== "undefined" && "BroadcastChannel" in window) {
      this.channel = new BroadcastChannel("mdt_fuelnav");
      this.channel.onmessage = (ev) => {
        if (ev.data?.nav) void this.handleNav(ev.data.nav as PitNav);
      };
    }
  }

  get margin(): number {
    return config.value.aiEngineer?.fuelMarginLaps ?? 0.5;
  }

  setMargin(v: number) {
    const cfg = config.value.aiEngineer;
    if (!cfg) return;
    cfg.fuelMarginLaps = Math.min(5, Math.max(0, Math.round(v * 2) / 2));
    saveConfig();
  }

  attach(): () => void {
    this.renderers += 1;
    const unwatch = pitMenu.watch();
    const untrack = electronics.track();
    return () => {
      this.renderers = Math.max(0, this.renderers - 1);
      unwatch();
      untrack();
    };
  }

  nav(dir: PitNav) {
    if (this.renderers > 0) void this.handleNav(dir);
    else this.channel?.postMessage({ nav: dir });
  }

  private async handleNav(dir: PitNav) {
    if (this.renderers === 0) return;
    if (dir === "up" || dir === "down") {
      this.cursor = this.cursor === "margin" ? "apply" : "margin";
      return;
    }
    // LMU's MFD may take the same left/right on its own page: then the driver is using the game's
    // menu, so MDT follows it to that page and leaves the change alone.
    const pressAt = performance.now();
    const base: PitMenuEntry[] = pitMenu.gameMenu;
    await new Promise((r) => setTimeout(r, LMU_REACTION_MS));
    if ((await pitMenu.followLmuChange(base)) || (await electronics.followLmuChange(pressAt))) return;
    if (this.cursor === "margin") this.setMargin(this.margin + (dir === "right" ? 0.5 : -0.5));
    // Applied after the check, so MDT's own change is never taken for LMU's.
    if (this.cursor === "apply" && dir === "right") {
      this.message = await this.applyEnergy((await api.getSnapshot().catch(() => null)) ?? null);
    }
  }

  /** Sets in the pit menu the energy to reach the end plus the margin. Returns the radio reply. */
  async applyEnergy(snap: Snapshot | null): Promise<string> {
    const need = energyToFinish(snap, this.margin);
    if (!need) return "Aún no tengo consumo: necesito una vuelta lanzada y que la sesión tenga final.";
    if (!isNativeTauri()) return "";
    this.busy = true;
    try {
      const menu = await invoke<PitMenuEntry[]>("lmu_pit_menu");
      const plan = parsePitCommand(energyOrder(need), menu);
      if (!plan?.changes.length) return "No encuentro la energía en el menú de boxes.";
      await pitMenu.applyChanges(plan.changes);
      const margin = this.margin ? ` con ${String(this.margin).replace(".", ",")} vueltas de margen` : "";
      return `Hecho, ${plan.said.join(", ")}. Te llega para unas ${Math.round(need.lapsAfter)} vueltas${margin}.`;
    } catch (e) {
      return `No he podido cambiar la parada: ${String(e)}`;
    } finally {
      this.busy = false;
    }
  }
}

export const fuelPage = new FuelPageController();
