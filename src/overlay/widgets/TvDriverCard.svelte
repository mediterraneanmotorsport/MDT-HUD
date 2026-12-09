<script lang="ts">
  // Broadcast driver card: team-coloured gradient, logo, big number, class, name, team, and a tab
  // with the position and a camera tag ("ONBOARD"). Colours from lib/teamColors.ts, or the driver's
  // own design (Ajustes › Mi tarjeta de piloto) when `design` is given.
  import { fly } from "svelte/transition";
  import type { CardDesign } from "../../lib/config.svelte";
  import { classColor } from "../../lib/format";
  import { teamTheme } from "../../lib/teamColors";
  import CarLogo from "../CarLogo.svelte";

  interface Car {
    id: number;
    number?: string;
    driver: string;
    team?: string;
    vehicle?: string;
    model?: string;
    class: string;
    place: number;
    classPlace?: number;
  }
  let {
    driver,
    showLogo = true,
    tag = "ONBOARD",
    design = null,
    animate = true,
    pill = null,
    title = "",
    subtitle = "",
    tabText = "",
    tagColor = "",
  }: {
    driver: Car;
    showLogo?: boolean;
    tag?: string;
    design?: CardDesign | null;
    animate?: boolean;
    /** Event cards: the tag above the name (default: the class, in its colour). */
    pill?: { text: string; color: string } | null;
    /** Event cards: replace the name / team line / the "P3" in the tab / the tag colour. */
    title?: string;
    subtitle?: string;
    tabText?: string;
    tagColor?: string;
  } = $props();

  const cColor = $derived(classColor(driver.class));
  const th = $derived(design ? { from: design.from, to: design.to, accent: design.accent } : teamTheme(driver, cColor));
  const logo = $derived(design ? design.logo : showLogo ? "brand" : "none");
  const ink = $derived(design?.textColor === "dark" ? "#0d0f14" : "#ffffff");
  const number = $derived(design?.number?.trim() || driver.number || String(driver.id));
  const name = $derived(title || design?.name?.trim() || driver.driver);
  const team = $derived(subtitle || design?.team?.trim() || driver.team || driver.vehicle || "");
  const label = $derived(tagColor ? tag : design ? design.tag.trim() : tag);
  const pattern = $derived.by(() => {
    switch (design?.pattern ?? "stripes") {
      case "carbon":
        return "repeating-linear-gradient(45deg, rgb(0 0 0 / 0.18) 0 3px, transparent 3px 6px), repeating-linear-gradient(-45deg, rgb(255 255 255 / 0.05) 0 3px, transparent 3px 6px)";
      case "chevrons":
        return "repeating-linear-gradient(60deg, transparent 0 26px, rgb(255 255 255 / 0.08) 26px 34px), repeating-linear-gradient(-60deg, transparent 0 26px, rgb(255 255 255 / 0.05) 26px 34px)";
      case "plain":
        return "none";
      default:
        return "repeating-linear-gradient(115deg, transparent 0 22px, rgb(255 255 255 / 0.07) 22px 24px)";
    }
  });
</script>

<div transition:fly={{ x: animate ? -40 : 0, duration: animate ? 320 : 0 }} class="relative h-[118px] w-[660px] select-none" style:color={ink}>
  <!-- Main panel: gradient, cut on the right -->
  <div
    class="absolute inset-x-0 top-0 h-[92px] overflow-hidden shadow-2xl"
    style:clip-path="polygon(0 0, 100% 0, 96.5% 100%, 0 100%)"
    style:background="linear-gradient(100deg, {th.from} 0%, {th.from} 38%, {th.to} 100%)"
  >
    <div class="absolute inset-0 opacity-30" style:background={pattern}></div>
    <div class="absolute inset-x-0 top-0 h-1/2" style="background: linear-gradient(180deg, rgb(255 255 255 / 0.2), transparent)"></div>
    <div class="absolute inset-x-0 bottom-0 h-1/3" style="background: linear-gradient(0deg, rgb(0 0 0 / 0.28), transparent)"></div>
    {#if logo === "brand"}
      <div class="absolute -bottom-8 right-28 opacity-[0.09]">
        <CarLogo model={driver.model ?? ""} entry={driver.vehicle ?? ""} size={150} />
      </div>
    {:else if logo === "mdt" || (logo === "image" && design?.logoImage)}
      <img src={logo === "mdt" ? "/mdt-logo.png" : design?.logoImage} alt="" class="absolute -bottom-6 right-24 h-[130px] w-auto opacity-[0.08]" />
    {/if}
  </div>
  {#if design?.photo}
    <!-- Driver photo: its own size and place, free to stick out of the card -->
    {@const size = design.photoSize ?? 92}
    {@const fade = (design.photoFade ?? true) ? "linear-gradient(90deg, transparent, #000 18%, #000 82%, transparent)" : "none"}
    <img
      src={design.photo}
      alt=""
      class="pointer-events-none absolute w-auto max-w-none object-contain"
      style:height="{size}px"
      style:left="{design.photoX ?? 230}px"
      style:top="{92 - size + (design.photoY ?? 0)}px"
      style:mask-image={fade}
      style:-webkit-mask-image={fade}
    />
  {/if}
  <!-- Accent line under the panel -->
  <div class="absolute left-0 top-[92px] h-[3px] w-[93%]" style:background={th.accent}></div>

  <div class="absolute inset-x-0 top-0 flex h-[92px] items-center gap-4 pl-5 pr-10">
    {#if logo === "brand"}
      <div class="flex h-[62px] w-[62px] shrink-0 items-center justify-center drop-shadow-[0_2px_6px_rgba(0,0,0,0.5)]">
        <CarLogo model={driver.model ?? ""} entry={driver.vehicle ?? ""} size={56} />
      </div>
    {:else if logo === "mdt" || (logo === "image" && design?.logoImage)}
      <img src={logo === "mdt" ? "/mdt-logo.png" : design?.logoImage} alt="" class="h-[58px] w-[62px] shrink-0 object-contain drop-shadow-[0_2px_6px_rgba(0,0,0,0.5)]" />
    {/if}
    <div class="font-display shrink-0 text-[68px] leading-none font-black italic drop-shadow-[0_3px_8px_rgba(0,0,0,0.45)]">
      {number}
    </div>
    <div class="ml-auto flex min-w-0 flex-col items-end text-right">
      <div
        class="mb-1 px-3 py-[2px] text-[12px] font-black tracking-[0.18em] text-white uppercase italic shadow"
        style:background={pill?.color ?? cColor}
        style:clip-path="polygon(6% 0, 100% 0, 94% 100%, 0 100%)"
      >
        {pill?.text ?? driver.class}
      </div>
      <div class="font-display max-w-[400px] truncate text-[28px] leading-[1.05] font-black tracking-wide uppercase italic drop-shadow-[0_2px_4px_rgba(0,0,0,0.45)]">
        {name}
      </div>
      <div class="max-w-[400px] truncate text-[14px] font-semibold tracking-wide uppercase italic opacity-85">
        {team}
      </div>
    </div>
  </div>

  <!-- Tab under the card: position and the camera tag -->
  <div class="absolute right-[3.5%] top-[95px] flex h-[22px] items-stretch overflow-hidden text-[12px] font-black tracking-[0.2em] uppercase italic shadow-lg">
    <div class="flex items-center gap-1.5 bg-white px-3 text-[#0b1730]">
      <img src="/mdt-logo.png" alt="MDT" class="h-[14px] w-auto" />
      <span>{tabText || `P${driver.classPlace || driver.place}`}</span>
    </div>
    {#if label}
      <div class="flex items-center px-4 text-white" style:background={tagColor || design?.tagColor || "#0b1f4d"}>{label}</div>
    {/if}
  </div>
</div>
