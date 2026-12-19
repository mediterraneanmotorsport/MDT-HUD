// Pictures of the ApexPit voices (voice cards in Ajustes, VoicePhotoPicker.svelte). Every picture is
// stored as a 256 px square JPEG `foto.jpg` in the voice's folder (set_qwen3_voice_photo).

export const PHOTO_SIZE = 256;

/** Ready-made pictures: an icon on a gradient, drawn here (no image files to ship). */
export const PRESET_AVATARS: { icon: string; from: string; to: string }[] = [
  { icon: "🎧", from: "#0ea5e9", to: "#1e3a8a" },
  { icon: "👨‍🔧", from: "#f97316", to: "#7c2d12" },
  { icon: "👩‍🔧", from: "#ec4899", to: "#701a75" },
  { icon: "🧑‍✈️", from: "#22c55e", to: "#14532d" },
  { icon: "🏁", from: "#64748b", to: "#0f172a" },
  { icon: "🏎️", from: "#ef4444", to: "#7f1d1d" },
  { icon: "📻", from: "#eab308", to: "#713f12" },
  { icon: "🛠️", from: "#14b8a6", to: "#134e4a" },
  { icon: "🦅", from: "#a855f7", to: "#3b0764" },
  { icon: "🐺", from: "#94a3b8", to: "#1e293b" },
  { icon: "⚡", from: "#facc15", to: "#a16207" },
  { icon: "🔥", from: "#fb923c", to: "#9a3412" },
];

/** Initials for a voice without a picture ("Mi Ingeniera" -> "MI", "Antonio" -> "AN"). */
export function initials(name: string): string {
  const parts = name
    .replace(/[_-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return Array.from(parts[0]).slice(0, 2).join("").toUpperCase();
  return (Array.from(parts[0])[0] + Array.from(parts[1])[0]).toUpperCase();
}

/** A steady colour per name, for the initials' background. */
export function nameHue(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) % 360;
  return h;
}

function canvas(): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = PHOTO_SIZE;
  c.height = PHOTO_SIZE;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("No se pudo preparar la imagen.");
  return [c, ctx];
}

/** JPEG bytes (base64, no data: prefix) of a canvas. */
function jpegBase64(c: HTMLCanvasElement): string {
  return c.toDataURL("image/jpeg", 0.88).split(",")[1] ?? "";
}

/** A ready-made picture as JPEG base64. */
export function presetPhoto(preset: (typeof PRESET_AVATARS)[number]): string {
  const [c, ctx] = canvas();
  const g = ctx.createLinearGradient(0, 0, PHOTO_SIZE, PHOTO_SIZE);
  g.addColorStop(0, preset.from);
  g.addColorStop(1, preset.to);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, PHOTO_SIZE, PHOTO_SIZE);
  ctx.font = `${Math.round(PHOTO_SIZE * 0.55)}px "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(preset.icon, PHOTO_SIZE / 2, PHOTO_SIZE / 2 + PHOTO_SIZE * 0.03);
  return jpegBase64(c);
}

/** Any image file, cropped to its centre square and scaled to 256 px, as JPEG base64. */
export async function fileToPhoto(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("No se pudo abrir esa imagen."));
      el.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (!side) throw new Error("No se pudo abrir esa imagen.");
    const [c, ctx] = canvas();
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
    return jpegBase64(c);
  } finally {
    URL.revokeObjectURL(url);
  }
}
