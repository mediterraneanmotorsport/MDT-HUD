// Search over the Settings page: each entry says where an option lives (tab, collapsible group)
// and the text of its title, which `goToSetting` scrolls to and highlights. `keys` carries the
// words people actually type ("micro", "pantalla siguiente", "botón"…), beyond the title.
// Used by the search box in Settings and by the Ctrl+K command palette.

import { tick } from "svelte";
import { nav, type SettingsTab } from "./nav.svelte";

export interface SettingEntry {
  title: string;
  /** Where it is, shown under the result ("Volante y teclado › Panel MFD"). */
  where: string;
  keys: string;
  tab: SettingsTab;
  /** FxSection id to open first (General tab groups). */
  section?: string;
  /** Text of the element to scroll to (defaults to the title). */
  find?: string;
}

const C = "Volante y teclado";
const AI = "Ingeniero IA";
const G = "General";

export const SETTINGS_INDEX: SettingEntry[] = [
  // ---- Volante y teclado ----
  { title: "Hablar por radio (PTT)", where: `${C} › Radio`, keys: "ptt push to talk microfono boton hablar radio ingeniero voz", tab: "controls" },
  { title: "Informe rápido", where: `${C} › Radio`, keys: "informe resumen estado boton", tab: "controls" },
  { title: "Pantalla siguiente", where: `${C} › Panel MFD`, keys: "pagina siguiente mfd cambiar pantalla avpag boton", tab: "controls" },
  { title: "Pantalla anterior", where: `${C} › Panel MFD`, keys: "pagina anterior mfd cambiar pantalla repag boton", tab: "controls" },
  { title: "▲ Arriba", where: `${C} › Panel MFD`, keys: "flechas arriba abajo cruceta mfd navegar parada boxes", tab: "controls", find: "Arriba" },
  { title: "◂ Bajar valor / ▸ Subir valor", where: `${C} › Panel MFD`, keys: "izquierda derecha valor cambiar subir bajar mfd parada", tab: "controls", find: "Bajar valor" },
  { title: "Ocultar el MFD original de Le Mans Ultimate", where: `${C} › Panel MFD`, keys: "menu boxes lmu ocultar pit menu mfd juego", tab: "controls" },
  { title: "Mostrar / ocultar el HUD", where: `${C} › HUD y overlay`, keys: "ocultar overlay panico esconder hud boton tecla", tab: "controls" },
  { title: "Cambiar perfil de HUD", where: `${C} › HUD y overlay`, keys: "perfil siguiente cambiar layout boton tecla", tab: "controls" },
  { title: "Silenciar / activar los avisos de pista", where: `${C} › HUD y overlay`, keys: "mute silencio callar avisos pista spotter voces boton", tab: "controls" },
  { title: "FX onboard ON / OFF", where: `${C} › HUD y overlay`, keys: "fx filtro efectos activar desactivar boton tecla f9", tab: "controls" },
  { title: "Marcar momento", where: `${C} › HUD y overlay`, keys: "marca telemetria incidente timestamp", tab: "controls" },
  { title: "Atajos de teclado globales", where: C, keys: "atajos teclado combinacion ctrl shift hotkeys shortcuts teclas", tab: "controls" },
  { title: "Modo edición del HUD", where: `${C} › Atajos`, keys: "editar mover widgets arrastrar ctrl shift f9", tab: "controls" },
  { title: "Modo HUD limpio", where: `${C} › Atajos`, keys: "panico limpio f10 esencial ocultar widgets", tab: "controls" },
  { title: "Menú rápido en el juego", where: `${C} › Atajos`, keys: "menu rapido pausa juego videojuego ctrl shift f3 ajustes overlay mando lateral nvidia", tab: "controls" },
  { title: "Vista de paneles in-game (lateral / centrado)", where: `${C} › Atajos`, keys: "panel lateral nvidia izquierda centrado flotante menu rapido editor fx", tab: "controls", find: "Vista de paneles in-game" },
  { title: "Electrónica del coche (teclas de LMU)", where: C, keys: "preparar teclas tc abs mapa motor reparto frenos migracion regeneracion barras electronica keyboard", tab: "controls" },

  // ---- Ingeniero IA ----
  { title: "Radio: qué dice y cuánto", where: AI, keys: "avisos pista spotter coche al lado trafico banderas limites estrategia danos animo silenciar temas hablar menos silencio pesado mensajes frecuencia radio nivel temas sesion practica clasificacion qualy carrera", tab: "ai", section: "ai-radio" },
  { title: "Parada y electrónica", where: AI, keys: "margen energia combustible acabar vueltas prepara la parada asistente boxes", tab: "ai", section: "ai-parada" },
  { title: "Perfiles de electrónica", where: AI, keys: "perfil lluvia seco guardar cargar electronica tc abs", tab: "ai", section: "ai-parada" },
  { title: "Consejos de setup", where: AI, keys: "setup reglaje puesta a punto altura rozar fondo caida camber presiones conductos frenos radiador cinta reparto diferencial control traccion mejorar coche", tab: "ai", section: "ai-setup" },
  { title: "Motor de voz", where: `${AI} › Voz`, keys: "voz motor onnx qwen piper sintesis tts ingeniero voz apexpit ligero rendimiento procesador crear personaje mdtlabs", tab: "ai", section: "ai-voz" },
  { title: "Crear personaje con tu voz", where: `${AI} › Voz`, keys: "clonar voz personaje grabar microfono ingeniero propio asistente", tab: "ai", section: "ai-voz", find: "Crear personaje" },
  { title: "ApexPit · Servidor de voz", where: `${AI} › Voz`, keys: "apexpit qwen gpu vulkan clonar voz servidor instalar", tab: "ai", section: "ai-voz", find: "ApexPit · Servidor de voz" },
  { title: "Exportar / importar voz", where: `${AI} › Voz`, keys: "exportar importar voz paquete mdtvoice compartir audios cache", tab: "ai", section: "ai-voz", find: "Opciones avanzadas de la voz" },
  { title: "Sonido de la radio", where: `${AI} › Voz`, keys: "efecto radio filtro sonido wec f1 walkie volumen", tab: "ai", section: "ai-voz", find: "Sonido de la radio" },
  { title: "Prueba al ingeniero", where: `${AI} › Probar`, keys: "probar preguntar consola test ingeniero hablar", tab: "ai", section: "ai-probar" },
  { title: "Mi tarjeta de piloto", where: `${G} › Mi tarjeta`, keys: "tarjeta piloto onboard lower third colores logo foto dorsal broadcast tv", tab: "general", section: "settings-mycard", find: "Mi tarjeta de piloto" },
  { title: "Stream Deck (instalar el plugin de MDT)", where: "Ajustes › Dispositivos", keys: "stream deck streamdeck elgato teclas botones plugin instalar datos en vivo", tab: "devices", find: "Stream Deck" },
  { title: "Vibración en el asiento (HF8)", where: "Ajustes › Dispositivos", keys: "vibracion asiento hf8 next level racing haptico bass shaker motores dispositivos", tab: "devices", find: "Vibración en el asiento" },
  { title: "Cerebro IA (CPU / GPU Vulkan)", where: AI, keys: "cerebro llm ollama lm studio modelo inteligencia mdt ia preguntas qwen cpu gpu vulkan grafica", tab: "ai", section: "ai-cerebro", find: "Cerebro IA" },
  { title: "Personalidad del ingeniero", where: AI, keys: "personalidad estilo ingeniero motivador estratega showman", tab: "ai", section: "ai-cerebro", find: "Personalidad" },
  { title: "Dispositivos de audio (micrófono y salida)", where: AI, keys: "micro microfono auriculares altavoces salida entrada audio sonido", tab: "ai", section: "ai-audio", find: "Dispositivos de audio" },
  { title: "Reconocimiento de voz", where: `${AI} › Audio`, keys: "whisper transcripcion entender voz reconocimiento probar micro alta precision modelo small", tab: "ai", section: "ai-audio", find: "Reconocimiento de voz" },
  { title: "Comandos de voz", where: AI, keys: "guia comandos ordenes preguntas que decir voz prepara la parada", tab: "ai", section: "ai-audio", find: "Guía de comandos de voz" },

  // ---- Radio del ingeniero: nombre y curvas (los avisos de pista son los temas de la radio) ----
  { title: "Tu nombre en la radio", where: `${AI} › Radio`, keys: "nombre apodo piloto radio llama", tab: "ai", section: "ai-radio", find: "Tu nombre en la radio" },
  { title: "Cuántas veces dice tu nombre", where: `${AI} › Radio`, keys: "frecuencia nombre veces porcentaje dice mi nombre llama repite apodo", tab: "ai", section: "ai-radio", find: "Cuántas veces dice tu nombre" },
  { title: "No molestar en curva rápida", where: `${AI} › Radio`, keys: "curva frenada molestar callar esperar recta", tab: "ai", section: "ai-radio", find: "No molestar en curva" },
  { title: "Cola de radio: cuánto espera un aviso", where: `${AI} › Radio`, keys: "cola espera turno descarta descartar tarde esperar avisos ocupada", tab: "ai", section: "ai-radio", find: "Cola de radio" },
  { title: "Juntar avisos seguidos", where: `${AI} › Radio`, keys: "juntar unir agrupar avisos frase seguidos varios", tab: "ai", section: "ai-radio", find: "Juntar avisos seguidos" },
  { title: "Registro de radio", where: `${AI} › Radio`, keys: "registro log guardar historial revisar carrera cortado descartado dicho", tab: "ai", section: "ai-radio", find: "Guardar todo en el registro" },

  // ---- General ----
  { title: "Diseño de la aplicación", where: `${G} › Aspecto`, keys: "diseño aplicacion ventana minimal aspecto estilo interfaz ui", tab: "general", section: "settings-look", find: "Diseño de la aplicación" },
  { title: "Tamaño de la interfaz", where: `${G} › Aspecto`, keys: "tamaño interfaz zoom escala grande pequeño letra texto ampliar ventana maximizar", tab: "general", section: "settings-look", find: "Tamaño de la interfaz" },
  { title: "Tema y color del HUD", where: `${G} › Aspecto`, keys: "tema color colores apariencia acento apex", tab: "general", section: "settings-look" },
  { title: "Unidades", where: `${G} › Aspecto`, keys: "unidades km/h mph celsius litros galones metrico imperial", tab: "general", section: "settings-look" },
  { title: "Monitor del overlay", where: `${G} › Aspecto`, keys: "monitor pantalla triple screen donde sale hud", tab: "general", section: "settings-look" },
  { title: "Compañeros de equipo", where: `${G} › Aspecto`, keys: "equipo companeros resaltar pilotos", tab: "general", section: "settings-look", find: "Compañeros de equipo" },
  { title: "Modo noche automático", where: `${G} › Aspecto`, keys: "noche oscuro brillo luminosidad", tab: "general", section: "settings-look", find: "Modo Noche" },
  { title: "Luces ambientales", where: `${G} › Aspecto`, keys: "luces bordes ambiente", tab: "general", section: "settings-look", find: "Luces ambientales" },
  { title: "Ocultar overlay fuera de pista", where: `${G} › Comportamiento`, keys: "ocultar menus garaje fuera pista", tab: "general", section: "settings-behaviour" },
  { title: "Ocultar overlay sin el juego delante", where: `${G} › Comportamiento`, keys: "alt tab primer plano ocultar", tab: "general", section: "settings-behaviour", find: "Ocultar overlay cuando el juego" },
  { title: "Perfiles automáticos por categoría", where: `${G} › Comportamiento`, keys: "perfil automatico hypercar lmp2 gt3 categoria coche", tab: "general", section: "settings-behaviour", find: "Perfiles automáticos" },
  { title: "Modo Qualy / Hotlap", where: `${G} › Comportamiento`, keys: "qualy clasificacion hotlap", tab: "general", section: "settings-behaviour", find: "Modo Qualy" },
  { title: "Tasa de refresco del overlay", where: `${G} › Comportamiento`, keys: "hz refresco fps rendimiento actualizacion", tab: "general", section: "settings-behaviour", find: "Tasa de refresco" },
  { title: "Guías magnéticas y cuadrícula", where: `${G} › Edición`, keys: "snap cuadricula alinear guias mover widgets", tab: "general", section: "settings-edit", find: "Guías magnéticas" },
  { title: "Animaciones del HUD", where: `${G} › Animaciones`, keys: "animaciones efectos adelantamiento banderas semaforo parpadeo parpadea parpadeos destello destellos bateria limitador bordes pantalla quitar desactivar", tab: "general", section: "settings-anim", find: "Centro de Animaciones" },
  { title: "Animación de arranque al salir a pista", where: `${G} › Animaciones`, keys: "arranque salir pista animacion sonido encendido", tab: "general", section: "settings-anim", find: "Animación de arranque" },
  { title: "Animación al abrir y cerrar la app", where: `${G} › Animaciones`, keys: "abrir cerrar inicio salida intro animacion arranque app", tab: "general", section: "settings-anim", find: "Animación al abrir y cerrar" },
  { title: "Animación al actualizar", where: `${G} › Animaciones`, keys: "actualizacion update animacion broadcast nueva version", tab: "general", section: "settings-anim", find: "Animación al actualizar" },
  { title: "Modo broadcast", where: `${G} › Broadcast`, keys: "broadcast streaming espectador obs retransmision", tab: "general", section: "settings-broadcast", find: "Modo Broadcast" },
  { title: "Iniciar con Windows", where: `${G} › Sistema`, keys: "arranque inicio windows automatico", tab: "general", section: "settings-system", find: "Iniciar automáticamente" },
  { title: "Minimizar a la bandeja", where: `${G} › Sistema`, keys: "bandeja cerrar segundo plano tray", tab: "general", section: "settings-system", find: "Minimizar a la bandeja" },
  { title: "Buscar actualizaciones / versión", where: `${G} › Sistema`, keys: "actualizar version update nueva descargar", tab: "general", section: "settings-system", find: "Versión" },
  { title: "Carpeta de datos", where: `${G} › Sistema`, keys: "carpeta datos appdata vueltas laps db", tab: "general", section: "settings-system" },
  { title: "Copia de seguridad (.mdtprofile)", where: G, keys: "backup copia seguridad exportar importar configuracion perfil", tab: "general", section: "settings-backup", find: "Exportar / Importar configuración" },

  // ---- Discord y directo ----
  { title: "Discord (webhooks)", where: "Discord y directo", keys: "discord webhook enviar resultados", tab: "integrations", find: "Integración con Discord" },
  { title: "Retransmisión de telemetría en vivo", where: "Discord y directo", keys: "retransmision directo emisor compartir telemetria equipo", tab: "integrations", find: "Retransmisión de Telemetría" },
];

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9/ ]+/g, " ");

/** Best matches for `q`: every word must appear in the title, place or keywords. */
export function searchSettings(q: string, limit = 8): SettingEntry[] {
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return SETTINGS_INDEX.map((e) => {
    const title = norm(e.title);
    const hay = `${title} ${norm(e.where)} ${norm(e.keys)}`;
    if (!words.every((w) => hay.includes(w))) return null;
    const score = words.reduce((s, w) => s + (title.includes(w) ? 3 : 0) + (title.startsWith(w) ? 2 : 0), 0);
    return { e, score };
  })
    .filter((x): x is { e: SettingEntry; score: number } => x !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.e);
}

/** Opens the tab and group of `e`, scrolls to its title and makes it glow for a moment. */
export async function goToSetting(e: SettingEntry) {
  nav.page = "settings";
  nav.settingsTab = e.tab;
  await tick();
  if (e.section) window.dispatchEvent(new CustomEvent("mdt-open-section", { detail: e.section }));
  // The page and the group render on the next frames.
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 50));
    const target = findTitle(e.find ?? e.title);
    if (target) {
      const row =
        target.closest<HTMLElement>("[data-setting-row]") ??
        target.closest<HTMLElement>(".p-4, .p-3, .p-2\\.5, .rounded-lg") ??
        target;
      row.scrollIntoView({ behavior: "smooth", block: "center" });
      row.animate(
        [
          { boxShadow: "0 0 0 2px var(--color-accent), 0 0 28px var(--color-accent)" },
          { boxShadow: "0 0 0 2px var(--color-accent), 0 0 28px var(--color-accent)", offset: 0.6 },
          { boxShadow: "0 0 0 0 transparent" },
        ],
        { duration: 2200, easing: "ease-out" },
      );
      return;
    }
  }
}

function findTitle(text: string): HTMLElement | null {
  const want = norm(text).trim();
  const candidates = document.querySelectorAll<HTMLElement>(
    "main .font-medium, main .font-semibold, main .font-bold, main .font-black, main h3, main h4, main span, main div",
  );
  let best: HTMLElement | null = null;
  for (const el of candidates) {
    if (el.children.length > 3 || el.closest("[data-search-ui]")) continue;
    const t = norm(el.textContent ?? "").trim();
    if (!t.includes(want) || t.length > want.length + 60) continue;
    // The innermost (shortest) element that has the text.
    if (!best || (el.textContent ?? "").length < (best.textContent ?? "").length) best = el;
  }
  return best;
}
