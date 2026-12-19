import { invoke } from "@tauri-apps/api/core";
import { isNativeTauri } from "./api";
import type { Audio3DConfig } from "./config.svelte";

/** Sends the Audio 3D settings to the native WASAPI engine (FX page and «Máximo rendimiento»). */
export function pushAudio3D(a: Audio3DConfig) {
  if (!isNativeTauri()) return;
  void invoke("update_audio3d", {
    params: {
      enabled: Boolean(a.enabled),
      mode: a.mode ?? 0,
      wetMix: a.wetMix ?? 0.48,
      spatialWidth: a.spatialWidth ?? 0.72,
      cockpitReverb: a.cockpitReverb ?? 0.36,
      subBassPunch: a.subBassPunch ?? 0.42,
      helmetResonance: a.helmetResonance ?? 0.2,
      gforcePanning: Boolean(a.gforcePanning),
      aeroWind: a.aeroWind ?? 0.18,
      eqSubDb: a.eqSubDb ?? 0,
      eqBassDb: a.eqBassDb ?? 0,
      eqMidDb: a.eqMidDb ?? 0,
      eqPresenceDb: a.eqPresenceDb ?? 0,
      eqAirDb: a.eqAirDb ?? 0,
      autoByClass: Boolean(a.autoByClass),
      rivalProximity: a.rivalProximity ?? 0.45,
    },
  }).catch(() => {});
}
