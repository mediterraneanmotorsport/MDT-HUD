// The engineer voices that ship with MDT-HUD ("voces base"): their picture, the clip that plays
// on «Escuchar voz» (its own audio, so no ApexPit is needed to hear them) and the words on their
// card. Matched to a VocesMDTQwen profile by folder name, ignoring case and accents. Base voices
// keep their picture and can't be deleted from the app; every other profile is the user's own.
// Media live in public/voices/ (served at /voices/…).

export interface BaseVoice {
  /** Profile folder name in VocesMDTQwen. */
  profile: string;
  /** Name shown on the card. */
  name: string;
  role: string;
  tagline: string;
  photo?: string;
  /** Clip played by «Escuchar voz» (with sound). */
  video?: string;
  /** Glow colour of the card (CSS colour). */
  accent: string;
}

export const BASE_VOICES: BaseVoice[] = [
  {
    profile: "Sara",
    name: "Sara",
    role: "Ingeniera de pista",
    tagline: "Cercana, clara y siempre un paso por delante de la estrategia.",
    photo: "/voices/sara.jpg",
    video: "/voices/sara.mp4",
    accent: "#ff7a1a",
  },
  {
    profile: "Clara",
    name: "Clara",
    role: "Ingeniera de datos",
    tagline: "Telemetría en la mano y una sonrisa: te dice dónde están las décimas.",
    photo: "/voices/clara.jpg",
    video: "/voices/clara.mp4",
    accent: "#38bdf8",
  },
  {
    profile: "Carlos",
    name: "Carlos",
    role: "Jefe de ingenieros",
    tagline: "Mil carreras en el muro: sonrisa fácil y la estrategia bajo control.",
    photo: "/voices/carlos.jpg",
    video: "/voices/carlos.mp4",
    accent: "#818cf8",
  },
];

const key = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim();

/** The base voice behind a profile folder, if it is one. */
export function baseVoiceFor(profile: string): BaseVoice | undefined {
  const k = key(profile);
  return BASE_VOICES.find((b) => key(b.profile) === k);
}

/** Order of the showroom: base voices first (in BASE_VOICES order), then the user's by name. */
export function showroomOrder(a: string, b: string): number {
  const ia = BASE_VOICES.findIndex((v) => key(v.profile) === key(a));
  const ib = BASE_VOICES.findIndex((v) => key(v.profile) === key(b));
  if (ia !== ib) return (ia < 0 ? 1e3 : ia) - (ib < 0 ? 1e3 : ib);
  return a.localeCompare(b, "es", { sensitivity: "base" });
}

/** Name shown for a profile folder ("Mi_Ingeniera" → "Mi Ingeniera"). */
export function displayName(profile: string): string {
  return baseVoiceFor(profile)?.name ?? profile.replace(/_/g, " ");
}
