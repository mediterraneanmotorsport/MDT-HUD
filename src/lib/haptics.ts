// Seat haptics (src-tauri/src/haptics.rs): sends the saved settings to the haptics engine.
import { invoke } from "@tauri-apps/api/core";
import { isNativeTauri } from "./api";
import { config } from "./config.svelte";

export function pushHaptics() {
  const h = config.value.general.haptics;
  if (!h || !isNativeTauri()) return;
  void invoke("haptics_config", { config: { ...h, zones: [...h.zones] } }).catch(() => {});
}
