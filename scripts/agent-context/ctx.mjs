#!/usr/bin/env node
// Shared project memory for coding agents (Claude Code, Antigravity/Gemini). See AGENTS.md.
// Reads git and the memory documents; writes only memory documents, tasks/ and .agents/state/.
// Never commits, resets, stashes or touches application code. No dependencies (Node >= 18).

import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TASKS = path.join(ROOT, "tasks");
const ARCHIVE = path.join(TASKS, "archive");
const STATE = path.join(ROOT, ".agents", "state");
const STATES = ["PLANNED", "IN_PROGRESS", "BLOCKED", "PARTIALLY_IMPLEMENTED", "IMPLEMENTED", "VERIFIED", "CANCELLED"];
const OPEN = new Set(["PLANNED", "IN_PROGRESS", "BLOCKED", "PARTIALLY_IMPLEMENTED", "IMPLEMENTED"]);
const ACTIVE = new Set(["IN_PROGRESS", "BLOCKED", "PARTIALLY_IMPLEMENTED"]);
const CLAIM_HOURS = 12;
const STALE_DAYS = 3;
const LOG_MAX = 200;
const LOG_KEEP = 100;
const MEMORY_DOCS = ["AGENTS.md", "CLAUDE.md", "CURRENT_STATUS.md", "PROJECT_CONTEXT.md", "TECHNICAL_DECISIONS.md", "TASK_LOG.md", "HANDOFF.md"];
/** Files the user keeps locally (voices, caches): reported apart, never part of a handoff. */
const USER_LOCAL = /^VocesMDTQwen\//;
const SECRET = /(discord(app)?\.com\/api\/webhooks\/\S+|ghp_[A-Za-z0-9]{20,}|github_pat_\w{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|password\s*[:=]\s*\S+|token\s*[:=]\s*["']?[A-Za-z0-9_\-]{20,})/i;

// ------------------------------------------------------------------ small helpers

const rd = (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "");
const wr = (p, s) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, s.replace(/\r\n/g, "\n"), "utf8");
};
const now = () => new Date();
const pad = (n) => String(n).padStart(2, "0");
const day = (d = now()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const stamp = (d = now()) => `${day(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const agentName = (a) => (a || process.env.CTX_AGENT || "claude").toLowerCase();

function git(...args) {
  try {
    // trimEnd only: `git status --porcelain` lines start with a meaningful space (" M file").
    return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trimEnd();
  } catch {
    return "";
  }
}

function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        opt[k] = next;
        i++;
      } else opt[k] = true;
    } else pos.push(a);
  }
  return { pos, opt };
}

function logError(where, e) {
  try {
    fs.mkdirSync(STATE, { recursive: true });
    fs.appendFileSync(path.join(STATE, "hook-errors.log"), `${stamp()} ${where}: ${e?.stack || e}\n`);
  } catch {}
}

// ------------------------------------------------------------------ git state

function gitState() {
  const branch = git("rev-parse", "--abbrev-ref", "HEAD") || "?";
  const head = git("rev-parse", "--short", "HEAD") || "?";
  const subject = git("log", "-1", "--format=%s") || "";
  const date = git("log", "-1", "--format=%cd", "--date=format:%Y-%m-%d %H:%M") || "";
  const upstream = git("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}");
  let ahead = 0;
  let behind = 0;
  if (upstream) {
    const lr = git("rev-list", "--left-right", "--count", `${upstream}...HEAD`).split(/\s+/);
    behind = Number(lr[0] || 0);
    ahead = Number(lr[1] || 0);
  }
  const lines = git("status", "--porcelain=v1", "-uall").split("\n").filter(Boolean);
  const changes = lines.map((l) => ({ code: l.slice(0, 2), file: l.slice(3).replace(/^"|"$/g, "") }));
  const project = changes.filter((c) => !USER_LOCAL.test(c.file));
  const user = changes.filter((c) => USER_LOCAL.test(c.file));
  return { branch, head, subject, date, upstream, ahead, behind, project, user };
}

function changeSummary(list) {
  const m = list.filter((c) => c.code !== "??" && !c.code.includes("D")).length;
  const n = list.filter((c) => c.code === "??").length;
  const d = list.filter((c) => c.code.includes("D")).length;
  return `${m} modificados, ${n} nuevos, ${d} borrados`;
}

// ------------------------------------------------------------------ tasks

const FIELDS = ["Estado", "Prioridad", "Agente", "Reclamada", "Creada", "Actualizada", "Archivos", "Dependencias"];
const SECTIONS = ["Objetivo", "Descripción", "Criterios de aceptación", "Cambios realizados", "Validaciones", "Problemas", "Decisiones", "Próximo paso"];

function taskFiles() {
  if (!fs.existsSync(TASKS)) return [];
  return fs
    .readdirSync(TASKS)
    .filter((f) => /^T-\d{4}.*\.md$/.test(f))
    .sort()
    .map((f) => path.join(TASKS, f));
}

function parseTask(file) {
  const text = rd(file);
  const id = (path.basename(file).match(/^(T-\d{4})/) || [])[1];
  const title = (text.match(/^# T-\d{4} · (.+)$/m) || [])[1] || "";
  const f = {};
  for (const k of FIELDS) f[k] = ((text.match(new RegExp(`^- ${k}: (.*)$`, "m")) || [])[1] || "").trim();
  const sec = {};
  for (const s of SECTIONS) {
    const m = text.match(new RegExp(`^## ${s}\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, "m"));
    sec[s] = (m ? m[1] : "").trim();
  }
  return { file, id, title, f, sec, text };
}

function setField(text, key, value) {
  const re = new RegExp(`^- ${key}: .*$`, "m");
  return re.test(text) ? text.replace(re, `- ${key}: ${value}`) : text;
}

function appendToSection(text, section, line) {
  const re = new RegExp(`(^## ${section}\\n)([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, "m");
  const m = text.match(re);
  if (!m) return `${text.trimEnd()}\n\n## ${section}\n- ${line}\n`;
  const body = m[2].replace(/^- \(vacío\)\s*$/m, "").trimEnd();
  return text.replace(re, `${m[1]}${body ? `${body}\n` : ""}- ${line}\n\n`);
}

/** Real content of a section: bullet lines other than placeholders. */
function bullets(sectionText) {
  return sectionText
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^[-*] /.test(l) && !/^[-*] \((vacío|pendiente|ninguno)\)$/i.test(l));
}

function findTask(id) {
  const norm = /^T-\d{4}$/i.test(id) ? id.toUpperCase() : `T-${String(id).padStart(4, "0")}`;
  const f = taskFiles().find((p) => path.basename(p).startsWith(norm));
  if (!f) throw new Error(`No existe la tarea ${norm}`);
  return parseTask(f);
}

function slug(s) {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}

function nextId() {
  const ids = [...taskFiles(), ...(fs.existsSync(ARCHIVE) ? [rd(path.join(ARCHIVE, "INDEX.md"))] : [])]
    .join("\n")
    .match(/T-(\d{4})/g) || [];
  const max = ids.reduce((m, s) => Math.max(m, Number(s.slice(2))), 0);
  return `T-${String(max + 1).padStart(4, "0")}`;
}

function appendLog(agent, task, text) {
  const p = path.join(ROOT, "TASK_LOG.md");
  let s = rd(p);
  if (!s.includes("<!-- ctx:log -->")) s += "\n<!-- ctx:log -->\n";
  wr(p, `${s.trimEnd()}\n${stamp()} · ${agent} · ${task || "-"} · ${text.replace(/\n/g, " ")}\n`);
}

function writeIndex() {
  const rows = taskFiles().map(parseTask);
  const order = (t) => STATES.indexOf(t.f.Estado);
  rows.sort((a, b) => order(a) - order(b) || a.id.localeCompare(b.id));
  const lines = [
    "# Índice de tareas (generado por `ctx.mjs`, no editar)",
    "",
    "| Id | Estado | Prio | Agente | Título | Actualizada |",
    "|---|---|---|---|---|---|",
    ...rows.map((t) => `| ${t.id} | ${t.f.Estado} | ${t.f.Prioridad} | ${t.f.Agente || "-"} | [${t.title}](${path.basename(t.file)}) | ${t.f.Actualizada} |`),
    "",
    "Archivadas: `tasks/archive/`.",
    "",
  ];
  wr(path.join(TASKS, "INDEX.md"), lines.join("\n"));
}

function taskTemplate(id, title, prio, objective) {
  return `# ${id} · ${title}

- Estado: PLANNED
- Prioridad: ${prio}
- Agente: -
- Reclamada: -
- Creada: ${day()}
- Actualizada: ${day()}
- Archivos: -
- Dependencias: -

## Objetivo
${objective || "- (pendiente)"}

## Descripción
- (pendiente)

## Criterios de aceptación
- (pendiente)

## Cambios realizados
- (vacío)

## Validaciones
- (vacío)

## Problemas
- (vacío)

## Decisiones
- (vacío)

## Próximo paso
- (pendiente)
`;
}

function cmdTask(pos, opt) {
  const sub = pos[0];
  if (sub === "new") {
    const title = pos.slice(1).join(" ").trim();
    if (!title) throw new Error('Uso: task new "<título>" [--priority P1|P2|P3] [--objective "..."]');
    const dup = taskFiles().map(parseTask).find((t) => slug(t.title) === slug(title) && t.f.Estado !== "CANCELLED");
    if (dup) throw new Error(`Ya existe ${dup.id} con el mismo título: usa esa tarea.`);
    const id = nextId();
    const file = path.join(TASKS, `${id}-${slug(title)}.md`);
    wr(file, taskTemplate(id, title, opt.priority || "P2", opt.objective ? `- ${opt.objective}` : ""));
    appendLog(agentName(opt.agent), id, `creada: ${title}`);
    writeIndex();
    console.log(`${id} creada: ${path.relative(ROOT, file)}`);
    return;
  }
  if (sub === "list") {
    const rows = taskFiles().map(parseTask).filter((t) => opt.all || OPEN.has(t.f.Estado));
    writeIndex();
    if (!rows.length) return console.log("Sin tareas abiertas.");
    for (const t of rows) console.log(`${t.id}  ${t.f.Estado.padEnd(22)} ${t.f.Prioridad.padEnd(3)} ${(t.f.Agente || "-").padEnd(7)} ${t.title}`);
    return;
  }
  if (sub === "show") return console.log(findTask(pos[1]).text);
  if (sub === "claim") {
    const t = findTask(pos[1]);
    const agent = agentName(opt.agent);
    const claimedAt = Date.parse(t.f.Reclamada);
    const fresh = Number.isFinite(claimedAt) && Date.now() - claimedAt < CLAIM_HOURS * 3600e3;
    if (t.f.Agente && t.f.Agente !== "-" && t.f.Agente !== agent && fresh && ACTIVE.has(t.f.Estado) && !opt.force) {
      console.error(`CONFLICTO: ${t.id} la tiene ${t.f.Agente} desde ${t.f.Reclamada}. Pregunta al usuario (o --force si él lo autoriza).`);
      process.exitCode = 2;
      return;
    }
    let s = setField(t.text, "Agente", agent);
    s = setField(s, "Reclamada", `${now().toISOString().slice(0, 16)}Z`);
    s = setField(s, "Actualizada", day());
    if (t.f.Estado === "PLANNED") s = setField(s, "Estado", "IN_PROGRESS");
    wr(t.file, s);
    appendLog(agent, t.id, "reclamada");
    writeIndex();
    console.log(`${t.id} reclamada por ${agent}.`);
    return;
  }
  if (sub === "set") {
    const t = findTask(pos[1]);
    const st = String(pos[2] || "").toUpperCase();
    if (!STATES.includes(st)) throw new Error(`Estado no válido. Usa: ${STATES.join(", ")}`);
    const agent = agentName(opt.agent);
    let s = t.text;
    if (opt.note) s = appendToSection(s, st === "BLOCKED" ? "Problemas" : "Cambios realizados", `${day()} ${agent}: ${opt.note}`);
    if (opt.validation) s = appendToSection(s, "Validaciones", `${day()} ${agent}: ${opt.validation}`);
    if (st === "VERIFIED" && !bullets(parseTaskText(s).sec["Validaciones"]).length) {
      throw new Error(`${t.id}: no se puede marcar VERIFIED sin validaciones anotadas (usa --validation "comando → resultado").`);
    }
    s = setField(s, "Estado", st);
    s = setField(s, "Actualizada", day());
    if (["IMPLEMENTED", "VERIFIED", "CANCELLED"].includes(st)) s = setField(setField(s, "Agente", "-"), "Reclamada", "-");
    wr(t.file, s);
    appendLog(agent, t.id, `${t.f.Estado} → ${st}${opt.note ? `: ${opt.note}` : ""}`);
    writeIndex();
    console.log(`${t.id}: ${t.f.Estado} → ${st}`);
    return;
  }
  if (sub === "note") {
    const t = findTask(pos[1]);
    const section = opt.section || "Cambios realizados";
    if (!SECTIONS.includes(section)) throw new Error(`Sección no válida. Usa: ${SECTIONS.join(", ")}`);
    if (!opt.text) throw new Error('Uso: task note <id> --section "<sección>" --text "<texto>"');
    let s = appendToSection(t.text, section, `${day()} ${agentName(opt.agent)}: ${opt.text}`);
    s = setField(s, "Actualizada", day());
    if (opt.files) s = setField(s, "Archivos", opt.files);
    wr(t.file, s);
    writeIndex();
    console.log(`${t.id}: nota añadida en «${section}».`);
    return;
  }
  throw new Error("Uso: task new|list|show|claim|set|note …  (ctx.mjs help)");
}

function parseTaskText(text) {
  const tmp = path.join(STATE, "_tmp_task.md");
  wr(tmp, text);
  const t = parseTask(tmp);
  fs.unlinkSync(tmp);
  return t;
}

// ------------------------------------------------------------------ snapshot / status / check

function readSnapshot() {
  try {
    return JSON.parse(rd(path.join(STATE, "last-snapshot.json")) || "null");
  } catch {
    return null;
  }
}

function cmdSnapshot(opt) {
  const g = gitState();
  const snap = {
    time: now().toISOString(),
    agent: agentName(opt.agent),
    branch: g.branch,
    head: g.head,
    changed: g.project.map((c) => `${c.code} ${c.file}`),
  };
  wr(path.join(STATE, "last-snapshot.json"), JSON.stringify(snap, null, 2));
  const hist = path.join(STATE, "history.jsonl");
  const lines = rd(hist).split("\n").filter(Boolean).slice(-199);
  lines.push(JSON.stringify({ time: snap.time, agent: snap.agent, branch: snap.branch, head: snap.head, changed: snap.changed.length }));
  wr(hist, `${lines.join("\n")}\n`);
  if (!opt.quiet) console.log(`Snapshot guardado (${snap.branch} ${snap.head}, ${snap.changed.length} cambios sin confirmar).`);
}

function handoffHeader() {
  const s = rd(path.join(ROOT, "HANDOFF.md"));
  const m = s.match(/^- De: (.*) → A: (.*) · (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) · HEAD `([0-9a-f?]+)`/m);
  return m ? { from: m[1], to: m[2], when: m[3], head: m[4] } : null;
}

function statusBlockHead() {
  const s = rd(path.join(ROOT, "CURRENT_STATUS.md"));
  return (s.match(/<!-- ctx:git:start -->[\s\S]*?HEAD `([0-9a-f]+)`/) || [])[1] || "";
}

/** Problems found by comparing memory, tasks and git. Each: [level, text]. */
function findIssues(g = gitState()) {
  const out = [];
  for (const d of MEMORY_DOCS) if (!fs.existsSync(path.join(ROOT, d))) out.push(["ERROR", `Falta ${d}`]);
  const agentsSize = fs.existsSync(path.join(ROOT, "AGENTS.md")) ? fs.statSync(path.join(ROOT, "AGENTS.md")).size : 0;
  if (agentsSize > 24000) out.push(["AVISO", `AGENTS.md ocupa ${agentsSize} bytes (Antigravity admite 24.000 por archivo de reglas)`]);
  const statusLines = rd(path.join(ROOT, "CURRENT_STATUS.md")).split("\n").length;
  if (statusLines > 120) out.push(["AVISO", `CURRENT_STATUS.md tiene ${statusLines} líneas: resume (nivel 1 debe ser corto)`]);
  const logLines = rd(path.join(ROOT, "TASK_LOG.md")).split("\n").length;
  if (logLines > LOG_MAX) out.push(["AVISO", `TASK_LOG.md tiene ${logLines} líneas: ejecuta ctx.mjs compact --apply`]);
  const sh = statusBlockHead();
  if (sh && g.head !== "?" && !g.head.startsWith(sh) && !sh.startsWith(g.head)) {
    out.push(["AVISO", `CURRENT_STATUS.md dice HEAD ${sh} pero el repo está en ${g.head}: revisa el estado y ejecuta ctx.mjs status --write`]);
  }
  for (const d of MEMORY_DOCS) {
    const m = rd(path.join(ROOT, d)).match(SECRET);
    if (m) out.push(["ERROR", `Posible secreto en ${d}: «${m[0].slice(0, 24)}…» — bórralo`]);
  }
  const tasks = taskFiles().map(parseTask);
  const titles = new Map();
  for (const t of tasks) {
    if (!STATES.includes(t.f.Estado)) out.push(["ERROR", `${t.id}: estado «${t.f.Estado}» no válido`]);
    if (t.f.Estado === "VERIFIED" && !bullets(t.sec["Validaciones"]).length) out.push(["ERROR", `${t.id}: VERIFIED sin validaciones anotadas`]);
    const key = slug(t.title);
    if (titles.has(key) && t.f.Estado !== "CANCELLED") out.push(["AVISO", `${t.id} y ${titles.get(key)} parecen duplicadas`]);
    titles.set(key, t.id);
    if (t.f.Archivos && t.f.Archivos !== "-") {
      for (const f of t.f.Archivos.split(/,\s*/)) {
        const clean = f.replace(/`/g, "").replace(/[:#].*$/, "").trim();
        if (clean && !fs.existsSync(path.join(ROOT, clean))) out.push(["AVISO", `${t.id}: el archivo «${clean}» no existe`]);
      }
    }
    const upd = Date.parse(t.f.Actualizada);
    if (ACTIVE.has(t.f.Estado) && Number.isFinite(upd) && Date.now() - upd > STALE_DAYS * 86400e3) {
      out.push(["AVISO", `${t.id} lleva más de ${STALE_DAYS} días en ${t.f.Estado}: comprueba si sigue viva`]);
    }
  }
  // Two agents on the same files at once.
  const claimed = tasks.filter((t) => ACTIVE.has(t.f.Estado) && t.f.Agente && t.f.Agente !== "-");
  for (let i = 0; i < claimed.length; i++) {
    for (let j = i + 1; j < claimed.length; j++) {
      const a = claimed[i];
      const b = claimed[j];
      if (a.f.Agente === b.f.Agente) continue;
      const fa = new Set(a.f.Archivos.split(/,\s*/).filter((x) => x && x !== "-"));
      const shared = b.f.Archivos.split(/,\s*/).filter((x) => fa.has(x));
      if (shared.length) out.push(["CONFLICTO", `${a.id} (${a.f.Agente}) y ${b.id} (${b.f.Agente}) tocan ${shared.join(", ")} a la vez: usad ramas distintas`]);
    }
  }
  return out;
}

function sinceSnapshot(g) {
  const snap = readSnapshot();
  if (!snap) return [];
  const notes = [];
  if (snap.branch !== g.branch) notes.push(`La rama cambió desde la última sesión: ${snap.branch} → ${g.branch}`);
  if (snap.head !== g.head) {
    const commits = git("log", "--oneline", `${snap.head}..HEAD`).split("\n").filter(Boolean);
    notes.push(`Commits nuevos desde la última sesión (${snap.agent}, ${snap.time.slice(0, 16)}): ${commits.length || "historial reescrito o rama distinta"}`);
    for (const c of commits.slice(0, 5)) notes.push(`  ${c}`);
  }
  const before = new Set(snap.changed);
  const nowSet = g.project.map((c) => `${c.code} ${c.file}`);
  const appeared = nowSet.filter((x) => !before.has(x));
  if (appeared.length) {
    notes.push(`Cambios sin confirmar que no estaban al cerrar la última sesión (¿otro agente o el usuario?): ${appeared.length}`);
    for (const a of appeared.slice(0, 8)) notes.push(`  ${a}`);
  }
  return notes;
}

function gitBlock(g) {
  const list = g.project.slice(0, 12).map((c) => `\`${c.file}\``).join(", ");
  return [
    "<!-- ctx:git:start -->",
    "_Bloque automático (`ctx.mjs handoff` / `ctx.mjs status --write`). No editar a mano._",
    `- Rama: \`${g.branch}\` · HEAD \`${g.head}\` (${g.subject.slice(0, 70)}) · actualizado ${stamp()}`,
    `- Sin confirmar: ${changeSummary(g.project)}${g.project.length ? ` — ${list}${g.project.length > 12 ? " …" : ""}` : ""}`,
    g.user.length ? `- Archivos locales del usuario (no versionar): ${g.user.length} en \`VocesMDTQwen/\`` : "",
    "<!-- ctx:git:end -->",
  ]
    .filter(Boolean)
    .join("\n");
}

function writeStatusBlock(g) {
  const p = path.join(ROOT, "CURRENT_STATUS.md");
  const s = rd(p);
  if (!s) return;
  const re = /<!-- ctx:git:start -->[\s\S]*?<!-- ctx:git:end -->/;
  wr(p, re.test(s) ? s.replace(re, gitBlock(g)) : `${s.trimEnd()}\n\n${gitBlock(g)}\n`);
}

function cmdStatus(opt) {
  const g = gitState();
  const brief = Boolean(opt.brief);
  const out = [];
  out.push("== MDT-HUD · contexto (ctx.mjs status) ==");
  out.push(`Rama ${g.branch} · HEAD ${g.head} ${g.date} «${g.subject}»`);
  if (g.upstream) out.push(`Respecto a ${g.upstream}: ${g.ahead} por delante, ${g.behind} por detrás`);
  out.push(`Sin confirmar (proyecto): ${changeSummary(g.project)}`);
  if (!brief) for (const c of g.project.slice(0, 25)) out.push(`  ${c.code} ${c.file}`);
  if (g.user.length) out.push(`Archivos locales del usuario en VocesMDTQwen/: ${g.user.length} (no tocar ni versionar)`);
  for (const n of sinceSnapshot(g)) out.push(n);
  const tasks = taskFiles().map(parseTask).filter((t) => OPEN.has(t.f.Estado));
  out.push(`Tareas abiertas: ${tasks.length}`);
  for (const t of tasks.filter((x) => !brief || ACTIVE.has(x.f.Estado) || x.f.Prioridad === "P1")) {
    out.push(`  ${t.id} ${t.f.Estado} ${t.f.Prioridad} ${t.f.Agente !== "-" ? `[${t.f.Agente}] ` : ""}${t.title}`);
  }
  const h = handoffHeader();
  if (h) out.push(`Último handoff: ${h.from} → ${h.to} (${h.when}, HEAD ${h.head})${h.head !== g.head ? " · el repo ha cambiado desde entonces" : ""}`);
  const issues = findIssues(g);
  for (const [lvl, text] of issues) out.push(`${lvl}: ${text}`);
  out.push(brief ? "Siguiente: lee CURRENT_STATUS.md (y HANDOFF.md si vienes de otro agente). Reglas: AGENTS.md." : "");
  console.log(out.filter(Boolean).join("\n"));
  if (opt.write) {
    writeStatusBlock(g);
    console.log("CURRENT_STATUS.md: bloque de git actualizado.");
  }
}

function cmdCheck() {
  const issues = findIssues();
  if (!issues.length) {
    console.log("Memoria coherente: sin avisos.");
    return;
  }
  for (const [lvl, text] of issues) console.log(`${lvl}: ${text}`);
  if (issues.some(([l]) => l === "ERROR" || l === "CONFLICTO")) process.exitCode = 1;
}

// ------------------------------------------------------------------ handoff

function cmdHandoff(opt) {
  const from = agentName(opt.from || opt.agent);
  const to = String(opt.to || (from === "claude" ? "gemini" : "claude")).toLowerCase();
  const note = opt.note ? String(opt.note) : "";
  if (!note) throw new Error('Uso: handoff --from claude --to gemini --note "qué hiciste, qué queda y qué verificar"');
  const g = gitState();
  const tasks = taskFiles().map(parseTask).filter((t) => OPEN.has(t.f.Estado));
  const issues = findIssues(g);
  const md = [
    "# HANDOFF — transferencia entre agentes",
    "",
    "Generado por `ctx.mjs handoff`. El agente que llega: ejecuta `ctx.mjs status`, lee esto y",
    "**verifica en el código** antes de continuar (AGENTS.md §3). No edites a mano el bloque de estado.",
    "",
    "## Estado al entregar",
    `- De: ${from} → A: ${to} · ${stamp()} · HEAD \`${g.head}\` · rama \`${g.branch}\``,
    `- Último commit: ${g.date} «${g.subject}»`,
    `- Sin confirmar: ${changeSummary(g.project)}`,
    ...g.project.slice(0, 30).map((c) => `  - \`${c.code.trim() || "M"}\` ${c.file}`),
    g.project.length > 30 ? `  - … y ${g.project.length - 30} más (\`git status\`)` : "",
    g.user.length ? `- Archivos locales del usuario en \`VocesMDTQwen/\`: ${g.user.length} (no tocar)` : "",
    "",
    "## Tareas abiertas",
    ...(tasks.length ? tasks.map((t) => `- ${t.id} · ${t.f.Estado} · ${t.f.Prioridad} · ${t.title} — próximo: ${(bullets(t.sec["Próximo paso"])[0] || "-").replace(/^[-*] /, "")}`) : ["- (ninguna)"]),
    "",
    "## Nota del agente saliente",
    note,
    "",
    "## Avisos de coherencia al entregar",
    ...(issues.length ? issues.map(([l, t]) => `- ${l}: ${t}`) : ["- (ninguno)"]),
    "",
  ]
    .filter((l) => l !== "")
    .join("\n")
    .replace(/\n## /g, "\n\n## ");
  wr(path.join(ROOT, "HANDOFF.md"), `${md}\n`);
  writeStatusBlock(g);
  appendLog(from, "-", `handoff a ${to}: ${note.slice(0, 160)}`);
  cmdSnapshot({ quiet: true, agent: from });
  console.log(`HANDOFF.md listo para ${to} (HEAD ${g.head}, ${g.project.length} cambios sin confirmar, ${tasks.length} tareas abiertas).`);
}

// ------------------------------------------------------------------ compaction

function cmdCompact(opt) {
  const apply = Boolean(opt.apply);
  const days = Number(opt.days || 14);
  const cutoff = Date.now() - days * 86400e3;
  const actions = [];
  const month = day().slice(0, 7);
  const archiveFile = path.join(ARCHIVE, `${month}.md`);
  for (const t of taskFiles().map(parseTask)) {
    const upd = Date.parse(t.f.Actualizada);
    if (["VERIFIED", "CANCELLED"].includes(t.f.Estado) && Number.isFinite(upd) && upd < cutoff) {
      actions.push(`archivar ${t.id} (${t.f.Estado}, ${t.f.Actualizada})`);
      if (apply) {
        const prev = rd(archiveFile) || `# Tareas archivadas ${month}\n`;
        wr(archiveFile, `${prev.trimEnd()}\n\n---\n\n${t.text.trim()}\n`);
        const idx = path.join(ARCHIVE, "INDEX.md");
        const prevIdx = rd(idx) || "# Índice de tareas archivadas\n\n";
        wr(idx, `${prevIdx.trimEnd()}\n- ${t.id} · ${t.f.Estado} · ${t.title} · ${t.f.Actualizada} → ${month}.md\n`);
        fs.unlinkSync(t.file);
      }
    }
  }
  const logPath = path.join(ROOT, "TASK_LOG.md");
  const log = rd(logPath);
  const [head, body = ""] = log.split("<!-- ctx:log -->");
  const entries = body.split("\n").filter(Boolean);
  if (entries.length > LOG_MAX) {
    const old = entries.slice(0, entries.length - LOG_KEEP);
    actions.push(`mover ${old.length} líneas antiguas de TASK_LOG.md a tasks/archive/task-log.md`);
    if (apply) {
      const ap = path.join(ARCHIVE, "task-log.md");
      wr(ap, `${(rd(ap) || "# TASK_LOG archivado\n").trimEnd()}\n${old.join("\n")}\n`);
      wr(logPath, `${head.trimEnd()}\n\n<!-- ctx:log -->\n${entries.slice(-LOG_KEEP).join("\n")}\n`);
    }
  }
  if (apply) writeIndex();
  if (!actions.length) return console.log("Nada que compactar.");
  console.log(`${apply ? "Hecho" : "Simulación (añade --apply para hacerlo)"}:\n${actions.map((a) => `- ${a}`).join("\n")}`);
  if (apply) appendLog(agentName(opt.agent), "-", `compactación: ${actions.length} acciones`);
}

// ------------------------------------------------------------------ verify

/** Tests that fail on this machine for reasons unrelated to changes (see AGENTS.md §7). */
const KNOWN_TEST_FAILURES = [/chart imports survive WebKitGTK/];
/** svelte-check errors that predate the memory system (same reason; AGENTS.md §7). */
const KNOWN_CHECK_ERRORS = [
  /Property 'testEvent' does not exist on type 'SpotterEngine'/,
  /Conversion of type 'HudAnimationsConfig'/,
  /Property 'engineState' does not exist/,
  /encouragement.{0,4}' is not assignable/,
  /Cannot find name 'mergeWithDefaults'/,
  /Cannot find name 'applyThemeToDom'/,
  /brainMode: .*is not assignable to parameter of type '\{\}'/,
];

function run(cmd, args, cwd = ROOT) {
  try {
    const opts = { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 };
    // npx/cargo are .cmd/.exe wrappers on Windows: run them through the shell as one fixed string.
    const viaShell = process.platform === "win32" && cmd !== "node" && cmd !== "git";
    const out = viaShell ? execSync([cmd, ...args].join(" "), opts) : execFileSync(cmd, args, opts);
    return { ok: true, out };
  } catch (e) {
    return { ok: false, out: `${e.stdout || ""}${e.stderr || ""}` };
  }
}

function cmdVerify(opt) {
  const results = [];
  const tests = fs.existsSync(path.join(ROOT, "tests")) ? fs.readdirSync(path.join(ROOT, "tests")).filter((f) => f.endsWith(".test.mjs")).map((f) => `tests/${f}`) : [];
  if (tests.length) {
    const r = run("node", ["--test", ...tests]);
    const failing = [...r.out.matchAll(/^✖ (.+?) \(\d/gm)].map((m) => m[1]).filter((n) => n !== "failing tests:");
    const unknown = [...new Set(failing)].filter((n) => !KNOWN_TEST_FAILURES.some((re) => re.test(n)) && !/^tests?$/.test(n) && !/\.test\.mjs$/.test(n));
    const pass = (r.out.match(/^ℹ pass (\d+)/m) || [])[1];
    const fail = (r.out.match(/^ℹ fail (\d+)/m) || [])[1];
    results.push([unknown.length ? "FALLO" : "OK", `npm test: ${pass ?? "?"} pasan, ${fail ?? "?"} fallan${unknown.length ? ` — nuevos: ${unknown.join("; ")}` : " (solo fallos previos conocidos)"}`]);
  }
  const ws = run("git", ["diff", "--check"]);
  results.push([ws.ok ? "OK" : "AVISO", ws.ok ? "git diff --check: sin errores de espacios" : `git diff --check:\n${ws.out.split("\n").slice(0, 10).join("\n")}`]);
  if (opt.full) {
    const c = run("cargo", ["check", "--quiet"], path.join(ROOT, "src-tauri"));
    results.push([c.ok && !/^error/m.test(c.out) ? "OK" : "FALLO", `cargo check${c.ok ? "" : `:\n${c.out.split("\n").filter((l) => /^error/.test(l)).slice(0, 8).join("\n")}`}`]);
    const changed = gitState().project.map((x) => x.file).filter((f) => /\.(svelte|ts)$/.test(f));
    const sc = run("npx", ["svelte-check", "--threshold", "error", "--output", "machine"]);
    const errs = sc.out
      .split("\n")
      .filter((l) => / ERROR /.test(l) && changed.some((f) => l.includes(f.replace(/\//g, "\\\\")) || l.includes(f)))
      .filter((l) => !KNOWN_CHECK_ERRORS.some((re) => re.test(l)));
    results.push([errs.length ? "AVISO" : "OK", `svelte-check en archivos cambiados: ${errs.length} errores${errs.length ? `\n${errs.slice(0, 8).join("\n")}` : ""} (errores en archivos no tocados son previos)`]);
  }
  for (const [lvl, text] of results) console.log(`${lvl}: ${text}`);
  if (results.some(([l]) => l === "FALLO")) process.exitCode = 1;
}

// ------------------------------------------------------------------ main

const HELP = `ctx.mjs — memoria compartida entre agentes (AGENTS.md)

  status [--brief] [--write]     Estado: git, cambios desde la última sesión, tareas, handoff, avisos.
                                 --write actualiza el bloque de git de CURRENT_STATUS.md.
  check                          Coherencia memoria ↔ git ↔ tareas (sale con 1 si hay errores).
  task new "<título>" [--priority P1|P2|P3] [--objective "..."]
  task list [--all] · task show <id>
  task claim <id> --agent claude|gemini [--force]
  task set <id> <ESTADO> [--note "..."] [--validation "comando → resultado"] [--agent x]
  task note <id> --section "<sección>" --text "..." [--files "a, b"]
  handoff --from claude --to gemini --note "..."
  snapshot [--quiet]             Guarda el estado de git en .agents/state/ (lo usa el hook Stop).
  compact [--days 14] [--apply]  Archiva tareas VERIFIED/CANCELLED antiguas y recorta TASK_LOG.md.
  verify [--full]                npm test + git diff --check (+ cargo check y svelte-check con --full).

Estados: ${STATES.join(", ")}. El agente por defecto sale de CTX_AGENT (o "claude").`;

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, opt } = parseArgs(rest);
  try {
    switch (cmd) {
      case "status":
        return cmdStatus(opt);
      case "check":
        return cmdCheck();
      case "task":
        return cmdTask(pos, opt);
      case "handoff":
        return cmdHandoff(opt);
      case "snapshot":
        return cmdSnapshot(opt);
      case "compact":
        return cmdCompact(opt);
      case "verify":
        return cmdVerify(opt);
      default:
        return console.log(HELP);
    }
  } catch (e) {
    // Hooks must never block work: quiet commands log and exit 0.
    if (opt.quiet || opt.brief) {
      logError(cmd, e);
      return;
    }
    console.error(`Error: ${e.message}`);
    process.exitCode = 1;
  }
}

main();
