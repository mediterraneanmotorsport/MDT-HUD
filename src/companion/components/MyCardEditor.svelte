<script lang="ts">
  // "Mi tarjeta de piloto": the driver's own broadcast card (colours, texture, logo, photo,
  // texts), with a live preview. Shown by the TV driver card when the camera is on the player.
  import { config, saveConfig, DEFAULT_MY_CARD, type CardDesign } from "../../lib/config.svelte";
  import { live } from "../../lib/live.svelte";
  import TvDriverCard from "../../overlay/widgets/TvDriverCard.svelte";
  import Toggle from "./Toggle.svelte";

  const card = $derived(config.value.general.myCard ?? DEFAULT_MY_CARD);

  function ensure(): CardDesign {
    const g = config.value.general;
    if (!g.myCard) g.myCard = { ...DEFAULT_MY_CARD };
    return g.myCard;
  }
  function set<K extends keyof CardDesign>(key: K, value: CardDesign[K]) {
    ensure()[key] = value;
    saveConfig();
  }

  const PRESETS: { name: string; from: string; to: string; accent: string; tagColor: string; textColor?: "light" | "dark" }[] = [
    { name: "MDT", from: "#0b4fd6", to: "#05070c", accent: "#ff7a00", tagColor: "#ff7a00" },
    { name: "Naranja MDT", from: "#ff7a00", to: "#0b1430", accent: "#ffffff", tagColor: "#0b4fd6" },
    { name: "Rojo racing", from: "#e10600", to: "#5a0000", accent: "#ffcf00", tagColor: "#0b1f4d" },
    { name: "Blanco y azul", from: "#f4f6fa", to: "#9fb3d1", accent: "#0b4fd6", tagColor: "#0b4fd6", textColor: "dark" },
    { name: "Verde británico", from: "#0a6b4f", to: "#04241b", accent: "#cedc00", tagColor: "#0a3b2c" },
    { name: "Negro y oro", from: "#2a2a2a", to: "#050505", accent: "#c9a227", tagColor: "#c9a227" },
    { name: "Rosa", from: "#ff4fa3", to: "#7a0f4c", accent: "#ffd1e8", tagColor: "#7a0f4c" },
    { name: "Amarillo", from: "#f5c400", to: "#5c4400", accent: "#111111", tagColor: "#111111", textColor: "dark" },
  ];

  function applyPreset(p: (typeof PRESETS)[number]) {
    const c = ensure();
    c.from = p.from;
    c.to = p.to;
    c.accent = p.accent;
    c.tagColor = p.tagColor;
    c.textColor = p.textColor ?? "light";
    saveConfig();
  }

  /** Loads an image, scaled down to `maxH` px high, as a PNG data URL kept in the config. */
  async function pick(e: Event, key: "logoImage" | "photo", maxH: number) {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const scale = Math.min(1, maxH / img.naturalHeight);
      const c = document.createElement("canvas");
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      set(key, c.toDataURL("image/png"));
      if (key === "logoImage") set("logo", "image");
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /** How far the photo sticks out above the card, so the preview leaves room for it. */
  const photoOut = $derived(card.photo ? Math.max(0, (card.photoSize ?? 92) - 92 - (card.photoY ?? 0)) : 0);

  const me = $derived(live.snap?.vehicles.find((v) => v.isPlayer));
  const sample = $derived({
    id: 1,
    number: me?.number || "77",
    driver: me?.driver || config.value.spotter?.driverName || "Tu nombre",
    team: me?.team || "",
    vehicle: me?.vehicle || "",
    model: me?.model || "Ferrari 499P",
    class: me?.class || "Hypercar",
    place: me?.place || 1,
    classPlace: me?.classPlace || 1,
  });
</script>

<div class="space-y-3 rounded-xl border border-line bg-surface-2/40 p-4 text-xs">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="max-w-xl">
      <div class="text-sm font-bold text-fg">🪪 Mi tarjeta de piloto</div>
      <div class="mt-0.5 text-[11px] leading-snug text-muted">
        Tu propia tarjeta de estilo TV: sale en la «Tarjeta TV de Piloto Enfocado» cuando la cámara te enfoca a ti. Los demás
        pilotos llevan los colores de su equipo.
      </div>
    </div>
    <Toggle checked={card.enabled} label="Usar mi tarjeta" onchange={(v) => set("enabled", v)} />
  </div>

  <!-- Live preview -->
  <div class="overflow-hidden rounded-lg bg-[repeating-conic-gradient(#1b1f27_0_25%,#151820_0_50%)] bg-[length:16px_16px] p-3">
    <div class="origin-top-left scale-[0.82]" style:height="{97 + photoOut}px" style:padding-top="{photoOut}px">
      <TvDriverCard driver={sample} design={card} animate={false} />
    </div>
  </div>

  <div>
    <div class="mb-1 font-semibold text-muted uppercase">Plantillas</div>
    <div class="flex flex-wrap gap-1.5">
      {#each PRESETS as p (p.name)}
        <button
          type="button"
          class="flex cursor-pointer items-center gap-1.5 rounded-md border border-white/10 px-2 py-1 hover:border-accent"
          onclick={() => applyPreset(p)}
        >
          <span class="h-3.5 w-7 rounded-sm" style:background="linear-gradient(100deg, {p.from}, {p.to})"></span>
          <span class="h-3.5 w-1.5 rounded-sm" style:background={p.accent}></span>
          {p.name}
        </button>
      {/each}
    </div>
  </div>

  <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
    {#each [
      { key: "from", label: "Color principal" },
      { key: "to", label: "Degradado hacia" },
      { key: "accent", label: "Línea inferior" },
      { key: "tagColor", label: "Etiqueta" },
    ] as c (c.key)}
      <label class="flex items-center gap-2">
        <input type="color" class="h-8 w-10 cursor-pointer rounded border border-white/10 bg-transparent"
          value={card[c.key as "from"]}
          oninput={(e) => set(c.key as "from", (e.currentTarget as HTMLInputElement).value)} />
        <span>{c.label}</span>
      </label>
    {/each}
  </div>

  <div class="grid gap-3 sm:grid-cols-3">
    <label class="flex flex-col gap-1">
      <span class="text-muted">Textura</span>
      <select class="field py-1.5 text-xs" value={card.pattern} onchange={(e) => set("pattern", (e.currentTarget as HTMLSelectElement).value as CardDesign["pattern"])}>
        <option value="stripes">Rayas diagonales</option>
        <option value="carbon">Fibra de carbono</option>
        <option value="chevrons">Chevrones</option>
        <option value="plain">Liso</option>
      </select>
    </label>
    <label class="flex flex-col gap-1">
      <span class="text-muted">Texto</span>
      <select class="field py-1.5 text-xs" value={card.textColor} onchange={(e) => set("textColor", (e.currentTarget as HTMLSelectElement).value as CardDesign["textColor"])}>
        <option value="light">Blanco (fondos oscuros)</option>
        <option value="dark">Negro (fondos claros)</option>
      </select>
    </label>
    <label class="flex flex-col gap-1">
      <span class="text-muted">Logo</span>
      <select class="field py-1.5 text-xs" value={card.logo} onchange={(e) => set("logo", (e.currentTarget as HTMLSelectElement).value as CardDesign["logo"])}>
        <option value="mdt">MDT</option>
        <option value="brand">Marca del coche</option>
        <option value="image" disabled={!card.logoImage}>Mi imagen</option>
        <option value="none">Ninguno</option>
      </select>
    </label>
  </div>

  <div class="grid gap-3 sm:grid-cols-4">
    <label class="flex flex-col gap-1 sm:col-span-2">
      <span class="text-muted">Nombre (vacío = el del juego)</span>
      <input class="field py-1.5 text-xs" maxlength="28" value={card.name} oninput={(e) => set("name", (e.currentTarget as HTMLInputElement).value)} />
    </label>
    <label class="flex flex-col gap-1">
      <span class="text-muted">Dorsal (vacío = el del juego)</span>
      <input class="field py-1.5 text-xs" maxlength="3" value={card.number} oninput={(e) => set("number", (e.currentTarget as HTMLInputElement).value)} />
    </label>
    <label class="flex flex-col gap-1">
      <span class="text-muted">Etiqueta (vacío = ninguna)</span>
      <input class="field py-1.5 text-xs" maxlength="14" value={card.tag} oninput={(e) => set("tag", (e.currentTarget as HTMLInputElement).value.toUpperCase())} />
    </label>
    <label class="flex flex-col gap-1 sm:col-span-2">
      <span class="text-muted">Equipo (vacío = el del juego)</span>
      <input class="field py-1.5 text-xs" maxlength="34" value={card.team} oninput={(e) => set("team", (e.currentTarget as HTMLInputElement).value)} />
    </label>
  </div>

  <div class="flex flex-wrap items-center gap-2">
    <label class="btn cursor-pointer px-2.5 py-1 text-xs">
      🖼️ Subir mi logo
      <input type="file" accept="image/png,image/webp,image/jpeg,image/svg+xml" class="hidden" onchange={(e) => pick(e, "logoImage", 256)} />
    </label>
    <label class="btn cursor-pointer px-2.5 py-1 text-xs">
      📷 Subir mi foto
      <input type="file" accept="image/png,image/webp,image/jpeg" class="hidden" onchange={(e) => pick(e, "photo", 520)} />
    </label>
    {#if card.photo}
      <button type="button" class="cursor-pointer text-[11px] text-muted underline hover:text-fg" onclick={() => set("photo", "")}>Quitar foto</button>
    {/if}
    {#if card.logoImage}
      <button type="button" class="cursor-pointer text-[11px] text-muted underline hover:text-fg" onclick={() => { set("logoImage", ""); if (card.logo === "image") set("logo", "mdt"); }}>Quitar logo</button>
    {/if}
    <span class="text-[10px] text-muted">La foto queda mejor recortada, en PNG con fondo transparente.</span>
    <button type="button" class="ml-auto cursor-pointer text-[11px] text-muted underline hover:text-fg"
      onclick={() => { config.value.general.myCard = { ...DEFAULT_MY_CARD, enabled: card.enabled }; saveConfig(); }}>
      Restablecer
    </button>
  </div>

  {#if card.photo}
    <div class="grid gap-x-4 gap-y-2 rounded-lg border border-white/10 bg-black/20 p-3 text-xs sm:grid-cols-3">
      <label class="flex flex-col gap-1">
        <span class="flex justify-between text-muted"><span>Tamaño de la foto</span><span class="font-mono text-fg">{card.photoSize ?? 92} px</span></span>
        <input type="range" min="60" max="300" step="2" value={card.photoSize ?? 92} oninput={(e) => set("photoSize", Number((e.currentTarget as HTMLInputElement).value))} />
      </label>
      <label class="flex flex-col gap-1">
        <span class="flex justify-between text-muted"><span>Posición horizontal</span><span class="font-mono text-fg">{card.photoX ?? 230} px</span></span>
        <input type="range" min="-60" max="620" step="2" value={card.photoX ?? 230} oninput={(e) => set("photoX", Number((e.currentTarget as HTMLInputElement).value))} />
      </label>
      <label class="flex flex-col gap-1">
        <span class="flex justify-between text-muted"><span>Posición vertical</span><span class="font-mono text-fg">{(card.photoY ?? 0) > 0 ? "+" : ""}{card.photoY ?? 0} px</span></span>
        <input type="range" min="-120" max="60" step="2" value={card.photoY ?? 0} oninput={(e) => set("photoY", Number((e.currentTarget as HTMLInputElement).value))} />
      </label>
      <label class="flex items-center gap-2 sm:col-span-2">
        <input type="checkbox" checked={card.photoFade ?? true} onchange={(e) => set("photoFade", (e.currentTarget as HTMLInputElement).checked)} />
        <span>Difuminar los lados de la foto</span>
      </label>
      <button type="button" class="cursor-pointer justify-self-end text-[11px] text-muted underline hover:text-fg"
        onclick={() => { set("photoSize", 92); set("photoX", 230); set("photoY", 0); set("photoFade", true); }}>
        Foto como al principio
      </button>
      <span class="text-[10px] text-muted sm:col-span-3">Más grande que 92 px sobresale por arriba de la tarjeta, como en las retransmisiones. Con la posición vertical la subes o bajas.</span>
    </div>
  {/if}
</div>
