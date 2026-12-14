/*
 * Roll for Initiative (plugin id: roll-initiative)
 * Copyright (c) 2026 Majsnic - MIT License, see LICENSE.
 *
 * Built on the ideas and plain-text block format of Quick Initiative by
 * walkertbrown (Bananafest Destiny), MIT License:
 *   https://github.com/walkertbrown/quick-initiative
 * Encounter syntax and creature view follow Initiative Tracker by
 * Jeremy Valentine (javalent): https://github.com/valentine195/obsidian-initiative-tracker
 * Full credits: CREDITS.md
 *
 * An initiative tracker for Obsidian that talks to the
 * One DnD Character Sheet plugin.
 *
 * - The encounter lives as plain text in a ```roll-initiative``` code block
 *   (Quick Initiative style), so it is readable, syncs with the vault and
 *   works on mobile.
 * - The same encounter can be run from a sidebar view (Initiative Tracker
 *   style). Both views edit the same block.
 * - Monsters get AC / HP / initiative / CR / image from the ```statblock```
 *   block in their note (falls back to frontmatter, then to the Fantasy
 *   Statblocks bestiary).
 * - Player characters built with the character sheet are LIVE: HP, temp HP,
 *   AC, initiative modifier, conditions, exhaustion and death saves are
 *   read from the sheet's own files and every change made in the tracker is
 *   written straight back to the sheet (and vice versa).
 *
 * Plain JavaScript, no build step.
 */

"use strict";

const obsidian = require("obsidian");
const {
  Plugin,
  ItemView,
  MarkdownRenderChild,
  Modal,
  FuzzySuggestModal,
  SuggestModal,
  Notice,
  PluginSettingTab,
  Setting,
  TFile,
  Menu,
  setIcon,
  parseYaml,
  MarkdownRenderer,
} = obsidian;
const stringifyYaml = obsidian.stringifyYaml || ((o) => JSON.stringify(o, null, 2));

const BLOCK = "roll-initiative";
const VIEW_TYPE = "roll-initiative-view";
const SHEET_ID = "onednd-character-sheet";
const STATBLOCKS_ID = "obsidian-5e-statblocks";
const DEFAULT_DATA_FOLDER = "Kompendium/Character Sheet Data";

const DEFAULT_CONDITIONS = [
  "Blinded", "Charmed", "Concentrating", "Deafened", "Frightened", "Grappled",
  "Incapacitated", "Invisible", "Paralyzed", "Petrified", "Poisoned", "Prone",
  "Restrained", "Stunned", "Unconscious",
];
const QUICK_CONDITIONS = ["Prone", "Poisoned", "Frightened", "Restrained", "Concentrating"];

const DEFAULT_SETTINGS = {
  system: "dnd5e",
  playersFolder: "",
  npcFolder: "",
  monsterFolder: "",
  rollHp: false,
  skipDown: true,
  autoRollPlayers: false,
  askPlayerInitiative: false,
  groupInitiative: false,
  syncPlayers: true,
  showDifficulty: true,
  concentrationReminder: true,
  openSidebarOnStart: true,
  autoEnd: true,
  atlasSync: true,
  atlasStartsRoll: true,
  atlasGroups: {}, // map path -> [{ id, tokens: [tokenId…], pair }] marked on the map
  atlasFollowTurn: true, // center the open Atlas map on whose turn it is
  // …on whose turns: "heroes" (player characters only), "seen" (heroes and creatures the players can
  // see), "all". The player window mirrors the GM's map, so panning to a hidden monster would show
  // the players where it is.
  atlasFollowWho: "heroes",
  atlasKeepTokenHp: true, // a fight started from the map keeps HP the tokens lost before it
  atlasTracker: false, // also fill Atlas's own initiative tracker
  askFriendlyFire: true, // several fighters hit on the map at once, some on the caster's side: ask
  areaDamage: true, // a spell area appears on the map nobody rolls for (a hero's spell): ask who takes it
  rollNpcAttacks: true, // a monster's / NPC's attack from Combat+: roll it against each target's AC (players never roll in the app)
  atlasAutoGroup: true, // Roll initiative from map tokens: same creatures (not in a marked group) fight as one group
  atlasTurnRing: true, // ring around whose turn it is (all of a group's tokens) on the map
  atlasFactionGlow: false, // experimental, players' window only: soft glow around every fighter they can see (heroes blue, enemies red, allies green, NPCs yellow)
  atlasPlayerRing: false, // experimental: the turn ring on the players' window, on a hero's turn only
  atlasFolder: "atlas-vtt",
  combatNote: "Roll Initiative.md",
  openCombatNote: true,
  encounterFolder: "",
  defaultGroupSize: 0, // 0 = the whole count in one group
  autoGroupFrom: 0, // 0 = off; otherwise counts this big start as a group
  showCasualties: true,
  playerScreenBars: "all", // "all" | "players" | "none"
  askDamageTarget: true, // rolled damage / healing asks who takes it
  playerScreenMonsterConc: false, // players don't see that a monster is concentrating
  party: "",
  active: null, // { path, id }
};

// ---------------------------------------------------------------------------
// Pure helpers (no Obsidian API) - unit tested in test/run_tests.js
// ---------------------------------------------------------------------------

const toInt = (v) => {
  if (typeof v === "number" && Number.isFinite(v)) return Math.round(v);
  if (typeof v === "string") {
    const m = /-?\d+/.exec(v);
    return m ? parseInt(m[0], 10) : undefined;
  }
  return undefined;
};
const signed = (n) => (n >= 0 ? `+${n}` : String(n));
const isIntToken = (t) => t !== undefined && /^[+-]?\d+$/.test(t);
const abilityMod = (score) => Math.floor((score - 10) / 2);
const linkBasename = (link) => link.split("#")[0].split("^")[0].split("/").pop().replace(/\.md$/i, "");
const randomId = () => Math.random().toString(36).slice(2, 8);
/** Folder setting -> vault path: Windows backslashes become "/", no leading/trailing slash. */
const folderPath = (v) => String(v || "").trim().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, "");
const capitalize = (s) => s.replace(/\b\w/g, (ch) => ch.toUpperCase());

function parseCondition(raw) {
  const m = /^(.+?)\s*:\s*(\d+)$/.exec(raw.trim());
  if (m) return { name: normalizeCondition(m[1]), dur: parseInt(m[2], 10) };
  return { name: normalizeCondition(raw.trim()) };
}
function normalizeCondition(name) {
  const hit = [...DEFAULT_CONDITIONS, "Seriously Wounded", "Mortally Wounded", "On Fire", "Critical Injury", "Damaged Eye", "Damaged Ear", "Dead"].find((c) => c.toLowerCase() === name.toLowerCase());
  return hit || name;
}
const conditionText = (c) => (c.dur !== undefined ? `${c.name}:${c.dur}` : c.name);

/** Parse one combatant line. Returns an array (a "3x" line expands). */
function parseCombatantLine(line) {
  let text = line.trim().replace(/^[-*+]\s+/, "");
  let current = false;
  if (text.startsWith(">")) {
    current = true;
    text = text.slice(1).trim();
  }
  if (!text) return [];
  let link;
  let alias;
  text = text.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/, (_m, l, a) => {
    link = l.trim();
    alias = a ? a.trim() : undefined;
    return " ";
  });
  let conditions = [];
  text = text.replace(/\(([^)]*)\)/, (_m, inner) => {
    conditions = inner.split(",").map((s) => s.trim()).filter(Boolean).map(parseCondition);
    return " ";
  });
  const tokens = text.split(/\s+/).filter(Boolean);
  const nameParts = [];
  let count = 1;
  let groupFlag = false;
  let hpPool = false;
  const c = { name: "", player: false, hidden: false, off: false, conditions, current };
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const low = tok.toLowerCase();
    const next = tokens[i + 1];
    let m;
    if ((m = /^(?:(\d+)x|x(\d+))$/i.exec(tok))) count = parseInt(m[1] || m[2], 10);
    else if (i === 0 && /^\d+$/.test(tok) && (tokens.length > 1 || link)) count = parseInt(tok, 10);
    else if (low === "player" || low === "pc") c.player = true;
    else if (low === "ally" || low === "friendly") c.disp = "ally";
    else if (low === "neutral") c.disp = "neutral";
    else if (low === "enemy" || low === "hostile") c.disp = "enemy";
    else if (low === "hidden") c.hidden = true;
    else if (low === "off" || low === "disabled") c.off = true;
    else if (GROUP_WORDS.includes(low)) {
      groupFlag = true;
      if (next !== undefined && /^\d+$/.test(next)) { c.group = parseInt(next, 10); i++; }
    } else if (low === "each" && next !== undefined && /^\d+$/.test(next)) { c.each = parseInt(next, 10); i++; }
    else if (low === "init" && isIntToken(next)) {
      if (/^[+-]/.test(next)) c.mod = parseInt(next, 10);
      else c.init = parseInt(next, 10);
      i++;
    } else if (low === "mod" && isIntToken(next)) { c.mod = parseInt(next, 10); i++; }
    else if (low === "hp" && next !== undefined && (m = /^(\d+)(?:\/(\d+))?$/.exec(next))) {
      c.hp = parseInt(m[1], 10);
      c.maxHp = m[2] !== undefined ? parseInt(m[2], 10) : c.hp;
      hpPool = m[2] !== undefined;
      i++;
    } else if (low === "temp" && next !== undefined && /^\d+$/.test(next)) { c.temp = parseInt(next, 10); i++; }
    else if (low === "ac" && next !== undefined && /^\d+$/.test(next)) { c.ac = parseInt(next, 10); i++; }
    else if (low === "xp" && next !== undefined && /^\d+$/.test(next)) { c.xp = parseInt(next, 10); i++; }
    else if (low === "lvl" && next !== undefined && /^\d+$/.test(next)) { c.level = parseInt(next, 10); i++; }
    else if (low === "dex" && next !== undefined && /^\d+$/.test(next)) { c.dex = parseInt(next, 10); i++; }
    else if (low === "sp" && next !== undefined && (m = /^(\d+)(?:\/(\d+))?$/.exec(next))) {
      c.sp = { head: parseInt(m[1], 10), body: m[2] !== undefined ? parseInt(m[2], 10) : parseInt(m[1], 10) };
      i++;
    } else if (low === "body" && next !== undefined && /^\d+$/.test(next)) { c.body = parseInt(next, 10); i++; }
    else if (low === "dsp" && next !== undefined && /^\d+$/.test(next)) { c.dsp = parseInt(next, 10); i++; }
    else nameParts.push(tok);
  }
  c.name = nameParts.join(" ") || alias || (link ? linkBasename(link) : "");
  if (link) c.link = link;
  if (alias) c.alias = alias;
  if (!c.name) return [];
  if (groupFlag) {
    // one row for the whole group: `20x [[Goblin]] group` or `[[Goblin]] group 20`
    c.group = Math.max(1, Math.min(c.group || count, 999));
    if (c.each === undefined && c.hp !== undefined && hpPool) {
      // `hp 155/200` on a group is the pool: work out HP each
      c.each = Math.max(1, Math.round(c.maxHp / c.group));
    } else if (c.each === undefined && c.hp !== undefined) {
      // hand-typed `hp 7` on a group means each member's HP
      c.each = c.maxHp ?? c.hp;
      delete c.hp;
      delete c.maxHp;
    }
    return [c];
  }
  count = Math.max(1, Math.min(count, 50));
  if (count === 1) return [c];
  return Array.from({ length: count }, (_v, i) => ({
    ...c,
    name: `${c.name} ${i + 1}`,
    conditions: c.conditions.map((x) => ({ ...x })),
    current: false,
  }));
}

/** Parse a whole block body into an encounter. `party` lines are returned
 *  as markers so the plugin can expand them (needs vault access). */
function parseBlock(source) {
  const enc = { name: "", id: "", round: 0, ended: false, combatants: [], partyRequests: [] };
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("%%") || line.startsWith("//")) continue;
    let m;
    if ((m = /^round\s+(\d+)$/i.exec(line))) { enc.round = parseInt(m[1], 10); continue; }
    if (/^ended$/i.test(line)) { enc.ended = true; continue; }
    if ((m = /^id\s+([A-Za-z0-9_-]+)$/i.exec(line))) { enc.id = m[1]; continue; }
    if ((m = /^name\s+(.+)$/i.exec(line)) && !/\[\[/.test(line)) { enc.name = m[1].trim(); continue; }
    if ((m = /^party(?:\s+(.+))?$/i.exec(line))) {
      enc.partyRequests.push({ group: m[1] ? m[1].trim() : "", index: enc.combatants.length });
      continue;
    }
    enc.combatants.push(...parseCombatantLine(line));
  }
  let seen = false;
  for (const c of enc.combatants) {
    if (c.current && seen) c.current = false;
    if (c.current) seen = true;
  }
  return enc;
}

/** `live` = combatant whose HP/AC/conditions live on a character sheet. */
function serializeCombatant(c, live) {
  const out = [];
  if (c.current) out.push(">");
  const base = c.link ? (c.alias || linkBasename(c.link)) : "";
  if (!c.link || c.name !== base) out.push(c.name);
  if (c.link) out.push(c.alias ? `[[${c.link}|${c.alias}]]` : `[[${c.link}]]`);
  if (c.player) out.push("player");
  if (c.disp) out.push(c.disp);
  if (c.hidden) out.push("hidden");
  if (c.off) out.push("off");
  if (c.group) out.push(`group ${c.group}`);
  if (c.group && c.each !== undefined) out.push(`each ${c.each}`);
  if (c.init !== undefined) out.push(`init ${c.init}`);
  if (!live) {
    if (c.mod !== undefined) out.push(`mod ${signed(c.mod)}`);
    if (c.hp !== undefined) out.push(`hp ${c.hp}/${c.maxHp ?? c.hp}`);
    if (c.temp) out.push(`temp ${c.temp}`);
    if (c.ac !== undefined) out.push(`ac ${c.ac}`);
    if (c.sp) out.push(`sp ${c.sp.head}/${c.sp.body}`);
    if (c.body !== undefined) out.push(`body ${c.body}`);
    if (c.dsp) out.push(`dsp ${c.dsp}`);
    if (c.xp !== undefined) out.push(`xp ${c.xp}`);
    if (c.level !== undefined) out.push(`lvl ${c.level}`);
    if (c.conditions.length) out.push(`(${c.conditions.map(conditionText).join(", ")})`);
  }
  return out.join(" ");
}

function serializeBlock(enc, isLive = () => false) {
  const lines = [];
  if (enc.name) lines.push(`name ${enc.name}`);
  if (enc.id) lines.push(`id ${enc.id}`);
  if (enc.round > 0) lines.push(`round ${enc.round}`);
  if (enc.ended) lines.push("ended");
  for (const c of enc.combatants) lines.push(serializeCombatant(c, isLive(c)));
  return lines.join("\n");
}

/** Sort by initiative, then initiative modifier, then Dex score, then
 *  original order. `stat(c)` returns the effective {mod, dex}. */
function sortCombatants(enc, stat = (c) => c) {
  const order = new Map(enc.combatants.map((c, i) => [c, i]));
  enc.combatants.sort((a, b) => {
    const ia = a.init ?? -Infinity;
    const ib = b.init ?? -Infinity;
    if (ia !== ib) return ib - ia;
    const sa = stat(a);
    const sb = stat(b);
    const ma = sa.mod ?? 0;
    const mb = sb.mod ?? 0;
    if (ma !== mb) return mb - ma;
    const da = sa.dex ?? 10;
    const db = sb.dex ?? 10;
    if (da !== db) return db - da;
    return order.get(a) - order.get(b);
  });
}

function sortKeepCurrent(enc, stat) {
  const cur = enc.combatants.find((c) => c.current);
  sortCombatants(enc, stat);
  for (const c of enc.combatants) c.current = c === cur;
}

const currentIndex = (enc) => enc.combatants.findIndex((c) => c.current);

/** Advance (dir = 1) or rewind (dir = -1) the turn. `canAct(c)` decides who
 *  is skipped. Returns {from, to, newRound} for duration bookkeeping. */
function stepTurn(enc, dir, canAct = () => true) {
  const list = enc.combatants;
  if (!list.length || !list.some(canAct)) return null;
  let idx = currentIndex(enc);
  const from = idx >= 0 ? list[idx] : null;
  let newRound = false;
  if (idx < 0) {
    idx = dir === 1 ? list.findIndex(canAct) : list.length - 1 - [...list].reverse().findIndex(canAct);
    list[idx].current = true;
    enc.round = Math.max(1, enc.round);
    return { from: null, to: list[idx], newRound: false };
  }
  list[idx].current = false;
  do {
    idx += dir;
    if (idx >= list.length) { idx = 0; enc.round++; newRound = true; }
    else if (idx < 0) { idx = list.length - 1; enc.round = Math.max(1, enc.round - 1); }
  } while (!canAct(list[idx]));
  list[idx].current = true;
  return { from, to: list[idx], newRound };
}

/** Tick condition durations on the combatant whose turn just ended. */
function tickDurations(c) {
  const expired = [];
  c.conditions = c.conditions.filter((x) => {
    if (x.dur === undefined) return true;
    x.dur -= 1;
    if (x.dur <= 0) { expired.push(x.name); return false; }
    return true;
  });
  return expired;
}

function rollDice(expr, rng = Math.random) {
  const m = /^\s*(\d+)\s*d\s*(\d+)\s*(?:([+-])\s*(\d+))?\s*$/i.exec(String(expr || ""));
  if (!m) return undefined;
  const n = Math.min(parseInt(m[1], 10), 200);
  const sides = parseInt(m[2], 10);
  let total = 0;
  for (let i = 0; i < n; i++) total += Math.floor(rng() * sides) + 1;
  if (m[3]) total += (m[3] === "-" ? -1 : 1) * parseInt(m[4], 10);
  return Math.max(1, total);
}
const d20 = (rng = Math.random) => Math.floor(rng() * 20) + 1;

/** Find the ```statblock``` block in a note (also inside callouts) and
 *  return its YAML body with callout prefixes stripped. */
function extractStatblock(text) {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^((?:\s*>)*\s*)(`{3,}|~{3,})\s*statblock\b/.exec(lines[i]);
    if (!m) continue;
    const prefixRe = new RegExp("^" + m[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const fence = m[2];
    const body = [];
    for (let j = i + 1; j < lines.length; j++) {
      const stripped = lines[j].replace(prefixRe, "");
      if (stripped.trim().startsWith(fence)) return body.join("\n");
      body.push(stripped);
    }
    return body.join("\n");
  }
  return null;
}

/** Regex fallback for statblocks whose YAML doesn't parse. */
function looseYaml(body) {
  const out = {};
  for (const line of body.split("\n")) {
    const m = /^([A-Za-z_]+):\s*(.*)$/.exec(line);
    if (!m || out[m[1]] !== undefined) continue;
    let v = m[2].trim().replace(/^["']|["']$/g, "");
    if (m[1] === "stats") {
      const nums = (v.match(/-?\d+/g) || []).map(Number);
      out.stats = nums;
      continue;
    }
    out[m[1]] = v;
  }
  return out;
}

const CR_XP = {
  "0": 10, "1/8": 25, "1/4": 50, "1/2": 100, "1": 200, "2": 450, "3": 700, "4": 1100,
  "5": 1800, "6": 2300, "7": 2900, "8": 3900, "9": 5000, "10": 5900, "11": 7200,
  "12": 8400, "13": 10000, "14": 11500, "15": 13000, "16": 15000, "17": 18000,
  "18": 20000, "19": 22000, "20": 25000, "21": 33000, "22": 41000, "23": 50000,
  "24": 62000, "25": 75000, "26": 90000, "27": 105000, "28": 120000, "29": 135000, "30": 155000,
};
function normalizeCr(cr) {
  if (cr === undefined || cr === null || cr === "") return undefined;
  const s = String(cr).trim();
  if (CR_XP[s] !== undefined) return s;
  const n = Number(s);
  if (n === 0.125) return "1/8";
  if (n === 0.25) return "1/4";
  if (n === 0.5) return "1/2";
  if (Number.isFinite(n) && CR_XP[String(n)] !== undefined) return String(n);
  return undefined;
}
const xpForCr = (cr) => {
  const k = normalizeCr(cr);
  return k === undefined ? undefined : CR_XP[k];
};

/** Turn a parsed statblock / bestiary / frontmatter object into the stats
 *  the tracker needs. */
function statsFromCreature(obj) {
  if (!obj || typeof obj !== "object") return {};
  const out = {};
  out.hp = toInt(obj.hp);
  out.ac = toInt(obj.ac);
  if (obj.ac !== undefined && String(obj.ac).trim() !== String(out.ac)) out.acText = String(obj.ac);
  if (typeof obj.hit_dice === "string") out.hitDice = obj.hit_dice;
  else if (typeof obj.hp === "string") {
    const hd = /\(([^)]*d[^)]*)\)/.exec(obj.hp);
    if (hd) out.hitDice = hd[1];
  }
  let stats = obj.stats;
  if (typeof stats === "string") stats = (stats.match(/-?\d+/g) || []).map(Number);
  if (Array.isArray(stats) && stats.length > 1) out.dex = toInt(stats[1]);
  const explicit = toInt(obj.modifier) ?? toInt(obj.initiative);
  out.mod = explicit ?? (out.dex !== undefined ? abilityMod(out.dex) : undefined);
  out.cr = normalizeCr(obj.cr) ?? normalizeCr(obj.CR);
  out.xp = toInt(obj.xp) ?? xpForCr(out.cr);
  if (typeof obj.image === "string") out.image = obj.image;
  if (typeof obj.name === "string") out.name = obj.name;
  out.conSave = conSaveFrom(obj);
  out.saves = {};
  for (const ab of ABILITIES) { const v = saveFrom(obj, ab); if (v !== undefined) out.saves[ab] = v; }
  return out;
}

// 2024 DMG XP budget per character: [Low, Moderate, High]
const XP_BUDGET = [
  null, [50, 75, 100], [100, 150, 200], [150, 225, 400], [250, 375, 500], [500, 750, 1100],
  [600, 1000, 1400], [750, 1300, 1700], [1000, 1700, 2100], [1300, 2000, 2600], [1600, 2300, 3100],
  [1900, 2900, 4100], [2200, 3700, 4700], [2600, 4200, 5400], [2900, 4900, 6200], [3300, 5400, 7800],
  [3800, 6100, 9800], [4500, 7200, 11700], [5000, 8700, 14200], [5500, 10700, 17200], [6400, 13200, 22000],
];
function difficulty(partyLevels, monsterXp) {
  const levels = partyLevels.filter((l) => l >= 1).map((l) => Math.min(20, l));
  const total = monsterXp.reduce((a, b) => a + (b || 0), 0);
  if (!levels.length) return { xp: total, label: null };
  const budget = [0, 0, 0];
  for (const l of levels) for (let i = 0; i < 3; i++) budget[i] += XP_BUDGET[l][i];
  let label = "Trivial";
  if (total >= budget[0]) label = "Low";
  if (total >= budget[1]) label = "Moderate";
  if (total >= budget[2]) label = "High";
  if (total > budget[2] * 1.5) label = "Beyond High";
  return { xp: total, label, budget };
}

// ---- Character-sheet rules (mirrors the One DnD Character Sheet's own
// HpTracker so a hit from the tracker behaves exactly like one from the
// sheet). They mutate a frontmatter object and report what changed. ----

function sheetApplyDamage(fm, amount) {
  const amt = Math.abs(Number(amount) || 0);
  const tempHp = Number(fm.temp_hp || 0);
  const overflow = Math.max(0, amt - tempHp);
  const before = Number(fm.hp_current || 0);
  fm.hp_current = Math.max(0, before - overflow);
  fm.temp_hp = Math.max(0, tempHp - amt);
  const classes = new Set(fm.cssclasses || ["dnd-sheet"]);
  let becameDying = false;
  if (fm.hp_current <= 0) {
    classes.add("dying");
    becameDying = true;
  }
  fm.cssclasses = Array.from(classes);
  // Damage while already at 0 HP = a failed death save (two on a crit -
  // the GM can tick the second one by hand).
  let deathFail = false;
  if (before <= 0 && amt > 0 && !classes.has("dead")) {
    for (let i = 1; i <= 3; i++) {
      if (!fm[`death_save_fail_${i}`]) { fm[`death_save_fail_${i}`] = true; deathFail = true; break; }
    }
    if ([1, 2, 3].every((i) => fm[`death_save_fail_${i}`])) {
      classes.add("dead");
      classes.delete("dying");
      fm.cssclasses = Array.from(classes);
    }
  }
  return { becameDying, deathFail, hpLost: before - fm.hp_current };
}

function sheetApplyHeal(fm, amount) {
  const amt = Math.abs(Number(amount) || 0);
  fm.hp_current = Math.min(Number(fm.hp_max || 0), Number(fm.hp_current || 0) + amt);
  let recovered = false;
  if (fm.hp_current > 0) {
    recovered = true;
    const classes = new Set(fm.cssclasses || ["dnd-sheet"]);
    classes.delete("dying");
    classes.delete("dead");
    fm.cssclasses = Array.from(classes);
    for (let i = 1; i <= 3; i++) {
      fm[`death_save_success_${i}`] = false;
      fm[`death_save_fail_${i}`] = false;
    }
  }
  return { recovered };
}

/** kind = "success" | "fail", i = 1..3 */
function sheetDeathSave(fm, kind, i, checked, exhausted = false) {
  fm[`death_save_${kind}_${i}`] = checked;
  let stabilized = false;
  const classes = new Set(fm.cssclasses || ["dnd-sheet"]);
  if (kind === "fail") {
    const fails = [1, 2, 3].filter((n) => fm[`death_save_fail_${n}`]).length;
    if ((fails >= 3 || exhausted) && !classes.has("dead")) {
      classes.add("dead");
      classes.delete("dying");
      fm.cssclasses = Array.from(classes);
    }
  } else {
    const succ = [1, 2, 3].filter((n) => fm[`death_save_success_${n}`]).length;
    if (succ >= 3) {
      stabilized = true;
      fm.hp_current = 1;
      classes.delete("dying");
      classes.delete("dead");
      fm.cssclasses = Array.from(classes);
      for (let n = 1; n <= 3; n++) {
        fm[`death_save_success_${n}`] = false;
        fm[`death_save_fail_${n}`] = false;
      }
    }
  }
  return { stabilized };
}

function swapCondition(fm, from, to) {
  fm.conditions_active = fm.conditions_active || [];
  const idx = fm.conditions_active.indexOf(from);
  if (idx === -1) return;
  if (fm.conditions_active.includes(to)) fm.conditions_active.splice(idx, 1);
  else fm.conditions_active[idx] = to;
}
function addConditionIfMissing(fm, name) {
  fm.conditions_active = fm.conditions_active || [];
  if (!fm.conditions_active.includes(name)) fm.conditions_active.push(name);
}

function damageMonster(c, amount) {
  if (c.hp === undefined) return 0;
  const amt = Math.abs(amount);
  const temp = c.temp || 0;
  const overflow = Math.max(0, amt - temp);
  c.temp = Math.max(0, temp - amt);
  const before = c.hp;
  c.hp = Math.max(0, c.hp - overflow);
  return before - c.hp;
}
// ---- groups (minions / mobs): N identical creatures in one row, one HP pool ----
const GROUP_WORDS = ["group", "mob", "minions", "horde"];
const GROUP_FLAG = /^(group|mob|minions|horde)(?:\s+(?:of\s+)?(\d+))?$/;
const SINGLE_WORDS = ["single", "individual", "individuals", "one by one"];

/** Add one typed add-box line ("3x [[Goblin]]", "[[Dexar]] player",
 *  "20 [[Orc]] group") to a roll-encounter spec. Returns "player",
 *  "creature" or null. */
function specAddText(spec, text) {
  const parsed = parseCombatantLine(text);
  if (!parsed.length) return null;
  const first = parsed[0];
  if (first.player) {
    spec.playersMode = "list";
    const p = first.link ? { name: first.name, link: first.link, isLink: true } : { name: first.name, isLink: false };
    if (!spec.players.some((x) => (x.link || x.name) === (p.link || p.name))) spec.players.push(p);
    return "player";
  }
  const name = first.name.replace(/\s+\d+$/, "");
  const entry = first.link ? { name: linkBasename(first.link), link: first.link, isLink: true } : { name, isLink: false };
  entry.count = first.group || parsed.length;
  if (first.group) entry.group = true;
  for (const k of ["hp", "ac", "mod", "xp"]) if (first[k] !== undefined) entry[k] = first[k];
  if (first.group && first.each !== undefined && entry.hp === undefined) entry.hp = first.each;
  if (first.hidden) entry.hidden = true;
  if (first.disp) entry.disp = first.disp;
  const same = spec.creatures.find((x) => (x.link || x.name) === (entry.link || entry.name) && !x.hp && !entry.hp);
  if (same) {
    same.count = Math.min(999, (same.count || 1) + entry.count);
    if (entry.group && same.group === undefined) same.group = true;
  } else spec.creatures.push(entry);
  return "creature";
}

/** Split `n` creatures into groups of `size` (the last one takes the rest). */
function groupChunks(n, size) {
  if (!size || size >= n) return [n];
  const out = [];
  for (let left = n; left > 0; left -= size) out.push(Math.min(size, left));
  return out;
}

/** How many members are still standing: the pool divided by HP each, rounded up. */
function groupAlive(hp, each, size) {
  if (hp === undefined || !each) return size;
  if (hp <= 0) return 0;
  return Math.min(size, Math.ceil(hp / each));
}

/** Area damage: `amount` to each of `targets` standing members (all of them
 *  if targets is empty). One member can't lose more than its own HP. */
function groupAreaHp(hp, each, size, amount, targets) {
  const alive = groupAlive(hp, each, size);
  const n = Math.min(alive, targets === undefined || targets === null || !Number.isFinite(targets) ? alive : Math.max(0, targets));
  return Math.max(0, hp - n * Math.min(Math.max(0, amount), each));
}

function healMonster(c, amount) {
  if (c.hp === undefined) return;
  c.hp = Math.min(c.maxHp ?? Infinity, c.hp + Math.abs(amount));
}

/** Health bar colour: green at full HP, yellow once damaged, orange when
 *  bloodied (half HP or less), red at a quarter of max or less (critical). */
function hpBand(hp, max) {
  if (hp === undefined || hp === null || !max) return "ri-ok";
  if (hp >= max) return "ri-ok";
  if (hp <= max * 0.25) return "ri-bad";
  if (hp <= max * 0.5) return "ri-bloodied";
  return "ri-hurt";
}
const concentrationDc = (damage) => Math.min(30, Math.max(10, Math.floor(damage / 2)));
/** The "Concentrating" condition on a combatant (any spelling that starts with "concentrat"). */
const concentrationCond = (conditions) => (conditions || []).find((x) => String(x.name || "").toLowerCase().startsWith("concentrat")) || null;

const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"];
const ABILITY_NAMES = { str: "strength", dex: "dexterity", con: "constitution", int: "intelligence", wis: "wisdom", cha: "charisma" };
/** Saving throw bonus for one ability (str, dex, con, int, wis, cha) from a statblock /
 *  frontmatter object: its `saves` entry, else the ability's modifier. */
function saveFrom(obj, ab) {
  if (!obj || typeof obj !== "object") return undefined;
  const i = ABILITIES.indexOf(ab);
  if (i < 0) return undefined;
  const re = new RegExp(`^(${ab}|${ABILITY_NAMES[ab]})$`, "i");
  const sv = obj.saves ?? obj.saving_throws ?? obj.savingThrows;
  const scan = (x) => {
    if (x == null) return undefined;
    if (Array.isArray(x)) { for (const y of x) { const v = scan(y); if (v !== undefined) return v; } return undefined; }
    if (typeof x === "object") { for (const [k, v] of Object.entries(x)) if (re.test(String(k).trim())) return toInt(v); return undefined; }
    const m = new RegExp(`\\b(?:${ab}|${ABILITY_NAMES[ab]})\\b\\s*([+-−]\\s*\\d+)`, "i").exec(String(x));
    return m ? toInt(m[1].replace("−", "-").replace(/\s+/g, "")) : undefined;
  };
  const fromSaves = scan(sv);
  if (fromSaves !== undefined) return fromSaves;
  let stats = obj.stats;
  if (typeof stats === "string") stats = (stats.match(/-?\d+/g) || []).map(Number);
  if (Array.isArray(stats) && stats.length > i && toInt(stats[i]) !== undefined) return abilityMod(toInt(stats[i]));
  const score = toInt(obj[ab]) ?? toInt(obj[ABILITY_NAMES[ab]]) ?? toInt(obj[`${ab}_score`]);
  return score !== undefined ? abilityMod(score) : undefined;
}

/** CON saving throw bonus from a statblock / frontmatter object: `saves`
 *  (list of { constitution: 5 }, an object, or "Con +5, Wis +2"), else the CON score. */
function conSaveFrom(obj) {
  if (!obj || typeof obj !== "object") return undefined;
  const isCon = (k) => /^con(stitution)?$/i.test(String(k).trim());
  const sv = obj.saves ?? obj.saving_throws ?? obj.savingThrows;
  const scan = (x) => {
    if (x == null) return undefined;
    if (Array.isArray(x)) { for (const y of x) { const v = scan(y); if (v !== undefined) return v; } return undefined; }
    if (typeof x === "object") { for (const [k, v] of Object.entries(x)) if (isCon(k)) return toInt(v); return undefined; }
    const m = /\bcon(?:stitution)?\b\s*([+-−]\s*\d+)/i.exec(String(x));
    return m ? toInt(m[1].replace("−", "-").replace(/\s+/g, "")) : undefined;
  };
  const fromSaves = scan(sv);
  if (fromSaves !== undefined) return fromSaves;
  let stats = obj.stats;
  if (typeof stats === "string") stats = (stats.match(/-?\d+/g) || []).map(Number);
  if (Array.isArray(stats) && stats.length > 2 && toInt(stats[2]) !== undefined) return abilityMod(toInt(stats[2]));
  const con = toInt(obj.con) ?? toInt(obj.constitution) ?? toInt(obj.con_score);
  return con !== undefined ? abilityMod(con) : undefined;
}

// ---------------------------------------------------------------------------
// Vault access: finding / writing blocks, resolving creatures and sheets
// ---------------------------------------------------------------------------

/** Locate a roll-initiative block in the file's lines, by id or by line range. */
function findBlock(lines, locator) {
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const m = new RegExp("^((?:\\s*>)*\\s*)(`{3,}|~{3,})\\s*" + BLOCK + "\\b").exec(lines[i]);
    if (!m) continue;
    let end = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const stripped = lines[j].slice(m[1].length).trim();
      if (stripped.startsWith(m[2]) && stripped.replace(/[`~]/g, "") === "") { end = j; break; }
    }
    if (end < 0) continue;
    const body = lines.slice(i + 1, end).map((l) => l.slice(m[1].length));
    blocks.push({ start: i, end, prefix: m[1], body });
    i = end;
  }
  if (locator.id) {
    const hit = blocks.find((b) => b.body.some((l) => l.trim() === `id ${locator.id}`));
    if (hit) return hit;
  }
  if (locator.lineStart !== undefined) {
    const hit = blocks.find((b) => b.start === locator.lineStart);
    if (hit) return hit;
  }
  if (locator.first) return blocks[0] || null;
  return null;
}

/** Set CSS custom properties without inline style assignment. */
function setCssVars(el, vars) {
  if (!el) return;
  if (typeof el.setCssProps === "function") el.setCssProps(vars);
  else if (el.style && typeof el.style.setProperty === "function") for (const [k, v] of Object.entries(vars)) el.style.setProperty(k, v);
}

/** Encounter card lists: make each column (stepper, HP, AC, CR, class) as
 *  wide as its widest cell, so values line up row to row. */
function alignCardColumns(list) {
  if (!list || typeof list.querySelectorAll !== "function") return;
  const kinds = { stepper: ".ri-enc-stepper", hp: ".ri-enc-stat.is-hp", ac: ".ri-enc-stat.is-ac", cr: ".ri-enc-stat.is-cr", who: ".ri-enc-stat.is-who" };
  const measure = () => {
    const reset = {};
    for (const k of Object.keys(kinds)) reset[`--ri-w-${k}`] = "auto";
    setCssVars(list, reset);
    const out = {};
    for (const [k, sel] of Object.entries(kinds)) {
      let w = 0;
      for (const cell of Array.from(list.querySelectorAll(sel))) w = Math.max(w, Math.ceil(cell.getBoundingClientRect().width));
      if (w > 0) out[`--ri-w-${k}`] = `${w}px`;
    }
    setCssVars(list, out);
  };
  const win = list.win || (typeof window !== "undefined" ? window : null);
  if (win && typeof win.requestAnimationFrame === "function") win.requestAnimationFrame(measure);
  else measure();
}

// ---------------------------------------------------------------------------
// Game systems
// ---------------------------------------------------------------------------

const CPRED_CONDITIONS = [
  "Seriously Wounded", "Mortally Wounded", "Unconscious", "Prone", "Grappled",
  "On Fire", "Critical Injury", "Poisoned", "Drugged", "Obscured", "Dead",
];
const CPRED_CRIT_BONUS = 5;
const CPRED_STATS = ["int", "ref", "dex", "tech", "cool", "will", "luck", "move", "body", "emp"];

const SYSTEMS = {
  dnd5e: {
    id: "dnd5e",
    name: "D&D 5e (2024)",
    initDie: 20,
    conditions: DEFAULT_CONDITIONS,
    quick: QUICK_CONDITIONS,
    difficulty: true,
    concentration: true,
    rollHp: true,
    atlasPrefix: "dnd5e-",
  },
  cpred: {
    id: "cpred",
    name: "Cyberpunk RED",
    initDie: 10,
    conditions: CPRED_CONDITIONS,
    quick: ["Prone", "Grappled", "On Fire", "Unconscious", "Critical Injury"],
    difficulty: false,
    concentration: false,
    rollHp: false,
    atlasPrefix: "cyberpunkred-",
  },
};

// ---- Other game systems: one configurable "generic" system, with ready-made presets ----

/** Initiative modes: roll (each creature rolls the formula), fixed (the value is the creature's own
 *  stat, e.g. DEX in Call of Cthulhu), side (one roll per side, OSR), cards (a card each, Savage
 *  Worlds), spotlight (no order: the GM picks who acts, Daggerheart). */
const GENERIC_DEFAULT = {
  preset: "custom",
  label: "Other system",
  init: "roll",
  formula: "1d20+mod",
  initProp: "initiative",
  scoreToMod: "no", // no | yes | auto (a value over 5 is an ability score: (x − 10) / 2)
  everyRound: false,
  hpLabel: "HP",
  hpProp: "hp",
  hpCurrentProp: "hp_current",
  armorLabel: "AC",
  armorProp: "ac",
  soak: false,
  conditions: "Blinded, Charmed, Frightened, Grappled, Incapacitated, Invisible, Paralyzed, Poisoned, Prone, Restrained, Stunned, Unconscious",
  zero: "Down",
  // where player characters keep their numbers: note properties, or a YAML code block in the note
  sheetBlock: "",
  conditionsProp: "conditions",
};
/** Character sheet plugins that keep their numbers in a YAML code block in the note. */
const SHEET_SOURCES = {
  properties: { name: "Note properties", sheetBlock: "" },
  "ttrpg-sheet-kit": {
    name: "TTRPG Sheet Kit (ttrpgsk-counters block)", sheetBlock: "ttrpgsk-counters",
    hpProp: "hp.value", hpCurrentProp: "hp.value", armorProp: "ac", conditionsProp: "conditions.value",
  },
};
const GENERIC_PRESETS = {
  custom: { name: "Custom" },
  pf2e: {
    name: "Pathfinder 2e", label: "Pathfinder 2e", init: "roll", formula: "1d20+mod", initProp: "perception", scoreToMod: "no",
    hpLabel: "HP", armorLabel: "AC", armorProp: "ac", soak: false, zero: "Dying",
    conditions: "Blinded, Clumsy, Concealed, Confused, Controlled, Dazzled, Deafened, Doomed, Drained, Dying, Encumbered, Enfeebled, Fascinated, Fatigued, Fleeing, Frightened, Grabbed, Hidden, Immobilized, Invisible, Off-Guard, Paralyzed, Persistent Damage, Petrified, Prone, Quickened, Restrained, Sickened, Slowed, Stunned, Stupefied, Unconscious, Undetected, Wounded",
  },
  shadowdark: {
    name: "Shadowdark", label: "Shadowdark", init: "roll", formula: "1d20+mod", initProp: "dex", scoreToMod: "auto",
    hpLabel: "HP", armorLabel: "AC", armorProp: "ac", soak: false, zero: "Dying",
    conditions: "Blinded, Charmed, Dazed, Deafened, Dying, Frightened, Invisible, Paralyzed, Poisoned, Prone, Restrained, Stunned, Unconscious",
  },
  osr: {
    name: "OSR (side initiative)", label: "OSR", init: "side", formula: "1d6", initProp: "dex", scoreToMod: "auto", everyRound: true,
    hpLabel: "HP", armorLabel: "AC", armorProp: "ac", soak: false, zero: "Down",
    conditions: "Asleep, Blinded, Charmed, Held, Invisible, Paralyzed, Poisoned, Prone, Surprised, Unconscious",
  },
  coc: {
    name: "Call of Cthulhu", label: "Call of Cthulhu", init: "fixed", formula: "", initProp: "dex", scoreToMod: "no",
    hpLabel: "HP", armorLabel: "Armor", armorProp: "armor", soak: true, zero: "Dying",
    conditions: "Major Wound, Dying, Unconscious, Prone, Stunned, Bout of Madness, Temporary Insanity, Indefinite Insanity",
  },
  savage: {
    name: "Savage Worlds", label: "Savage Worlds", init: "cards", formula: "", initProp: "agility", scoreToMod: "no", everyRound: true,
    hpLabel: "Wounds", hpProp: "wounds", hpCurrentProp: "wounds_left", armorLabel: "Toughness", armorProp: "toughness", soak: false, zero: "Incapacitated",
    conditions: "Shaken, Stunned, Distracted, Vulnerable, Entangled, Bound, Prone, Fatigued, Exhausted, Incapacitated, Hold, On Fire",
  },
  daggerheart: {
    name: "Daggerheart", label: "Daggerheart", init: "spotlight", formula: "", initProp: "", scoreToMod: "no",
    hpLabel: "HP", armorLabel: "Evasion", armorProp: "evasion", soak: false, zero: "Defeated",
    conditions: "Hidden, Restrained, Vulnerable, Defeated",
  },
};
/** A preset's profile: the defaults with the preset's values on top. */
function genericPreset(id) {
  const p = GENERIC_PRESETS[id] || GENERIC_PRESETS.custom;
  const out = { ...GENERIC_DEFAULT, preset: id in GENERIC_PRESETS ? id : "custom" };
  for (const [k, v] of Object.entries(p)) if (k !== "name") out[k] = v;
  return out;
}
function genericProfile(saved) { return { ...GENERIC_DEFAULT, ...(saved && typeof saved === "object" ? saved : {}) }; }
/** obj["hp.value"] → obj.hp.value (dotted path into YAML). */
function getPath(obj, path) {
  if (!obj || !path) return undefined;
  let cur = obj;
  for (const k of String(path).split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = k in cur ? cur[k] : cur[k.toLowerCase()] ?? cur[k.toUpperCase()];
  }
  return cur;
}
function setPath(obj, path, value) {
  const keys = String(path).split(".");
  let cur = obj;
  for (const k of keys.slice(0, -1)) { if (!cur[k] || typeof cur[k] !== "object") cur[k] = {}; cur = cur[k]; }
  cur[keys[keys.length - 1]] = value;
}
/** "24/30" (current / max) or a plain number. */
function splitPair(v) {
  if (typeof v === "string") {
    const m = /^\s*(-?\d+)\s*\/\s*(\d+)\s*$/.exec(v);
    if (m) return { cur: Number(m[1]), max: Number(m[2]) };
  }
  if (v && typeof v === "object" && ("value" in v || "current" in v)) return splitPair(v.value ?? v.current);
  const n = toInt(v);
  return { cur: n, max: n };
}
/** The first ```name``` code block in a note's text, parsed (null: none). */
function yamlBlock(text, name) {
  if (!name) return null;
  const esc = String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp("^([ \\t]*)(`{3,}|~{3,})" + esc + "[^\\n]*\\n([\\s\\S]*?)\\n\\1\\2[ \\t]*$", "m").exec(text);
  if (!m) return null;
  try { const o = parseYaml(m[3]); return o && typeof o === "object" ? o : null; } catch (e) { return null; }
}
/** Replace the first ```name``` block's YAML in a note's text. */
function replaceYamlBlock(text, name, obj) {
  const esc = String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp("^([ \\t]*)(`{3,}|~{3,})(" + esc + "[^\\n]*)\\n([\\s\\S]*?)\\n\\1\\2[ \\t]*$", "m");
  return text.replace(re, (all, ind, fence, head) => `${ind}${fence}${head}\n${stringifyYaml(obj).replace(/\n$/, "")}\n${ind}${fence}`);
}
function splitList(text) { return String(text || "").split(/[,\n]/).map((x) => x.trim()).filter(Boolean); }
/** The system object for a generic profile (same shape as SYSTEMS entries). */
function genericSystem(profile) {
  const p = genericProfile(profile);
  const conditions = splitList(p.conditions);
  return {
    id: "generic",
    name: p.label || "Other system",
    initDie: 20,
    conditions,
    quick: conditions.slice(0, 5),
    difficulty: false,
    concentration: false,
    rollHp: false,
    atlasPrefix: "",
    profile: p,
  };
}
/** "1d20+mod" with the creature's modifier in it ("1d20+3", "1d20-1", "1d20"). */
function genericFormula(formula, mod) {
  const f = String(formula || "1d20+mod").replace(/\s+/g, "");
  const m = Math.round(Number(mod) || 0);
  if (!/mod/i.test(f)) return m ? `${f}${signed(m)}` : f;
  return f.replace(/([+-])?mod/i, (x, sign) => { const v = sign === "-" ? -m : m; return v ? signed(v) : ""; });
}
/** A stat read the profile's way: a plain modifier, or an ability score turned into one. */
function genericMod(v, scoreToMod) {
  const n = toInt(v);
  if (n === undefined) return undefined;
  if (scoreToMod === "yes" || (scoreToMod === "auto" && Math.abs(n) > 5)) return abilityMod(n);
  return n;
}
/** Stats from a creature's ```statblock``` YAML or note properties, the profile's way. */
function statsFromGeneric(obj, profile) {
  if (!obj || typeof obj !== "object") return {};
  const p = genericProfile(profile);
  const get = (key) => (key ? getPath(obj, key) : undefined);
  const out = {};
  out.hp = splitPair(get(p.hpProp)).max ?? toInt(obj.hp_max) ?? splitPair(obj.hp).max;
  out.ac = splitPair(get(p.armorProp)).cur ?? toInt(obj.ac);
  const iv = get(p.initProp) ?? obj.initiative ?? obj.init;
  out.mod = p.init === "fixed" ? toInt(iv) : genericMod(iv, p.scoreToMod);
  const dex = toInt(obj.dex ?? obj.DEX);
  if (dex !== undefined) out.dex = dex;
  if (typeof obj.image === "string" && obj.image) out.image = obj.image;
  else if (typeof obj.portrait === "string" && obj.portrait) out.image = obj.portrait;
  if (typeof obj.name === "string") out.name = obj.name;
  return out;
}
/** Keep the profile's "at 0" condition in step with HP on a list of condition names. */
function genericZeroConditions(hp, zero, names) {
  const z = String(zero || "").trim();
  const list = (names || []).slice();
  if (!z) return list;
  const has = list.some((n) => n.toLowerCase() === z.toLowerCase());
  if (hp !== undefined && hp <= 0 && !has) list.push(z);
  if (hp !== undefined && hp > 0 && has) return list.filter((n) => n.toLowerCase() !== z.toLowerCase());
  return list;
}

// Savage Worlds style action cards: a value that sorts high-first (A♠ highest, Jokers above all)
const CARD_SUITS = ["♣", "♦", "♥", "♠"];
const CARD_RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
function cardDeck() {
  const deck = [];
  for (let r = 0; r < 13; r++) for (let s = 0; s < 4; s++) deck.push((r + 2) * 4 + s + 1);
  deck.push(61, 62); // the two Jokers
  return deck;
}
function cardLabel(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "–";
  if (n >= 61) return "Joker";
  const r = Math.floor((n - 1) / 4) - 2;
  const s = (n - 1) % 4;
  if (r < 0 || r > 12) return String(v);
  return `${CARD_RANKS[r]}${CARD_SUITS[s]}`;
}
/** Shuffle and deal one card per entry (rand: () => [0, 1) for tests). */
function dealCards(count, rand = Math.random) {
  let deck = cardDeck();
  while (deck.length < count) deck = deck.concat(cardDeck()); // a huge fight: more decks
  for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  return deck.slice(0, count);
}

// ---- Cyberpunk RED rules (pure, unit tested) ----

/** One hit against armor. loc = "body" | "head" | "direct".
 *  Damage that beats SP goes through and ablates that SP by 1; head hits
 *  double what got through; direct damage ignores armor. */
function cpredHit({ hp, sp }, raw, loc) {
  const amount = Math.max(0, Math.round(Number(raw) || 0));
  const armor = { head: (sp && sp.head) || 0, body: (sp && sp.body) || 0 };
  let through = amount;
  let ablated = false;
  let spBefore = null;
  if (loc === "head" || loc === "body") {
    spBefore = armor[loc];
    if (amount > spBefore) {
      through = amount - spBefore;
      if (spBefore > 0) { armor[loc] = spBefore - 1; ablated = true; }
    } else through = 0;
    if (loc === "head") through *= 2;
  }
  return { hp: Math.max(0, (Number(hp) || 0) - through), sp: armor, through, ablated, spBefore };
}

/** Seriously Wounded below half HP, Mortally Wounded below 1 HP. */
function cpredWoundConditions(hp, maxHp, names) {
  const set = new Set((names || []).filter((n) => n !== "Seriously Wounded" && n !== "Mortally Wounded"));
  if (hp <= 0) set.add("Mortally Wounded");
  else if (maxHp && hp < Math.ceil(maxHp / 2)) set.add("Seriously Wounded");
  return [...set];
}

/** Death Save: 1d10 + penalty must come in under BODY; a natural 10 always
 *  fails. Each success makes the next one harder (+1 penalty). */
function cpredDeathSave(body, penalty, roll) {
  const total = roll + (penalty || 0);
  const success = roll !== 10 && total < (Number(body) || 0);
  return { success, total, roll, penalty: success ? (penalty || 0) + 1 : penalty || 0 };
}

/** Stats from a Cyberpunk note's properties or ```statblock``` YAML. */
function statsFromCyberpunk(obj) {
  if (!obj || typeof obj !== "object") return {};
  const out = {};
  const statOf = (k) => {
    const v = toInt(obj[k] ?? obj[k.toUpperCase()]);
    if (v !== undefined) return v;
    // statblock layout: stats: [INT, REF, DEX, TECH, COOL, WILL, LUCK, MOVE, BODY, EMP]
    if (Array.isArray(obj.stats) && obj.stats.length >= 9) return toInt(obj.stats[CPRED_STATS.indexOf(k)]);
    return undefined;
  };
  out.ref = statOf("ref");
  out.dex = statOf("dex");
  out.body = statOf("body");
  const will = statOf("will");
  out.hp = toInt(obj.hp_max ?? obj.hp ?? obj.HP);
  if (out.hp === undefined && out.body !== undefined && will !== undefined) out.hp = 10 + 5 * Math.ceil((out.body + will) / 2);
  const spAll = toInt(obj.sp ?? obj.SP);
  const head = toInt(obj.sp_head ?? obj.head_sp) ?? spAll;
  const body = toInt(obj.sp_body ?? obj.body_sp) ?? spAll;
  if (head !== undefined || body !== undefined) out.sp = { head: head ?? 0, body: body ?? 0 };
  out.mod = cpredInitMod(obj, out.ref);
  if (typeof obj.image === "string" && obj.image) out.image = obj.image;
  else if (typeof obj.portrait === "string" && obj.portrait) out.image = obj.portrait;
  if (obj.threat) out.threat = String(obj.threat);
  if (obj.role) out.role = String(obj.role);
  return out;
}

/** Initiative modifier: `initiative: "1d10 + 6"` (statblocks), a plain
 *  number, or REF + any bonus (`init_bonus`, or "+4 to every Initiative"
 *  in a role ability such as Combat Awareness). */
function cpredInitMod(obj, ref) {
  const ini = obj.initiative ?? obj.init;
  if (typeof ini === "number" && Number.isFinite(ini)) return Math.round(ini);
  if (typeof ini === "string" && ini.trim()) {
    const t = ini.replace(/\s+/g, "");
    const m = /^(?:\d*d\d+)?([+-]\d+)?$/i.exec(t);
    if (m && m[1]) return parseInt(m[1], 10);
  }
  if (ref === undefined) return undefined;
  return ref + cpredInitBonus(obj);
}
function cpredInitBonus(obj) {
  const b = toInt(obj.init_bonus ?? obj.initiative_bonus);
  if (b !== undefined) return b;
  let best = 0;
  for (const key of ["role_ability", "abilities"]) {
    const list = Array.isArray(obj[key]) ? obj[key] : obj[key] ? [obj[key]] : [];
    for (const a of list) {
      const text = typeof a === "string" ? a : a && typeof a === "object" ? `${a.name || ""} ${a.desc || ""}` : "";
      const m = /\+\s*(\d+)\s+(?:to\s+(?:every\s+|all\s+|your\s+)?)?initiative/i.exec(text);
      if (m) best = Math.max(best, parseInt(m[1], 10));
    }
  }
  return best;
}

/** Cyberpunk RED player notes: properties are the "sheet". */
class CyberBridge {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
  }
  get sheetPlugin() { return null; }
  get dataFolder() { return ""; }
  playersFolder() { return folderPath(this.plugin.settings.playersFolder); }
  isSheet(fm, file) {
    if (!fm) return false;
    const type = String(fm.type || "").toLowerCase();
    const folder = this.playersFolder();
    const inFolder = !!(file && folder && file.path.startsWith(folder + "/"));
    if (!(type === "player" || fm.player === true || inFolder)) return false;
    if (type && type !== "player" && fm.player !== true) return false; // a monster/npc note dropped in the folder
    return fm.hp !== undefined || fm.hp_max !== undefined || fm.body !== undefined || fm.ref !== undefined;
  }
  fm(file) {
    return ((this.app.metadataCache.getFileCache(file) || {}).frontmatter) || {};
  }
  read(file) {
    const fm = this.fm(file);
    const st = statsFromCyberpunk(fm);
    const maxHp = st.hp ?? 0;
    const hp = toInt(fm.hp_current) ?? maxHp;
    const conds = Array.isArray(fm.conditions) ? fm.conditions.map(String) : [];
    return {
      kind: "sheet",
      system: "cpred",
      file,
      path: file.path,
      watch: [file.path],
      name: fm.name || fm.handle || file.basename,
      hp, maxHp, temp: 0,
      sp: st.sp || { head: 0, body: 0 },
      mod: st.mod, dex: st.dex, body: st.body,
      level: toInt(fm.rank), cls: fm.role ? String(fm.role) : undefined,
      image: st.image,
      conditions: conds.map((n) => ({ name: n })),
      dead: conds.includes("Dead"),
      dying: hp <= 0,
      deathPenalty: toInt(fm.death_save_penalty) || 0,
      deathSaves: { success: [], fail: [] },
    };
  }
  maxOf(fm) { return statsFromCyberpunk(fm).hp ?? 0; }
  async write(file, mutate) {
    let snap = null;
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm.conditions = Array.isArray(fm.conditions) ? fm.conditions : [];
      mutate(fm);
      const max = this.maxOf(fm);
      fm.conditions = cpredWoundConditions(toInt(fm.hp_current) ?? max, max, fm.conditions);
      try { snap = JSON.parse(JSON.stringify(fm)); } catch (e) { snap = null; }
    });
    this.app.workspace.trigger("roll-initiative:sheet-written", file.path);
    // Cyberpunk RED Character Sheet redraws its blocks on this event
    if (snap) this.app.workspace.trigger("cpr-sheet:refresh", file.path, snap);
  }
  async applyHit(file, result, extraPenalty = 0) {
    await this.write(file, (fm) => {
      fm.hp_current = result.hp;
      fm.sp_head = result.sp.head;
      fm.sp_body = result.sp.body;
      if (extraPenalty) fm.death_save_penalty = (toInt(fm.death_save_penalty) || 0) + extraPenalty;
    });
  }
  /** A Critical Injury: add it, 5 bonus damage straight to HP, and raise the
   *  Death Save penalty to the injury's base penalty if it has one. */
  async criticalInjury(file, name, base) {
    await this.write(file, (fm) => {
      if (!fm.conditions.includes(name)) fm.conditions.push(name);
      const max = this.maxOf(fm);
      fm.hp_current = Math.max(0, (toInt(fm.hp_current) ?? max) - CPRED_CRIT_BONUS);
      if (base) fm.death_save_penalty = Math.max(toInt(fm.death_save_penalty) || 0, base);
    });
  }
  async damage(file, amount) {
    const r = this.read(file);
    await this.applyHit(file, cpredHit(r, amount, "direct"));
    return {};
  }
  async heal(file, amount) {
    await this.write(file, (fm) => {
      const max = this.maxOf(fm);
      const cur = toInt(fm.hp_current) ?? max;
      fm.hp_current = Math.min(max, cur + Math.abs(Number(amount) || 0));
      if (fm.hp_current > 0) fm.death_save_penalty = 0;
    });
    return {};
  }
  async setHp(file, value, max) {
    await this.write(file, (fm) => {
      if (max !== undefined && Number.isFinite(max)) { if (fm.hp_max !== undefined) fm.hp_max = max; else fm.hp = max; }
      fm.hp_current = Math.max(0, Math.round(value));
      if (fm.hp_current > 0) fm.death_save_penalty = 0;
    });
  }
  async setTemp() { /* no temp HP in RED */ }
  async deathSaveRoll(file, roll) {
    const r = this.read(file);
    const res = cpredDeathSave(r.body, r.deathPenalty, roll);
    await this.write(file, (fm) => {
      fm.death_save_penalty = res.penalty;
      if (!res.success && !fm.conditions.includes("Dead")) fm.conditions.push("Dead");
    });
    return res;
  }
  async deathSave() { /* D&D-style pips aren't used in RED */ }
  async addCondition(file, name) {
    await this.write(file, (fm) => { if (!fm.conditions.includes(name)) fm.conditions.push(name); });
  }
  async removeCondition(file, name) {
    await this.write(file, (fm) => { fm.conditions = fm.conditions.filter((n) => n !== name); });
  }
  /** The crew: every player note (players folder or type: player). */
  partyGroups() {
    const members = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (this.isSheet(this.fm(f), f)) members.push(f.basename);
    }
    return members.length ? [{ name: "Crew", members: members.sort() }] : [];
  }
  /** D&D sheets have companion "Atlas" notes; other systems don't. */
  sheetOfCompanion() { return null; }
  atlasNoteOf() { return null; }
  monsterFolder() { return this.plugin.settings.monsterFolder || ""; }
}

/** Player characters of any other system. Their numbers come from, in this order:
 *  1. a character sheet plugin that registered with api.registerSheetProvider(),
 *  2. a YAML code block in their note (Settings → Other system → Sheet source),
 *  3. their note's properties. */
class GenericBridge {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.blocks = new Map(); // path -> { mtime, obj, loading }
  }
  get profile() { return genericProfile(this.plugin.settings.generic); }
  get sheetPlugin() { return null; }
  get dataFolder() { return ""; }
  playersFolder() { return folderPath(this.plugin.settings.playersFolder); }
  fm(file) {
    return ((this.app.metadataCache.getFileCache(file) || {}).frontmatter) || {};
  }
  /** A registered sheet plugin that owns this note (null: none). */
  provider(file, fm) {
    for (const pr of this.plugin.sheetProviders || []) {
      try { if (pr.matches(file, fm || this.fm(file))) return pr; } catch (e) { /* their bug */ }
    }
    return null;
  }
  /** The note's sheet code block, parsed (cached; loads in the background and redraws when ready). */
  block(file) {
    const name = this.profile.sheetBlock;
    if (!name || !file) return null;
    const hit = this.blocks.get(file.path);
    const mtime = file.stat ? file.stat.mtime : 0;
    if (hit && hit.mtime === mtime) return hit.obj;
    if (!hit || !hit.loading) {
      const entry = { mtime: hit ? hit.mtime : -1, obj: hit ? hit.obj : null, loading: true };
      this.blocks.set(file.path, entry);
      Promise.resolve(this.app.vault.cachedRead(file)).then((text) => {
        const obj = yamlBlock(text, name);
        const changed = JSON.stringify(obj) !== JSON.stringify(entry.obj);
        this.blocks.set(file.path, { mtime, obj, loading: false });
        if (changed) this.app.workspace.trigger("roll-initiative:sheet-written", file.path);
      }).catch(() => this.blocks.set(file.path, { mtime, obj: null, loading: false }));
    }
    return hit ? hit.obj : null;
  }
  /** Load the note's code block now (before the first read of a fight). */
  async prime(file) {
    const name = this.profile.sheetBlock;
    if (!name || !file || this.provider(file)) return;
    const mtime = file.stat ? file.stat.mtime : 0;
    const hit = this.blocks.get(file.path);
    if (hit && hit.mtime === mtime && !hit.loading) return;
    try { this.blocks.set(file.path, { mtime, obj: yamlBlock(await this.app.vault.cachedRead(file), name), loading: false }); } catch (e) { /* properties then */ }
  }
  /** Where this note's numbers are read from: the code block if it has one, else its properties. */
  source(file, fm) {
    const b = this.block(file);
    return b ? { obj: b, block: true } : { obj: fm || this.fm(file), block: false };
  }
  isSheet(fm, file) {
    if (file && this.provider(file, fm || {})) return true;
    if (!fm) return false;
    const type = String(fm.type || "").toLowerCase();
    const folder = this.playersFolder();
    const inFolder = !!(file && folder && file.path.startsWith(folder + "/"));
    if (!(type === "player" || fm.player === true || inFolder)) return false;
    if (type && type !== "player" && fm.player !== true) return false;
    const p = this.profile;
    if (p.sheetBlock) return true; // its numbers are in the block (read once it's loaded)
    return getPath(fm, p.hpProp) !== undefined || getPath(fm, p.hpCurrentProp) !== undefined || fm.hp !== undefined;
  }
  maxOf(obj) { return statsFromGeneric(obj, this.profile).hp ?? 0; }
  curOf(obj) {
    const p = this.profile;
    return splitPair(getPath(obj, p.hpCurrentProp)).cur ?? this.maxOf(obj);
  }
  condsOf(obj) {
    const v = getPath(obj, this.profile.conditionsProp || "conditions");
    return Array.isArray(v) ? v.map(String) : typeof v === "string" && v.trim() ? splitList(v) : [];
  }
  read(file) {
    const fm = this.fm(file);
    const pr = this.provider(file, fm);
    if (pr) {
      let d = {};
      try { d = pr.read(file) || {}; } catch (e) { console.warn(`Roll for Initiative: ${pr.name || pr.id} couldn't read`, file.path, e); }
      const conds = (d.conditions || []).map((x) => (typeof x === "string" ? x : x && x.name)).filter(Boolean);
      return {
        kind: "sheet", system: "generic", provider: pr.id, file, path: file.path, watch: [file.path, ...(d.watch || [])],
        name: d.name || fm.name || file.basename,
        hp: toInt(d.hp) ?? 0, maxHp: toInt(d.maxHp) ?? toInt(d.hp) ?? 0, temp: toInt(d.temp) || 0,
        ac: toInt(d.ac), mod: toInt(d.mod ?? d.initiative), dex: toInt(d.dex),
        level: toInt(d.level), cls: d.cls ? String(d.cls) : undefined, image: d.image,
        conditions: conds.map((n) => ({ name: n })), dead: conds.includes("Dead"), dying: false,
        deathSaves: { success: [], fail: [] },
      };
    }
    const p = this.profile;
    const src = this.source(file, fm);
    const st = statsFromGeneric(src.obj, p);
    const maxHp = st.hp ?? 0;
    const hp = this.curOf(src.obj);
    const conds = this.condsOf(src.obj);
    if (st.image === undefined) { const fst = statsFromGeneric(fm, p); if (fst.image) st.image = fst.image; }
    return {
      kind: "sheet", system: "generic", file, path: file.path, watch: [file.path],
      name: fm.character_name || fm.name || file.basename,
      hp, maxHp, temp: 0, ac: st.ac, mod: st.mod, dex: st.dex,
      level: toInt(fm.level), cls: fm.class ? String(fm.class) : undefined, image: st.image,
      conditions: conds.map((n) => ({ name: n })), dead: conds.includes("Dead"), dying: false,
      deathSaves: { success: [], fail: [] },
    };
  }
  /** Change a note's numbers: in its code block, or its properties. */
  async write(file, mutate) {
    const p = this.profile;
    const pr = this.provider(file);
    if (pr) return; // a sheet plugin's notes are changed through the plugin (below)
    const apply = (obj) => {
      mutate(obj, p);
      const cur = this.curOf(obj);
      const ck = p.conditionsProp || "conditions";
      const list = genericZeroConditions(cur, p.zero, this.condsOf(obj));
      const old = getPath(obj, ck);
      if (list.length || old !== undefined) setPath(obj, ck, typeof old === "string" ? list.join(", ") : list);
    };
    if (p.sheetBlock && this.block(file)) {
      await this.app.vault.process(file, (text) => {
        const obj = yamlBlock(text, p.sheetBlock);
        if (!obj) return text;
        apply(obj);
        this.blocks.set(file.path, { mtime: -1, obj, loading: false });
        return replaceYamlBlock(text, p.sheetBlock, obj);
      });
    } else {
      await this.app.fileManager.processFrontMatter(file, (fm) => apply(fm));
    }
    this.app.workspace.trigger("roll-initiative:sheet-written", file.path);
  }
  /** Health "24/30" stays "24/30"; a plain number stays a number. */
  setCur(obj, value, max) {
    const p = this.profile;
    const old = getPath(obj, p.hpCurrentProp);
    const top = max ?? this.maxOf(obj);
    if (typeof old === "string" && /\//.test(old)) setPath(obj, p.hpCurrentProp, `${value}/${top}`);
    else {
      setPath(obj, p.hpCurrentProp, value);
      if (max !== undefined && p.hpProp !== p.hpCurrentProp) setPath(obj, p.hpProp, max);
    }
  }
  async viaProvider(file, what, ...args) {
    const pr = this.provider(file);
    if (!pr) return false;
    if (typeof pr[what] === "function") { await pr[what](file, ...args); this.app.workspace.trigger("roll-initiative:sheet-written", file.path); return true; }
    if ((what === "damage" || what === "heal") && typeof pr.setHp === "function") {
      const d = pr.read(file) || {};
      const cur = toInt(d.hp) ?? 0;
      const max = toInt(d.maxHp);
      const n = Math.abs(Number(args[0]) || 0);
      await pr.setHp(file, what === "damage" ? Math.max(0, cur - n) : Math.min(max ?? Infinity, cur + n));
      this.app.workspace.trigger("roll-initiative:sheet-written", file.path);
      return true;
    }
    new Notice(`${pr.name || pr.id} doesn't let other plugins change ${file.basename}'s sheet: change it on the sheet.`);
    return true;
  }
  async damage(file, amount) {
    if (await this.viaProvider(file, "damage", amount)) return {};
    let hp;
    await this.write(file, (obj) => { hp = Math.max(0, this.curOf(obj) - Math.abs(Number(amount) || 0)); this.setCur(obj, hp); });
    return { hp };
  }
  async heal(file, amount) {
    if (await this.viaProvider(file, "heal", amount)) return {};
    await this.write(file, (obj) => { const max = this.maxOf(obj); this.setCur(obj, Math.min(max || Infinity, this.curOf(obj) + Math.abs(Number(amount) || 0))); });
    return {};
  }
  async setHp(file, value, max) {
    if (await this.viaProvider(file, "setHp", Math.max(0, Math.round(value)), max)) return;
    await this.write(file, (obj) => this.setCur(obj, Math.max(0, Math.round(value)), max !== undefined && Number.isFinite(max) ? max : undefined));
  }
  async setTemp() { /* no temp HP here */ }
  async deathSave() { /* no D&D death save pips */ }
  async addCondition(file, name) {
    if (await this.viaProvider(file, "addCondition", name)) return;
    await this.write(file, (obj, p) => { const l = this.condsOf(obj); if (!l.includes(name)) l.push(name); setPath(obj, p.conditionsProp || "conditions", l); });
  }
  async removeCondition(file, name) {
    if (await this.viaProvider(file, "removeCondition", name)) return;
    await this.write(file, (obj, p) => setPath(obj, p.conditionsProp || "conditions", this.condsOf(obj).filter((n) => n !== name)));
  }
  partyGroups() {
    const members = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (this.isSheet(this.fm(f), f)) members.push(f.basename);
    }
    return members.length ? [{ name: "Party", members: members.sort() }] : [];
  }
  /** D&D sheets have companion "Atlas" notes; other systems don't. */
  sheetOfCompanion() { return null; }
  atlasNoteOf() { return null; }
  monsterFolder() { return this.plugin.settings.monsterFolder || ""; }
}

class SheetBridge {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
  }
  get sheetPlugin() {
    return (this.app.plugins && this.app.plugins.plugins && this.app.plugins.plugins[SHEET_ID]) || null;
  }
  get dataFolder() {
    const s = this.sheetPlugin && this.sheetPlugin.settings;
    return (s && s.dataFolder) || DEFAULT_DATA_FOLDER;
  }
  isSheet(fm) {
    if (!fm) return false;
    return !!(fm.data_id || (fm.hp_max !== undefined && fm.armor_class !== undefined && fm.character_name !== undefined));
  }

  /** A file inside a character's data folder (e.g. the Atlas.md statblock the
   *  sheet writes for Atlas VTT since sheet 1.8: `<data folder>/<data_id>/Atlas.md`)
   *  -> that character's main note, or null. */
  sheetOfCompanion(file) {
    if (!file || !file.path) return null;
    const base = folderPath(this.dataFolder);
    if (!base || !file.path.startsWith(base + "/")) return null;
    const id = file.path.slice(base.length + 1).split("/")[0];
    if (!id || id === file.path.slice(base.length + 1)) return null;
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = (this.app.metadataCache.getFileCache(f) || {}).frontmatter;
      if (fm && String(fm.data_id || "") === id && f.path !== file.path && !f.path.startsWith(base + "/")) return f;
    }
    return null;
  }
  /** The Atlas VTT statblock note the character sheet writes for a character
   *  (`<data folder>/<data_id>/<Name> (Atlas).md`, frontmatter `statblock: true`
   *  + `atlas-template`), or null. */
  atlasNoteOf(file) {
    if (!(file instanceof TFile)) return null;
    const fm = (this.app.metadataCache.getFileCache(file) || {}).frontmatter;
    if (!fm || !fm.data_id) return null;
    const dir = `${folderPath(this.dataFolder)}/${fm.data_id}/`;
    let best = null;
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (!f.path.startsWith(dir) || f.path.slice(dir.length).includes("/")) continue;
      const cfm = (this.app.metadataCache.getFileCache(f) || {}).frontmatter;
      if (!cfm || !cfm.statblock || !cfm["atlas-template"]) continue;
      if (!best || /\(Atlas\)$/.test(f.basename)) best = f;
    }
    return best;
  }
  companionPath(fm, file, kind) {
    const id = fm.data_id || file.basename;
    return `${this.dataFolder}/${id}/${kind}.md`;
  }
  companionFm(path) {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile)) return {};
    const cache = this.app.metadataCache.getFileCache(f);
    return (cache && cache.frontmatter) || {};
  }
  read(file) {
    const cache = this.app.metadataCache.getFileCache(file);
    const fm = (cache && cache.frontmatter) || {};
    const abPath = this.companionPath(fm, file, "Abilities");
    const condPath = this.companionPath(fm, file, "Conditions");
    const ab = this.companionFm(abPath);
    const cond = this.companionFm(condPath);
    const classes = fm.cssclasses || [];
    const initMod = toInt(ab.initiative);
    const dex = toInt(ab.dex_score);
    const conEntry = Array.isArray(ab.saves_list) ? ab.saves_list.find((x) => x && String(x.ability || "").toUpperCase() === "CON") : null;
    const conSave = toInt(conEntry && conEntry.mod) ?? toInt(ab.con_mod) ?? (toInt(ab.con_score) !== undefined ? abilityMod(toInt(ab.con_score)) : undefined);
    return {
      kind: "sheet",
      conSave,
      file,
      path: file.path,
      watch: [file.path, abPath, condPath],
      name: fm.character_name || file.basename,
      hp: Number(fm.hp_current ?? 0),
      maxHp: Number(fm.hp_max ?? 0),
      temp: Number(fm.temp_hp ?? 0),
      ac: toInt(fm.armor_class),
      mod: initMod ?? (dex !== undefined ? abilityMod(dex) : toInt(fm.modifier)),
      dex,
      level: toInt(fm.level),
      cls: typeof fm.class === "string" ? fm.class.trim() : undefined,
      image: typeof fm.cover === "string" ? fm.cover : undefined,
      conditions: (Array.isArray(cond.conditions_active) ? cond.conditions_active : []).map((n) => ({ name: String(n) })),
      exhaustion: Number(cond.exhaustion_level || 0),
      dying: classes.includes("dying"),
      dead: classes.includes("dead"),
      deathSaves: {
        success: [1, 2, 3].map((i) => !!fm[`death_save_success_${i}`]),
        fail: [1, 2, 3].map((i) => !!fm[`death_save_fail_${i}`]),
      },
    };
  }
  notifyMain(file, fm) {
    this.app.workspace.trigger("dnd-sheet:main-file-changed", file.path, fm);
  }
  notifyConditions(file, condFm) {
    this.app.workspace.trigger("dnd-sheet:conditions-changed", file.path, condFm);
  }
  async conditionsFile(file) {
    const cache = this.app.metadataCache.getFileCache(file);
    const fm = (cache && cache.frontmatter) || {};
    const path = this.companionPath(fm, file, "Conditions");
    let f = this.app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) return f;
    const folder = path.slice(0, path.lastIndexOf("/"));
    if (!this.app.vault.getAbstractFileByPath(folder)) {
      try { await this.app.vault.createFolder(folder); } catch (e) { /* exists */ }
    }
    try {
      f = await this.app.vault.create(path, "---\ncssclasses:\n  - dnd-sheet\nconditions_active: []\nexhaustion_level: 0\n---\n");
    } catch (e) {
      f = this.app.vault.getAbstractFileByPath(path);
    }
    return f instanceof TFile ? f : null;
  }
  async editConditions(file, mutate) {
    const cf = await this.conditionsFile(file);
    if (!cf) return;
    let out;
    await this.app.fileManager.processFrontMatter(cf, (fm) => {
      fm.conditions_active = fm.conditions_active || [];
      mutate(fm);
      out = fm;
    });
    this.notifyConditions(file, out);
  }
  async damage(file, amount) {
    let res;
    let out;
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      res = sheetApplyDamage(fm, amount);
      res.hp = Number(fm.hp_current || 0);
      fm.dmg_amount = 0;
      out = fm;
    });
    this.notifyMain(file, out);
    if (res.becameDying) {
      await this.editConditions(file, (fm) => {
        swapCondition(fm, "Prone", "Unconscious");
        addConditionIfMissing(fm, "Unconscious");
      });
    }
    return res;
  }
  async heal(file, amount) {
    let res;
    let out;
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      res = sheetApplyHeal(fm, amount);
      fm.dmg_amount = 0;
      out = fm;
    });
    this.notifyMain(file, out);
    if (res.recovered) await this.editConditions(file, (fm) => swapCondition(fm, "Unconscious", "Prone"));
    return res;
  }
  /** Set current HP to an exact value (from the Atlas map), applying the
   *  sheet's dying / recovery rules like Damage and Heal do. */
  async setHp(file, value, max) {
    let before = 0;
    let out;
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      before = Number(fm.hp_current || 0);
      if (max !== undefined && Number.isFinite(max)) fm.hp_max = max;
      const v = Math.max(0, Math.min(Number(fm.hp_max || value), Math.round(value)));
      fm.hp_current = v;
      const classes = new Set(fm.cssclasses || ["dnd-sheet"]);
      if (v <= 0) classes.add("dying");
      else {
        classes.delete("dying");
        classes.delete("dead");
        if (before <= 0) for (let i = 1; i <= 3; i++) { fm[`death_save_success_${i}`] = false; fm[`death_save_fail_${i}`] = false; }
      }
      fm.cssclasses = Array.from(classes);
      out = fm;
    });
    this.notifyMain(file, out);
    if (before > 0 && value <= 0) {
      await this.editConditions(file, (fm) => { swapCondition(fm, "Prone", "Unconscious"); addConditionIfMissing(fm, "Unconscious"); });
    } else if (before <= 0 && value > 0) {
      await this.editConditions(file, (fm) => swapCondition(fm, "Unconscious", "Prone"));
    }
  }

  async setTemp(file, value) {
    let out;
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm.temp_hp = Math.max(0, Math.abs(Number(value) || 0));
      fm.temp_hp_input = 0;
      out = fm;
    });
    this.notifyMain(file, out);
  }
  async deathSave(file, kind, i, checked) {
    const cache = this.app.metadataCache.getFileCache(file);
    const mfm = (cache && cache.frontmatter) || {};
    const exhausted = Number(this.companionFm(this.companionPath(mfm, file, "Conditions")).exhaustion_level || 0) >= 6;
    let res;
    let out;
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      res = sheetDeathSave(fm, kind, i, checked, exhausted);
      out = fm;
    });
    this.notifyMain(file, out);
    if (res.stabilized) await this.editConditions(file, (fm) => swapCondition(fm, "Unconscious", "Prone"));
  }
  async addCondition(file, name) {
    await this.editConditions(file, (fm) => addConditionIfMissing(fm, name));
  }
  async removeCondition(file, name) {
    await this.editConditions(file, (fm) => {
      fm.conditions_active = fm.conditions_active.filter((n) => n !== name);
    });
  }
  /** Party groups from the sheet's settings (members are [[links]]). */
  partyGroups() {
    const s = this.sheetPlugin && this.sheetPlugin.settings;
    const groups = (s && Array.isArray(s.partyGroups) && s.partyGroups) || [];
    return groups.map((g) => ({
      name: g.name || "Party",
      members: (g.members || []).map((m) => {
        const mm = /^\[\[(.+?)(?:\|.*)?\]\]$/.exec(String(m || "").trim());
        return mm ? mm[1] : String(m || "").trim();
      }).filter(Boolean),
    }));
  }
  monsterFolder() {
    const s = this.sheetPlugin && this.sheetPlugin.settings;
    return (s && s.monsterLibraryFolder) || "";
  }
}

class CreatureResolver {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.cache = new Map(); // path -> { mtime, stats }
  }
  bestiary(name) {
    try {
      const api = window.FantasyStatblocks;
      if (api && typeof api.getCreatureFromBestiary === "function") {
        const c = api.getCreatureFromBestiary(name);
        if (c) return c;
      }
      const p = this.app.plugins.plugins[STATBLOCKS_ID];
      if (p && p.api && typeof p.api.getCreatureFromBestiary === "function") return p.api.getCreatureFromBestiary(name) || null;
      if (p && p.bestiary && typeof p.bestiary.get === "function") return p.bestiary.get(name) || null;
    } catch (e) {
      /* plugin missing or API changed */
    }
    return null;
  }
  async fromFile(file) {
    const hit = this.cache.get(file.path);
    if (hit && hit.mtime === file.stat.mtime) return hit.stats;
    let stats = {};
    try {
      const text = await this.app.vault.cachedRead(file);
      const body = extractStatblock(text);
      const gp = this.plugin.gp;
      const statsOf = this.plugin.sys.id === "cpred" ? statsFromCyberpunk : gp ? (o) => statsFromGeneric(o, gp) : statsFromCreature;
      if (body !== null) {
        let obj;
        try { obj = parseYaml(body); } catch (e) { obj = null; }
        if (!obj || typeof obj !== "object") obj = looseYaml(body);
        stats = statsOf(obj);
        const ref = obj.monster || obj.creature;
        if (typeof ref === "string" && (stats.hp === undefined || stats.ac === undefined)) {
          const base = statsFromCreature(this.bestiary(ref));
          stats = { ...base, ...Object.fromEntries(Object.entries(stats).filter(([, v]) => v !== undefined)) };
        }
      }
      if ((stats.hp === undefined && stats.ac === undefined) || this.plugin.sys.id === "cpred" || gp) {
        // Cyberpunk statblocks often skip REF/BODY (they live in `stats` or the properties): fill the gaps
        const fm = (this.app.metadataCache.getFileCache(file) || {}).frontmatter;
        const fromFm = statsOf(fm);
        stats = { ...fromFm, ...Object.fromEntries(Object.entries(stats).filter(([, v]) => v !== undefined)) };
      }
    } catch (e) {
      console.error("Roll Initiative: couldn't read creature", file.path, e);
    }
    stats.kind = "creature";
    stats.file = file;
    stats.path = file.path;
    stats.watch = [file.path];
    this.cache.set(file.path, { mtime: file.stat.mtime, stats });
    return stats;
  }
  fromBestiary(name) {
    const c = this.bestiary(name) || this.bestiary(name.replace(/\s+\d+$/, ""));
    if (!c) return null;
    return { ...statsFromCreature(c), kind: "bestiary", watch: [] };
  }
}

/** NPC notes (type: npc or tagged NPC) start out neutral instead of hostile. */
function isNpcNote(app, file) {
  const cache = app.metadataCache.getFileCache(file) || {};
  const fm = cache.frontmatter || {};
  if (String(fm.type || "").toLowerCase() === "npc") return true;
  const tags = [].concat(fm.tags || [], fm.tag || []).map((t) => String(t).replace(/^#/, "").toLowerCase());
  if (tags.includes("npc")) return true;
  const inline = (cache.tags || []).map((t) => t.tag.replace(/^#/, "").toLowerCase());
  return inline.includes("npc");
}

// ---------------------------------------------------------------------------
// Session: one encounter (block) + its resolved creatures
// ---------------------------------------------------------------------------

class Session {
  constructor(plugin, sourcePath, locator) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.sourcePath = sourcePath;
    this.locator = locator; // { id?, getSection? }
    this.enc = { name: "", id: "", round: 0, combatants: [], partyRequests: [] };
    this.res = new Map(); // combatant -> resolved stats
    this.saved = true;
    this.listeners = new Set();
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit() {
    for (const fn of this.listeners) fn();
  }

  async loadSource(source) {
    this.enc = parseBlock(source);
    if (this.enc.id) this.locator.id = this.enc.id;
    this.expandParties();
    await this.resolveAll();
  }

  async loadFromFile() {
    const file = this.app.vault.getAbstractFileByPath(this.sourcePath);
    if (!(file instanceof TFile)) return false;
    const text = await this.app.vault.read(file);
    const block = findBlock(text.split("\n"), this.locator);
    if (!block) return false;
    await this.loadSource(block.body.join("\n"));
    return true;
  }

  expandParties() {
    const reqs = this.enc.partyRequests || [];
    if (!reqs.length) return;
    let offset = 0;
    for (const req of reqs) {
      const members = this.plugin.partyMembers(req.group, this.sourcePath);
      const have = new Set(this.enc.combatants.map((c) => c.link || c.name));
      const add = [];
      for (const m of members) {
        const key = m.link || m.name;
        if (have.has(key)) continue;
        have.add(key);
        add.push(m);
      }
      this.enc.combatants.splice(req.index + offset, 0, ...add);
      offset += add.length;
    }
    this.enc.partyRequests = [];
    this.dirty = true; // party line should be replaced by real lines on next save
  }

  async resolveOne(c) {
    let r = null;
    if (c.link) {
      const file = this.app.metadataCache.getFirstLinkpathDest(c.link.split("#")[0], this.sourcePath);
      if (file instanceof TFile) {
        const fm = (this.app.metadataCache.getFileCache(file) || {}).frontmatter;
        if (this.plugin.settings.syncPlayers && this.plugin.bridge.isSheet(fm, file)) {
          if (this.plugin.bridge.prime) await this.plugin.bridge.prime(file);
          r = this.plugin.bridge.read(file);
          c.player = true;
        } else {
          r = { ...(await this.plugin.resolver.fromFile(file)), npc: this.plugin.isNpc(file) };
        }
      }
    } else if (!c.player) {
      r = this.plugin.resolver.fromBestiary(c.name);
    }
    r = r || { kind: "plain", watch: [] };
    this.res.set(c, r);
    if (r.kind !== "sheet") this.fill(c, r);
    return r;
  }

  /** Copy note stats into the block's own values (first time only). */
  fill(c, r) {
    if (c.group) {
      if (c.each === undefined && r.hp !== undefined) { c.each = r.hp; this.dirty = true; }
      if (c.hp === undefined && c.each !== undefined) { c.maxHp = c.each * c.group; c.hp = c.maxHp; this.dirty = true; }
    } else if (c.hp === undefined) {
      if (this.plugin.settings.rollHp && r.hitDice && rollDice(r.hitDice) !== undefined) {
        // rolled in one batch by flushHpRolls() (through the dice hook)
        (this.pendingHp = this.pendingHp || []).push({ c, hitDice: r.hitDice, avg: r.hp });
      } else if (r.hp !== undefined) { c.hp = r.hp; c.maxHp = r.hp; this.dirty = true; }
    }
    if (c.ac === undefined && r.ac !== undefined) { c.ac = r.ac; this.dirty = true; }
    if (c.mod === undefined && r.mod !== undefined) { c.mod = r.mod; this.dirty = true; }
    if (c.sp === undefined && r.sp) { c.sp = { ...r.sp }; this.dirty = true; }
    if (c.body === undefined && r.body !== undefined && this.plugin.sys.id === "cpred") { c.body = r.body; this.dirty = true; }
  }

  async resolveAll() {
    this.res = new Map();
    await Promise.all(this.enc.combatants.map((c) => this.resolveOne(c)));
    await this.flushHpRolls();
  }

  /** Roll HP (Roll monster HP setting) for every creature waiting for it - one batch. */
  async flushHpRolls() {
    const pend = this.pendingHp || [];
    this.pendingHp = [];
    if (!pend.length) return;
    const vals = await this.plugin.rollMany(pend.map((p) => ({ formula: String(p.hitDice).replace(/\s+/g, ""), label: p.c.name, kind: "hp", sourcePath: this.sourcePath, id: this.enc.id || "" })));
    pend.forEach((p, i) => {
      const hp = vals[i] ?? p.avg;
      if (hp !== undefined && p.c.hp === undefined) { p.c.hp = hp; p.c.maxHp = hp; this.dirty = true; }
    });
  }

  refreshSheets() {
    for (const c of this.enc.combatants) {
      const r = this.res.get(c);
      if (r && r.kind === "sheet") this.res.set(c, this.plugin.bridge.read(r.file));
    }
  }

  watchedPaths() {
    const s = new Set();
    for (const r of this.res.values()) for (const p of r.watch || []) s.add(p);
    return s;
  }

  r(c) {
    return this.res.get(c) || { kind: "plain", watch: [] };
  }
  isLive(c) {
    return this.r(c).kind === "sheet";
  }
  /** Effective, display-ready stats for a combatant. */
  stat(c) {
    const r = this.r(c);
    if (r.kind === "sheet") {
      return {
        hp: r.hp, maxHp: r.maxHp, temp: r.temp, ac: r.ac, mod: c.mod ?? r.mod, dex: r.dex,
        conditions: r.conditions, exhaustion: r.exhaustion, dying: r.dying, dead: r.dead,
        deathSaves: r.deathSaves, level: r.level, image: r.image, live: true,
        sp: r.sp, body: r.body, deathPenalty: r.deathPenalty, system: r.system, cls: r.cls,
        conSave: r.conSave,
      };
    }
    return {
      hp: c.hp, maxHp: c.maxHp, temp: c.temp || 0, ac: c.ac, acText: r.acText, mod: c.mod ?? r.mod,
      dex: c.dex ?? r.dex, conditions: c.conditions, cr: r.cr, xp: c.xp ?? r.xp, level: c.level,
      image: r.image, live: false,
      sp: c.sp, body: c.body ?? r.body, deathPenalty: c.dsp || 0, threat: r.threat,
      dead: (c.conditions || []).some((x) => x.name === "Dead"),
      conSave: c.con ?? r.conSave,
      saves: r.saves,
      ...this.groupStat(c, r),
    };
  }
  /** Group rows: size, HP each and how many are still standing. */
  groupStat(c, r) {
    if (!c.group || c.player) return {};
    const each = c.each ?? r.hp ?? (c.maxHp ? Math.max(1, Math.round(c.maxHp / c.group)) : undefined);
    return { group: c.group, each, alive: groupAlive(c.hp, each, c.group) };
  }
  isGroup(c) {
    return !!c.group && !c.player && !this.isLive(c);
  }
  /** "pc" | "enemy" | "neutral" | "ally" - NPC notes default to neutral. */
  disp(c) {
    // a player character can turn against the party
    if (c.player) return c.disp === "enemy" ? "enemy" : "pc";
    if (c.disp) return c.disp;
    return this.r(c).npc ? "neutral" : "enemy";
  }
  isCharmed(c) {
    return (this.stat(c).conditions || []).some((x) => x.name.toLowerCase() === "charmed");
  }
  /** Token rim colour: charmed creatures flip sides. */
  colour(c) {
    const d = this.disp(c);
    if (!this.isCharmed(c)) return d;
    return d === "pc" || d === "ally" ? "enemy" : "ally";
  }
  isRunning() {
    return this.enc.round > 0 && !this.enc.ended;
  }
  /** Remember whose initiative the fight stopped at, so a linked
   *  initiative knows where the shared turn order goes on. */
  noteEndedAt() {
    const cur = this.enc.combatants.find((c) => c.current);
    this._endedInit = cur ? cur.init : undefined;
  }
  enemiesDefeated() {
    const enemies = this.enc.combatants.filter((c) => !c.off && this.disp(c) === "enemy");
    // a character who turned is out of the fight at 0 HP
    const out = (c) => this.isDown(c) || (c.player && (this.stat(c).hp ?? 1) <= 0);
    return enemies.length > 0 && enemies.every(out);
  }
  /** Ends combat (keeps the round number) when every enemy is down. */
  checkAutoEnd() {
    if (!this.plugin.settings.autoEnd || !this.isRunning() || !this.enemiesDefeated()) return false;
    this.noteEndedAt();
    this.enc.ended = true;
    for (const c of this.enc.combatants) c.current = false;
    new Notice("All enemies are down - combat ended.");
    return true;
  }

  isDown(c) {
    const s = this.stat(c);
    if (c.player) return !!s.dead;
    return s.hp !== undefined && s.hp <= 0;
  }
  canAct(c) {
    if (c.off) return false;
    if (this.plugin.settings.skipDown && !c.player && this.isDown(c)) return false;
    if (c.player && this.stat(c).dead) return false;
    return true;
  }

  difficulty() {
    if (!this.plugin.sys.difficulty) return null;
    const levels = [];
    const xp = [];
    for (const c of this.enc.combatants) {
      if (c.off) continue;
      const s = this.stat(c);
      if (c.player) { if (s.level) levels.push(s.level); }
      else if (this.disp(c) === "enemy" && s.xp) for (let i = 0; i < (s.group || 1); i++) xp.push(s.xp);
    }
    if (!xp.length) return null;
    return difficulty(levels, xp);
  }

  // ---- encounter actions (all end with commit()) ----

  async commit() {
    if (!this.enc.id) this.enc.id = randomId();
    this.locator.id = this.enc.id;
    const body = serializeBlock(this.enc, (c) => this.isLive(c));
    this.saved = await this.plugin.writeBlock(this.sourcePath, this.locator, body);
    this.dirty = false;
    this.plugin.announce(this);
    this.emit();
    if ((this.enc.ended || this._leaving) && this.saved) {
      const at = this._endedInit;
      this._endedInit = undefined;
      this._leaving = false;
      await this.plugin.onFightEnded(this, at);
    }
    return this.saved;
  }

  /** pcValues: Map(player -> typed value, or null = roll it). Every roll
   *  goes out as ONE batch (dice hook), then the order is set in one go. */
  async rollInitiative(pcValues) {
    // Read the block again first: while the players typed their rolls, the map may have written HP
    // into it (tokens hurt before the fight), and this copy of the fight would roll over that.
    if (this.sourcePath && this.app && this.app.vault && typeof this.loadFromFile === "function") {
      const byName = pcValues ? new Map([...pcValues].map(([c, v]) => [c.name, v])) : null;
      try {
        if (await this.loadFromFile() && byName) {
          pcValues = new Map();
          for (const c of this.enc.combatants) if (byName.has(c.name)) pcValues.set(c, byName.get(c.name));
        }
      } catch (e) { /* roll what we have */ }
    }
    const gp = this.plugin.gp;
    if (gp && gp.init !== "roll") {
      await this.orderOtherSystem(gp, pcValues);
      for (const c of this.enc.combatants) c.current = false;
      if (gp.init !== "spotlight") sortCombatants(this.enc, (c) => this.stat(c));
      this.enc.round = 1;
      this.enc.ended = false;
      let first = this.enc.combatants.find((c) => this.canAct(c));
      const join = await this.plugin.joinPosition(this);
      if (join) { this.enc.round = join.round; if (join.marker) first = join.marker; }
      if (first) first.current = true;
      await this.commit();
      return;
    }
    const reqs = [];
    const assign = [];
    const typed = [];
    const groupIdx = new Map();
    const grouped = this.plugin.settings.groupInitiative;
    for (const c of this.enc.combatants) {
      const s = this.stat(c);
      const mod = s.mod ?? 0;
      if (c.player) {
        const v = pcValues && pcValues.has(c) ? pcValues.get(c) : undefined;
        if (v !== undefined && v !== null) typed.push([c, v]);
        else if (v === null || this.plugin.settings.autoRollPlayers || (c.init === undefined && !pcValues)) {
          assign.push([c, reqs.length]);
          reqs.push(this.plugin.initRequest(c.name, mod, this));
        }
      } else {
        const base = c.link ? linkBasename(c.link) : c.name.replace(/\s+\d+$/, "");
        const key = c.link || base;
        if (grouped && groupIdx.has(key)) assign.push([c, groupIdx.get(key)]);
        else {
          groupIdx.set(key, reqs.length);
          assign.push([c, reqs.length]);
          reqs.push(this.plugin.initRequest(grouped ? base : c.name, mod, this));
        }
      }
    }
    const vals = await this.plugin.rollMany(reqs);
    for (const [c, v] of typed) c.init = v;
    for (const [c, i] of assign) c.init = vals[i];
    for (const c of this.enc.combatants) c.current = false;
    sortCombatants(this.enc, (c) => this.stat(c));
    this.enc.round = 1;
    this.enc.ended = false;
    let first = this.enc.combatants.find((c) => this.canAct(c));
    // Running alongside other initiatives: join their round, and wait for
    // our place in the shared turn order.
    const join = await this.plugin.joinPosition(this);
    if (join) {
      this.enc.round = join.round;
      if (join.marker) first = join.marker;
    }
    if (first) first.current = true;
    await this.commit();
  }

  /** Initiative for the other systems' modes (Settings → Other system):
   *  fixed = the creature's own stat, side = one roll per side, cards = a card each,
   *  spotlight = no order (as listed; the GM picks who acts). */
  async orderOtherSystem(gp, pcValues) {
    const list = this.enc.combatants;
    const typed = (c) => (c.player && pcValues && pcValues.has(c) && pcValues.get(c) !== null && pcValues.get(c) !== undefined ? pcValues.get(c) : undefined);
    if (gp.init === "spotlight") {
      for (const c of list) c.init = undefined;
      return;
    }
    if (gp.init === "fixed") {
      for (const c of list) { const t = typed(c); c.init = t !== undefined ? t : this.stat(c).mod ?? c.init ?? 0; }
      return;
    }
    if (gp.init === "side") {
      const party = (c) => { const d = this.disp(c); return c.player ? d !== "enemy" : d === "ally"; };
      let a; let b; let tries = 0;
      do {
        [a, b] = await this.plugin.rollMany([
          { formula: this.plugin.initFormula(0), label: "Party", kind: "initiative", sourcePath: this.sourcePath, id: this.enc.id || "", mod: 0 },
          { formula: this.plugin.initFormula(0), label: "Enemies", kind: "initiative", sourcePath: this.sourcePath, id: this.enc.id || "", mod: 0 },
        ]);
      } while (a === b && ++tries < 10);
      if (a === b) a += 0.5; // still tied: the party goes first
      for (const c of list) c.init = party(c) ? a : b;
      return;
    }
    if (gp.init === "cards") {
      // one card per creature; a group (or creatures added together, with Group initiative on) shares one
      const keys = [];
      const keyOf = new Map();
      const grouped = this.plugin.settings.groupInitiative;
      for (const c of list) {
        const key = !c.player && grouped ? c.link || c.name.replace(/\s+\d+$/, "") : `#${keys.length}:${c.name}`;
        if (!keyOf.has(key)) { keyOf.set(key, keys.length); keys.push(key); }
        c._card = keyOf.get(key);
      }
      const cards = dealCards(keys.length);
      for (const c of list) { c.init = cards[c._card]; delete c._card; }
      const jokers = list.filter((c) => c.init >= 61);
      if (jokers.length) new Notice(`Joker! ${[...new Set(jokers.map((c) => c.name))].join(", ")}: act any time this round, +2 to all rolls (reshuffle after this round)`, 8000);
    }
  }

  /** Spotlight mode (Daggerheart): this creature acts now. */
  async spotlight(c) {
    if (this.enc.ended) return;
    const was = this.enc.combatants.find((x) => x.current);
    if (was === c) return;
    if (was) { const expired = tickDurations(was); if (expired.length) new Notice(`${was.name}: ${expired.join(", ")} ended`); }
    for (const x of this.enc.combatants) x.current = x === c;
    if (this.enc.round < 1) this.enc.round = 1;
    await this.commit();
  }

  async step(dir) {
    if (this.enc.ended) return;
    // One of several initiatives running together: walk the shared order.
    if (await this.plugin.linkedStep(dir, this)) return;
    const res = stepTurn(this.enc, dir, (c) => this.canAct(c));
    if (!res) return;
    if (dir === 1 && res.from) {
      const expired = tickDurations(res.from);
      if (expired.length) new Notice(`${res.from.name}: ${expired.join(", ")} ended`);
    }
    // side initiative / action cards: rolled or dealt again at the top of every round
    const gp = this.plugin.gp;
    if (dir === 1 && res.newRound && gp && gp.everyRound && (gp.init === "side" || gp.init === "cards")) {
      await this.orderOtherSystem(gp);
      for (const c of this.enc.combatants) c.current = false;
      sortCombatants(this.enc, (c) => this.stat(c));
      const first = this.enc.combatants.find((c) => this.canAct(c));
      if (first) first.current = true;
      res.to = first;
    }
    await this.commit();
    if (res.to) {
      const s = this.stat(res.to);
      if (this.plugin.sys.id === "dnd5e" && res.to.player && s.hp <= 0 && !s.dead) new Notice(`${res.to.name} is at 0 HP - roll a death saving throw`);
    }
  }

  /** Stop the initiative and go back to the setup before anyone rolled:
   *  no round, no turn, no initiative values. HP and conditions stay. */
  async resetToSetup() {
    this.noteEndedAt();
    for (const c of this.enc.combatants) { c.current = false; c.init = undefined; }
    this.enc.round = 0;
    this.enc.ended = false;
    this._leaving = true;
    await this.commit();
  }

  async endCombat() {
    this.noteEndedAt();
    if (this.enc.round > 0) this.enc.ended = true;
    for (const c of this.enc.combatants) c.current = false;
    await this.commit();
  }

  async setInit(c, value) {
    c.init = value;
    if (this.enc.round > 0) sortKeepCurrent(this.enc, (x) => this.stat(x));
    await this.commit();
  }

  async remove(c) {
    const i = this.enc.combatants.indexOf(c);
    if (i < 0) return;
    const wasCurrent = c.current;
    this.enc.combatants.splice(i, 1);
    if (wasCurrent && this.enc.combatants.length) this.enc.combatants[Math.min(i, this.enc.combatants.length - 1)].current = true;
    if (!this.enc.combatants.length) this.enc.round = 0;
    this.checkAutoEnd();
    await this.commit();
  }

  async clearDefeated() {
    this.enc.combatants = this.enc.combatants.filter((c) => c.player || !this.isDown(c) || c.current);
    await this.commit();
  }

  async addFromText(text) {
    const added = parseCombatantLine(text).map((c) => ({ ...c, current: false }));
    await this.addCombatants(added);
    return added.length;
  }

  async addCombatants(list) {
    const added = [];
    for (const c of list) {
      const names = new Set([...this.enc.combatants, ...added].map((x) => x.name));
      if (names.has(c.name)) {
        const base = c.name.replace(/\s+\d+$/, "");
        let n = 2;
        while (names.has(`${base} ${n}`)) n++;
        c.name = `${base} ${n}`;
      }
      await this.resolveOne(c);
      added.push(c);
    }
    await this.flushHpRolls();
    // joining a running fight: roll their initiative (one batch)
    const late = added.filter((c) => this.enc.round > 0 && c.init === undefined && !c.player);
    if (late.length) {
      const vals = await this.plugin.rollMany(late.map((c) => this.plugin.initRequest(c.name, this.stat(c).mod ?? 0, this)));
      late.forEach((c, i) => { c.init = vals[i]; });
    }
    this.enc.combatants.push(...added);
    if (this.enc.round > 0) sortKeepCurrent(this.enc, (x) => this.stat(x));
    await this.commit();
  }

  async addParty(group) {
    const members = this.plugin.partyMembers(group, this.sourcePath);
    const have = new Set(this.enc.combatants.map((c) => c.link || c.name));
    await this.addCombatants(members.filter((m) => !have.has(m.link || m.name)));
  }

  /** Damage / heal a group's shared HP pool.
   *  mode: "damage" (off the pool), "area" (amount to each of `targets`
   *  standing members; empty = all), "drop" (that many members fall),
   *  "heal" (back into the pool). */
  async groupHit(c, amount, mode = "damage", targets) {
    const s = this.stat(c);
    if (c.hp === undefined || !s.each) { new Notice(`${c.name}: set the group's HP first (HP each).`); return; }
    const before = s.alive;
    if (mode === "heal") c.hp = Math.min(c.maxHp ?? s.each * s.group, c.hp + amount);
    else if (mode === "drop") c.hp = Math.max(0, (before - Math.max(1, amount || 1)) * s.each);
    else if (mode === "area") c.hp = groupAreaHp(c.hp, s.each, s.group, amount, targets);
    else c.hp = Math.max(0, c.hp - amount);
    const after = groupAlive(c.hp, s.each, s.group);
    if (after !== before) this.plugin.flashCasualties(this, c, after - before);
    this.checkAutoEnd();
    await this.commit();
    const fell = before - after;
    if (mode === "heal") new Notice(`${c.name}: ${after}/${s.group} standing`);
    else new Notice(`${c.name}: ${fell > 0 ? `${fell} down` : "no one down"} · ${after}/${s.group} standing`);
  }

  /** Set HP each for a group (resets the pool to full). */
  async groupSetEach(c, each) {
    if (!each) return;
    c.each = each;
    c.maxHp = each * c.group;
    c.hp = c.maxHp;
    await this.commit();
  }

  /** Split a group: one row per standing member, or (size > 1) smaller
   *  groups of `size`. The last row carries the damage the pool has taken. */
  async splitGroup(c, size = 1) {
    const s = this.stat(c);
    const i = this.enc.combatants.indexOf(c);
    if (i < 0 || !this.isGroup(c)) return;
    const base = c.name.replace(/\s+\d+$/, "");
    if (size > 1 && s.each && c.hp !== undefined) {
      const chunks = groupChunks(s.alive || 0, size);
      if (chunks.length < 2) return;
      let missing = Math.max(0, (s.alive || 0) * s.each - c.hp);
      const rows = chunks.map((k, idx) => {
        const g = { ...c, name: `${base} ${idx + 1}`, conditions: c.conditions.map((x) => ({ ...x })), current: c.current && idx === 0, group: k, each: s.each };
        g.maxHp = k * s.each;
        g.hp = g.maxHp;
        if (k === 1) { delete g.group; delete g.each; }
        return g;
      });
      for (let k = rows.length - 1; k >= 0 && missing > 0; k--) {
        const take = Math.min(missing, rows[k].hp - 1);
        rows[k].hp -= take;
        missing -= take;
      }
      this.enc.combatants.splice(i, 1, ...rows);
      await this.resolveAll();
      await this.commit();
      return;
    }
    const n = s.alive || 0;
    const members = [];
    for (let k = 1; k <= n; k++) {
      const m = { ...c, name: n > 1 ? `${base} ${k}` : base, conditions: c.conditions.map((x) => ({ ...x })), current: c.current && k === 1 };
      delete m.group;
      delete m.each;
      if (s.each && c.hp !== undefined) {
        // the last one carries the damage the pool has taken
        const hp = k < n ? s.each : c.hp - (n - 1) * s.each;
        m.hp = Math.max(1, hp);
        m.maxHp = s.each;
      }
      members.push(m);
    }
    this.enc.combatants.splice(i, 1, ...members);
    if (c.current && !members.length && this.enc.combatants.length) this.enc.combatants[Math.min(i, this.enc.combatants.length - 1)].current = true;
    await this.resolveAll();
    await this.commit();
  }

  /** Creatures that can be merged with `c` into one group (same statblock). */
  mergeCandidates(c) {
    if (c.player || c.group || this.isLive(c)) return [];
    const key = (x) => (x.link ? linkBasename(x.link).toLowerCase() : x.name.replace(/\s+\d+$/, "").toLowerCase());
    const k = key(c);
    return this.enc.combatants.filter((x) => !x.player && !x.group && !this.isLive(x) && key(x) === k);
  }

  /** Merge every creature like `c` into one group row sharing an HP pool. */
  async mergeGroup(c) {
    const list = this.mergeCandidates(c);
    if (list.length < 2) return;
    const r = this.r(c);
    const each = r.hp ?? Math.max(...list.map((x) => x.maxHp ?? x.hp ?? 0)) ?? undefined;
    const g = {
      ...c,
      name: c.name.replace(/\s+\d+$/, ""),
      group: list.length,
      each: each || undefined,
      conditions: c.conditions.map((x) => ({ ...x })),
      current: list.some((x) => x.current),
    };
    if (each) {
      g.maxHp = each * list.length;
      g.hp = Math.min(g.maxHp, list.reduce((sum, x) => sum + Math.max(0, x.hp ?? each), 0));
    }
    const first = Math.min(...list.map((x) => this.enc.combatants.indexOf(x)));
    this.enc.combatants = this.enc.combatants.filter((x) => !list.includes(x));
    this.enc.combatants.splice(first, 0, g);
    await this.resolveAll();
    await this.commit();
  }

  /** Cyberpunk RED: one hit to body / head / direct, through armor. */
  async cpHit(c, amount, loc = "body", targets) {
    const s = this.stat(c);
    if (this.isGroup(c)) {
      // a group shares one armor value; no ablation tracking per member
      const sp = loc === "direct" ? 0 : ((s.sp && s.sp[loc === "head" ? "head" : "body"]) || 0);
      let through = Math.max(0, Math.round(amount) - sp);
      if (loc === "head") through *= 2;
      return this.groupHit(c, through, targets === undefined ? "damage" : "area", targets);
    }
    const res = cpredHit({ hp: s.hp, sp: s.sp }, amount, loc);
    // already Mortally Wounded: every hit adds +1 to the Death Save penalty
    const mwHit = (s.hp ?? 1) <= 0 && !s.dead;
    if (this.isLive(c)) {
      await this.plugin.bridge.applyHit(this.r(c).file, res, mwHit ? 1 : 0);
      this.refreshSheets();
      this.plugin.announce(this);
      this.emit();
    } else {
      c.hp = res.hp;
      if (c.sp || res.ablated) c.sp = res.sp;
      this.cpWounds(c);
      if (mwHit) c.dsp = (c.dsp || 0) + 1;
      this.checkAutoEnd();
      await this.commit();
    }
    const where = loc === "head" ? "head" : loc === "body" ? "body" : "direct";
    let msg = `${c.name}: ${Math.round(amount)} ${where} → ${res.through} damage`;
    if (res.ablated) msg += ` · SP ${res.spBefore}→${res.spBefore - 1}`;
    if (res.through === 0 && loc !== "direct") msg += " (stopped by armor)";
    if (mwHit) msg += " · Death Save penalty +1 (and a Critical Injury)";
    new Notice(msg);
    return res;
  }

  /** Keep Seriously / Mortally Wounded in step with HP (block creatures). */
  cpWounds(c) {
    const gp = this.plugin.gp;
    if (gp && c.hp !== undefined && !c.group) {
      const names = genericZeroConditions(c.hp, gp.zero, c.conditions.map((x) => x.name));
      c.conditions = c.conditions.filter((x) => names.includes(x.name));
      for (const n of names) if (!c.conditions.some((x) => x.name === n)) c.conditions.push({ name: n });
      return;
    }
    if (this.plugin.sys.id !== "cpred" || c.hp === undefined || c.group) return;
    const names = cpredWoundConditions(c.hp, c.maxHp, c.conditions.map((x) => x.name));
    const keep = c.conditions.filter((x) => names.includes(x.name));
    for (const n of names) if (!keep.some((x) => x.name === n)) keep.push({ name: n });
    c.conditions = keep;
    if (c.hp > 0) c.dsp = 0;
  }

  /** Cyberpunk RED Death Save for a Mortally Wounded combatant. */
  async cpDeathSave(c) {
    const roll = Math.floor(Math.random() * 10) + 1;
    let res;
    if (this.isLive(c)) {
      res = await this.plugin.bridge.deathSaveRoll(this.r(c).file, roll);
      this.refreshSheets();
      this.emit();
    } else {
      const s = this.stat(c);
      res = cpredDeathSave(s.body, c.dsp || 0, roll);
      c.dsp = res.penalty;
      if (!res.success && !c.conditions.some((x) => x.name === "Dead")) c.conditions.push({ name: "Dead" });
      this.checkAutoEnd();
      await this.commit();
    }
    new Notice(`${c.name} - Death Save: rolled ${res.roll}${res.total !== res.roll ? ` (${res.total} with penalty)` : ""} → ${res.success ? "survives" : "DIES"}`, 8000);
    return res;
  }

  /** amount > 0 damages, < 0 heals */
  async changeHp(c, amount, mode = amount >= 0 ? "damage" : "heal", focusId) {
    // armour that soaks damage (Settings → Other system): it comes off each hit first
    const gp = this.plugin.gp;
    if (gp && gp.soak && mode === "damage") {
      const armor = Number(this.stat(c).ac) || 0;
      if (armor > 0) amount = Math.max(0, Math.abs(amount) - armor);
    }
    if (this.isGroup(c) && mode !== "temp" && !(this.plugin.sys.id === "cpred" && (mode === "body" || mode === "head" || mode === "direct"))) {
      // damage dealt to one token of a group: remember which, so that token (not a random
      // one) is the one that loses the HP when the pool is spread over the tokens again
      if (focusId && mode === "damage") (this.plugin.hitFocus || (this.plugin.hitFocus = new Map())).set(c.name, { id: focusId, at: Date.now() });
      if (mode === "max") return this.groupSetEach(c, Math.abs(amount));
      if (mode === "damage" && this.plugin.sys.id === "cpred") return this.cpHit(c, Math.abs(amount), "body");
      // a hit on one token of the group is a hit on one creature: it can't lose more than that
      // token has left - the rest doesn't spill over onto the others (as the rules have it)
      let amt = Math.abs(amount);
      if (focusId && mode === "damage" && this.plugin.atlas) {
        const left = this.plugin.atlas.tokenHpOf(focusId);
        if (left !== undefined) amt = Math.min(amt, Math.max(0, left));
      }
      return this.groupHit(c, amt, mode === "heal" ? "heal" : "damage");
    }
    if (this.plugin.sys.id === "cpred" && (mode === "damage" || mode === "body" || mode === "head" || mode === "direct")) {
      return this.cpHit(c, Math.abs(amount), mode === "damage" ? "body" : mode);
    }
    const amt = Math.abs(amount);
    const s = this.stat(c);
    const concentrating = !!concentrationCond(s.conditions);
    let hpAfter;
    if (this.isLive(c)) {
      const file = this.r(c).file;
      if (mode === "damage") {
        const res = await this.plugin.bridge.damage(file, amt);
        hpAfter = res && res.hp;
        if (res.deathFail) new Notice(`${c.name} took damage at 0 HP: death save failure`);
      } else if (mode === "heal") await this.plugin.bridge.heal(file, amt);
      else if (mode === "temp") await this.plugin.bridge.setTemp(file, amt);
      this.refreshSheets();
      this.plugin.announce(this);
      this.emit();
    } else {
      if (mode === "damage") damageMonster(c, amt);
      else if (mode === "heal") healMonster(c, amt);
      else if (mode === "temp") c.temp = amt;
      else if (mode === "max") { c.hp = amt; c.maxHp = amt; }
      this.cpWounds(c);
      this.checkAutoEnd();
      await this.commit();
    }
    if (mode === "damage" && amt > 0 && concentrating && this.plugin.concentrationOn()) await this.concentrationCheck(c, amt, hpAfter ?? c.hp);
  }

  /** A concentrating creature took damage: a save card (or concentration ends at 0 HP). */
  async concentrationCheck(c, damage, hpAfter) {
    const s = this.stat(c);
    const cond = concentrationCond(s.conditions);
    if (!cond) return;
    const hp = hpAfter ?? s.hp;
    if (hp !== undefined && hp <= 0) {
      await this.removeCondition(c, cond.name);
      this.plugin.addConcentrationCheck(this, { name: c.name, damage, dc: concentrationDc(damage), bonus: s.conSave ?? 0, result: { ended: "0hp" } });
      return;
    }
    this.plugin.addConcentrationCheck(this, { name: c.name, damage, dc: concentrationDc(damage), bonus: s.conSave ?? 0, result: null });
  }

  /** HP set on the Atlas map. */
  async setHpFromMap(c, value, max) {
    if (this.isLive(c)) {
      await this.plugin.bridge.setHp(this.r(c).file, value, max);
      this.refreshSheets();
      this.plugin.announce(this);
      this.emit();
      return;
    }
    if (c.hp === value && (max === undefined || c.maxHp === max)) return;
    c.hp = Math.max(0, value);
    if (max !== undefined) c.maxHp = max;
    this.cpWounds(c);
    this.checkAutoEnd();
    await this.commit();
  }

  async addCondition(c, name, dur) {
    name = normalizeCondition(name);
    if (this.plugin.sys.id === "cpred") {
      const crit = this.plugin.criticalInjuryInfo(name);
      const already = (this.stat(c).conditions || []).some((x) => x.name.toLowerCase() === name.toLowerCase());
      if (crit && !already) return this.cpCritical(c, crit);
    }
    if (this.isLive(c)) {
      await this.plugin.bridge.addCondition(this.r(c).file, name);
      this.refreshSheets();
      this.emit();
      return;
    }
    const hit = c.conditions.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (hit) { if (dur !== undefined) hit.dur = dur; }
    else c.conditions.push(dur !== undefined ? { name, dur } : { name });
    await this.commit();
  }

  /** Cyberpunk RED Critical Injury: the injury + 5 bonus damage to HP. */
  async cpCritical(c, crit) {
    if (this.isLive(c)) {
      await this.plugin.bridge.criticalInjury(this.r(c).file, crit.name, crit.base);
      this.refreshSheets();
      this.plugin.announce(this);
      this.emit();
    } else {
      if (!c.conditions.some((x) => x.name === crit.name)) c.conditions.push({ name: crit.name });
      if (c.hp !== undefined) c.hp = Math.max(0, c.hp - CPRED_CRIT_BONUS);
      if (crit.base) c.dsp = Math.max(c.dsp || 0, crit.base);
      this.cpWounds(c);
      this.checkAutoEnd();
      await this.commit();
    }
    new Notice(`${c.name}: ${crit.name} · ${CPRED_CRIT_BONUS} bonus damage to HP${crit.base ? ` · Base Death Save Penalty ${crit.base}` : ""}`, 7000);
  }

  async removeCondition(c, name) {
    if (this.isLive(c)) {
      await this.plugin.bridge.removeCondition(this.r(c).file, name);
      this.refreshSheets();
      this.emit();
      return;
    }
    c.conditions = c.conditions.filter((x) => x.name !== name);
    await this.commit();
  }

  async deathSave(c, kind, i, checked) {
    if (!this.isLive(c)) return;
    await this.plugin.bridge.deathSave(this.r(c).file, kind, i, checked);
    this.refreshSheets();
    this.emit();
  }

  async toggle(c, flag) {
    c[flag] = !c[flag];
    await this.commit();
  }

  async setDisposition(c, disp) {
    c.disp = c.player && (disp === "pc" || disp === "party") ? undefined : disp;
    this.checkAutoEnd();
    await this.commit();
  }

  async duplicate(c) {
    const copy = { ...c, conditions: c.conditions.map((x) => ({ ...x })), current: false };
    if (!c.player && c.maxHp !== undefined) copy.hp = c.maxHp;
    copy.init = undefined;
    await this.addCombatants([copy]);
  }

  async rename(c, name) {
    c.name = name;
    await this.commit();
  }
}

// ---------------------------------------------------------------------------
// UI - shared by the code block and the sidebar view
// ---------------------------------------------------------------------------

class EncounterUI {
  constructor(plugin, host, session, opts = {}) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.host = host; // Component (MarkdownRenderChild / ItemView) used as hover parent
    this.session = session;
    this.opts = opts;
    this.el = null;
    this.openEditor = null; // { c, kind }
  }

  mount(el) {
    this.el = el;
    this.draw();
  }

  // Same button shape as Quick Initiative's: icon + optional label.
  button(parent, icon, label, cls, onClick, tip) {
    const b = parent.createEl("button", { cls: `ri-btn ${cls || ""}` });
    if (icon) setIcon(b.createSpan({ cls: "ri-btn-icon" }), icon);
    if (label) b.createSpan({ text: label });
    b.setAttr("aria-label", tip || label || "");
    b.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick(e);
    };
    return b;
  }

  linkEl(parent, text, linktext, cls) {
    const a = parent.createEl("a", { cls: `internal-link ${cls || ""}`, text });
    a.setAttr("data-href", linktext);
    a.setAttr("href", linktext);
    a.onclick = (e) => {
      e.preventDefault();
      this.app.workspace.openLinkText(linktext, this.session.sourcePath, e.ctrlKey || e.metaKey);
    };
    a.addEventListener("mouseover", (event) => {
      this.app.workspace.trigger("hover-link", {
        event,
        source: VIEW_TYPE,
        hoverParent: this.host,
        targetEl: a,
        linktext,
        sourcePath: this.session.sourcePath,
      });
    });
    return a;
  }

  imageSrc(image) {
    if (!image) return null;
    const s = String(image).trim();
    const mdImg = /!\[[^\]]*\]\(([^)]+)\)/.exec(s);
    if (mdImg) return mdImg[1];
    if (/^https?:\/\//.test(s)) return s;
    const wiki = /!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/.exec(s);
    const target = wiki ? wiki[1] : s;
    const f = this.app.metadataCache.getFirstLinkpathDest(target, this.session.sourcePath);
    return f instanceof TFile ? this.app.vault.getResourcePath(f) : null;
  }

  /** Creatures that share one statblock get a little number on their token.
   *  Returns Map(combatant -> number) only for groups with 2+ members. */
  /** "Concentrating: …" strip and the CON save cards. */
  drawConcentration(root) {
    const session = this.session;
    const who = session.enc.combatants.filter((c) => concentrationCond(session.stat(c).conditions));
    if (who.length) {
      const strip = root.createDiv({ cls: "ri-conc-strip" });
      setIcon(strip.createSpan({ cls: "ri-conc-icon" }), "sparkles");
      strip.createSpan({ cls: "ri-conc-label", text: "Concentrating" });
      for (const c of who) strip.createSpan({ cls: "ri-conc-name", text: c.name });
    }
    for (const check of this.plugin.concentrationChecksFor(session)) {
      const card = root.createDiv({ cls: "ri-conc-card" });
      const body = card.createDiv({ cls: "ri-conc-body" });
      const head = body.createDiv({ cls: "ri-conc-title" });
      head.createSpan({ cls: "ri-conc-who", text: check.name });
      head.createSpan({ text: ` took ${check.damage} damage` });
      const r = check.result;
      if (r && r.ended === "0hp") {
        card.addClass("is-lost");
        body.createDiv({ cls: "ri-conc-line", text: "Dropped to 0 HP - concentration ends." });
      } else if (r) {
        card.addClass(r.kept ? "is-kept" : "is-lost");
        body.createDiv({ cls: "ri-conc-line", text: `CON save ${r.total} vs DC ${check.dc} - ${r.kept ? "keeps concentration" : "loses concentration"}` });
      } else {
        body.createDiv({ cls: "ri-conc-line", text: `Constitution save DC ${check.dc} to keep concentration` });
        const roll = card.createEl("button", { cls: "ri-conc-roll mod-cta", text: check.rolling ? "Rolling…" : `Roll CON save (${signed(check.bonus || 0)})` });
        roll.disabled = !!check.rolling;
        roll.onclick = () => this.plugin.rollConcentrationSave(session, check);
      }
      const x = card.createEl("button", { cls: "ri-conc-x" });
      setIcon(x, "x");
      x.setAttr("aria-label", "Dismiss");
      x.onclick = () => this.plugin.dismissConcentrationCheck(session, check.key);
    }
  }

  tokenNumbers() {
    const groups = new Map();
    for (const c of this.session.enc.combatants) {
      if (c.player || c.group) continue;
      const r = this.session.r(c);
      const key = r.path || (c.link ? linkBasename(c.link).toLowerCase() : r.kind === "bestiary" ? c.name.replace(/\s+\d+$/, "").toLowerCase() : null);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    }
    const out = new Map();
    for (const members of groups.values()) {
      if (members.length < 2) continue;
      // Prefer the number already in the name ("Kuo-toa 2"), so a token keeps
      // its number when the order changes; otherwise number by block order.
      const used = new Set();
      const pending = [];
      for (const c of members) {
        const m = /\s(\d+)$/.exec(c.name);
        const n = m ? parseInt(m[1], 10) : NaN;
        if (Number.isFinite(n) && !used.has(n)) { used.add(n); out.set(c, n); }
        else pending.push(c);
      }
      let next = 1;
      for (const c of pending) {
        while (used.has(next)) next++;
        used.add(next);
        out.set(c, next);
      }
    }
    return out;
  }

  draw() {
    const { el, session } = this;
    if (!el) return;
    const enc = session.enc;
    el.empty();
    const root = el.createDiv({ cls: "ri" });
    if (session.isRunning()) root.addClass("ri-live");
    if (enc.ended) root.addClass("ri-ended");
    if (this.opts.sidebar) root.addClass("ri-sidebar");

    // ---- header: round badge + controls (Quick Initiative layout) ----
    const head = root.createDiv({ cls: "ri-head" });
    const left = head.createDiv({ cls: "ri-head-left" });
    const round = left.createDiv({ cls: "ri-round" });
    if (enc.ended) {
      round.createSpan({ cls: "ri-round-label", text: "Ended" });
      round.createSpan({ cls: "ri-round-num", text: String(enc.round) });
      round.title = `Combat ended in round ${enc.round}`;
    } else if (enc.round > 0) {
      round.createSpan({ cls: "ri-round-label", text: "Round" });
      round.createSpan({ cls: "ri-round-num", text: String(enc.round) });
    } else {
      round.createSpan({ cls: "ri-round-label", text: enc.combatants.length ? "Ready" : "Empty" });
    }
    const info = left.createDiv({ cls: "ri-info" });
    if (enc.name) info.createSpan({ cls: "ri-enc-name", text: enc.name });
    if (this.opts.sidebar) {
      this.linkEl(info, session.sourcePath.split("/").pop().replace(/\.md$/, ""), session.sourcePath, "ri-source");
    }
    if (this.plugin.settings.showDifficulty) {
      const d = session.difficulty();
      if (d) {
        const word = difficultyWord(d);
        const dd = info.createSpan({ cls: `ri-diff ri-diff-${(d.label || "none").toLowerCase().replace(/\s+/g, "-")}` });
        if (word) dd.setText(`${word} encounter`);
      }
    }

    const tools = head.createDiv({ cls: "ri-tools" });
    this.button(tools, "dices", session.isRunning() ? "Reroll" : "Roll initiative", "ri-roll", () => this.plugin.startRoll(session));
    if (!session.isRunning() && this.plugin.othersMayRun(session)) {
      this.button(tools, "copy-plus", "Run alongside", "ri-along", () => this.plugin.runAlongside(session), "Roll this fight and run it next to the initiative that's running. They share one turn order.");
    }
    if (session.isRunning()) {
      this.button(tools, "chevron-left", "", "ri-prev", () => session.step(-1), "Previous turn");
      this.button(tools, "chevron-right", "Next", "ri-next", () => session.step(1), "Next turn");
      this.button(tools, "square", "", "ri-end", () => session.endCombat(), "End combat");
    }
    if (session.isRunning() || enc.ended) this.button(tools, "rotate-ccw", "", "ri-reset", () => session.resetToSetup(), "Stop and go back to setup (before rolling)");
    if (!this.opts.sidebar) this.button(tools, "panel-right", "", "ri-side", () => this.plugin.openInSidebar(session), "Run in sidebar");
    if (this.plugin.screenPlugin) this.button(tools, "monitor-up", "", "ri-screen", () => this.plugin.showOnPlayerScreen(session), "Show on player screen (no HP or AC)");
    this.button(tools, "more-vertical", "", "ri-menu", (e) => this.encounterMenu(e), "Encounter options");

    // A block that isn't the fight running in the sidebar says so - its
    // monsters are separate copies, so changes here won't show there.
    const active = this.plugin.settings.active;
    if (this.plugin.isWaiting(session)) {
      root.addClass("ri-waiting");
      const up = enc.combatants.find((c) => c.current);
      const w = root.createDiv({ cls: "ri-other ri-wait-note" });
      setIcon(w.createSpan({ cls: "ri-other-icon" }), "hourglass");
      w.createSpan({ text: `Waiting: the turn is in ${this.plugin.fightName(this.plugin.linkState().turn)}.${up ? ` Up next here: ${up.name}.` : ""}` });
    }
    if (!this.opts.sidebar && active && !this.plugin.isLinked(session) && !(active.path === session.sourcePath && active.id === enc.id)) {
      const other = root.createDiv({ cls: "ri-other" });
      setIcon(other.createSpan({ cls: "ri-other-icon" }), "info");
      other.createSpan({ text: `This is a separate fight - the sidebar is running ${active.path.split("/").pop().replace(/\.md$/, "")}. Changes here won't show there.${session.isRunning() ? "" : " Run alongside rolls this one and runs both with one turn order."}` });
      this.button(other, "panel-right", "Run this one in sidebar", "ri-other-btn", () => this.plugin.openInSidebar(session));
    }

    // ---- concentration at a glance ----
    if (this.plugin.concentrationOn()) this.drawConcentration(root);

    // ---- rows ----
    const list = root.createDiv({ cls: "ri-list" });
    const numbers = this.tokenNumbers();
    enc.combatants.forEach((c) => this.row(list, c, numbers.get(c)));
    if (!enc.combatants.length) {
      list.createDiv({ cls: "ri-empty", text: "Add a creature or player below, or write one per line in the block." });
    }

    // ---- add box ----
    const add = root.createDiv({ cls: "ri-add" });
    const input = add.createEl("input", { type: "text", cls: "ri-add-input", attr: { placeholder: this.plugin.sys.id === "cpred" ? "Add: type a name… (3 gang = 3 gangers · 20 gang group)" : "Add: type a name… (3 gob = 3 goblins · 20 gob group)" } });
    input.setAttr("aria-label", "Add combatants");
    const doAdd = async () => {
      const v = input.value.trim();
      if (!v) return;
      if (!(await session.addFromText(v))) new Notice("Nothing to add");
    };
    const remember = () => { this.plugin.lastAdd = { id: session.enc.id, path: session.sourcePath, at: Date.now() }; };
    if (typeof obsidian.AbstractInputSuggest === "function") {
      new CombatantSuggest(this.plugin, input, async (text) => {
        input.value = "";
        remember();
        if (!(await session.addFromText(text))) new Notice("Nothing to add");
      });
    } else {
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); remember(); doAdd(); }
      });
    }
    this.button(add, "plus", "Add", "ri-add-go", () => { remember(); doAdd(); });
    // Keep typing after an add re-rendered the block.
    const la = this.plugin.lastAdd;
    if (la && la.path === session.sourcePath && la.id === enc.id && Date.now() - la.at < 4000) setTimeout(() => input.focus(), 30);
    this.button(add, "search", "", "ri-browse", () => {
      new CreatureSuggestModal(this.plugin, (file, isPc) => {
        const link = this.app.metadataCache.fileToLinktext(file, session.sourcePath, true);
        session.addFromText(`[[${link}]]${isPc ? " player" : ""}`);
      }).open();
    }, "Browse monsters and characters");
    this.button(add, "users", "", "ri-party", () => {
      const groups = this.plugin.partyGroupNames();
      if (groups.length <= 1) session.addParty(groups[0] || "");
      else new ListPickModal(this.app, groups, "Add which party?", (g) => session.addParty(g)).open();
    }, "Add party");

    if (!session.saved) root.createDiv({ cls: "ri-unsaved", text: "Not saved: open the note itself to keep changes." });
  }

  token(parent, c, s, number) {
    const tok = parent.createDiv({ cls: "ri-token", attr: { role: "button", tabindex: "0" } });
    tok.addClass(`is-${this.session.colour(c)}`);
    if (this.session.isCharmed(c)) {
      tok.addClass("is-charmed");
      tok.title = c.player ? "Charmed - acting against the party" : "Charmed - on the party's side";
    }
    tok.setAttr("aria-label", `${c.name} options`);
    const src = this.imageSrc(s.image);
    const face = tok.createDiv({ cls: "ri-token-face" });
    const initials = () => {
      face.empty();
      face.addClass("is-initials");
      face.setText(c.name.replace(/\s+\d+$/, "").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase());
    };
    if (src) {
      const img = face.createEl("img");
      img.src = src;
      img.alt = "";
      img.draggable = false;
      img.onerror = initials;
    } else initials();
    if (number !== undefined) tok.createSpan({ cls: "ri-token-num", text: String(number) });
    tok.onclick = (e) => {
      e.preventDefault();
      this.rowMenu(e, c);
    };
    return tok;
  }

  row(list, c, number) {
    const s = this.session.stat(c);
    const row = list.createDiv({ cls: "ri-row" });
    if (c.current) row.addClass("is-current");
    if (c.player) row.addClass("is-player");
    row.addClass(`is-${this.session.disp(c)}`);
    if (c.hidden) row.addClass("is-hidden");
    if (c.off) row.addClass("is-off");
    if (s.dead || this.session.isDown(c)) row.addClass("is-down");
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.rowMenu(e, c);
    });

    // token
    this.token(row, c, s, number);

    // initiative circle
    const gpi = this.plugin.gp;
    const init = row.createEl("button", { cls: "ri-init", text: gpi && gpi.init === "spotlight" ? "" : this.plugin.initLabel(c.init) });
    if (gpi && gpi.init === "spotlight") {
      // no order: the GM gives the spotlight to whoever acts
      init.addClass("ri-spotlight");
      setIcon(init, "flashlight");
      init.setAttr("aria-label", `Spotlight on ${c.name}`);
      init.title = "Spotlight: this one acts now";
      init.onclick = () => { if (this.session.isRunning()) this.session.spotlight(c); };
    } else {
      init.setAttr("aria-label", `Initiative for ${c.name}`);
      if (gpi && gpi.init === "cards") { init.addClass("ri-card"); init.title = c.init >= 61 ? "Joker: act any time this round, +2 to all rolls" : "Action card"; }
      else if (s.mod !== undefined) init.title = `Modifier ${signed(s.mod)}`;
      init.onclick = () => this.toggleEditor(c, "init");
    }


    // name, tags, AC, HP bar, conditions
    const main = row.createDiv({ cls: "ri-main" });
    const top = main.createDiv({ cls: "ri-top" });
    const rr = this.session.r(c);
    if (rr.kind === "creature" || rr.kind === "bestiary" || this.plugin.atlasCardOf(this.session, c) || this.plugin.compactCardOf(this.session, c)) {
      // Monsters: show the statblock in the right sidebar (like Initiative
      // Tracker); characters: their Atlas VTT card. Ctrl/Cmd-click still opens
      // the note / character sheet itself.
      const a = top.createEl("a", { cls: "ri-name ri-statblock-link", text: c.name });
      a.setAttr("aria-label", `Show statblock of ${c.name}`);
      a.onclick = (e) => {
        e.preventDefault();
        if ((e.ctrlKey || e.metaKey) && c.link) this.app.workspace.openLinkText(c.link, this.session.sourcePath, true);
        else this.plugin.showStatblock(this.session, c);
      };
    } else if (c.link) this.linkEl(top, c.name, c.link, "ri-name");
    else top.createSpan({ cls: "ri-name", text: c.name });
    if (c.player) {
      const tag = top.createSpan({ cls: "ri-tag", text: "PC" });
      if (s.live) { tag.addClass("is-live"); tag.title = "Synced with the character sheet"; }
    }
    const disp = this.session.disp(c);
    if (c.player && disp === "enemy") top.createSpan({ cls: "ri-tag is-enemy", text: "ENEMY" });
    if (disp === "ally") top.createSpan({ cls: "ri-tag is-ally", text: "ALLY" });
    else if (disp === "neutral") top.createSpan({ cls: "ri-tag is-neutral", text: "NEUTRAL" });
    if (c.hidden) setIcon(top.createSpan({ cls: "ri-tag is-icon" }), "eye-off");
    const concCond = this.plugin.concentrationOn() ? concentrationCond(s.conditions) : null;
    if (concCond) {
      const b = top.createEl("button", { cls: "ri-tag is-conc", text: "Concentrating" });
      b.setAttr("aria-label", `${c.name} is concentrating - click to end it`);
      b.title = `Concentrating (CON save ${signed(s.conSave ?? 0)}). Click to end concentration.`;
      b.onclick = () => this.session.removeCondition(c, concCond.name);
    }
    if (s.group) {
      const g = top.createSpan({ cls: "ri-tag is-group" });
      setIcon(g.createSpan({ cls: "ri-tag-icon" }), "users");
      g.createSpan({ text: `${s.alive}/${s.group}` });
      g.title = `Group of ${s.group}${s.each ? `, ${s.each} HP each` : ""}: ${s.alive} still standing`;
      // "-3" floats up from the count when members go down
      const fl = this.plugin.casualtyFor(this.session, c);
      if (fl) {
        g.addClass(fl.delta < 0 ? "is-hit" : "is-healed");
        const tag = g.createSpan({ cls: `ri-casualty ${fl.delta < 0 ? "is-loss" : "is-gain"}`, text: fl.delta < 0 ? `−${-fl.delta}` : `+${fl.delta}` });
        tag.title = fl.delta < 0 ? `${-fl.delta} down` : `${fl.delta} back up`;
      }
    }
    if (s.sp) {
      const sp = top.createSpan({ cls: "ri-ac ri-sp" });
      setIcon(sp.createSpan({ cls: "ri-ac-icon" }), "shield");
      sp.createSpan({ text: `${s.sp.head}/${s.sp.body}` });
      sp.title = `Stopping Power - head ${s.sp.head} / body ${s.sp.body}`;
    } else if (s.ac !== undefined) {
      const ac = top.createSpan({ cls: "ri-ac" });
      setIcon(ac.createSpan({ cls: "ri-ac-icon" }), "shield");
      ac.createSpan({ text: String(s.ac) });
      const gpl = this.plugin.gp;
      ac.title = gpl ? `${gpl.armorLabel || "Armor"}${gpl.soak ? " (soaks damage)" : ""}` : s.acText ? `Armor class ${s.acText}` : "Armor class";
    }

    if (s.hp !== undefined) {
      const max = Math.max(1, s.maxHp ?? s.hp);
      const ratio = Math.max(0, Math.min(1, s.hp / max));
      const bar = main.createDiv({ cls: "ri-bar" });
      const fill = bar.createDiv({ cls: "ri-bar-fill" });
      setCssVars(fill, { "--ri-pct": `${Math.round(ratio * 100)}%` });
      fill.addClass(hpBand(s.hp, max));
      if (s.temp) {
        const t = bar.createDiv({ cls: "ri-bar-temp" });
        setCssVars(t, { "--ri-temp-pct": `${Math.round(Math.min(1, s.temp / max) * 100)}%` });
      }
    }

    // Cyberpunk RED death save (Mortally Wounded, any combatant)
    if (this.plugin.sys.id === "cpred" && s.hp !== undefined && s.hp <= 0 && !s.dead && !s.group) {
      const ds = main.createDiv({ cls: "ri-ds" });
      const b = ds.createEl("button", { cls: "ri-btn ri-cp-ds" });
      setIcon(b.createSpan({ cls: "ri-btn-icon" }), "skull");
      b.createSpan({ text: `Death Save · under BODY ${s.body ?? "?"}${s.deathPenalty ? ` · +${s.deathPenalty}` : ""}` });
      b.onclick = (e) => { e.preventDefault(); this.session.cpDeathSave(c); };
    }
    // death saves (D&D sheet PCs at 0 HP)
    if (s.live && s.system !== "cpred" && s.system !== "generic" && s.hp <= 0 && !s.dead) {
      const ds = main.createDiv({ cls: "ri-ds" });
      for (const kind of ["success", "fail"]) {
        const grp = ds.createDiv({ cls: `ri-ds-group is-${kind}` });
        grp.createSpan({ cls: "ri-ds-label", text: kind === "success" ? "Saves" : "Fails" });
        [1, 2, 3].forEach((i) => {
          const on = s.deathSaves[kind][i - 1];
          const pip = grp.createEl("button", { cls: `ri-ds-pip${on ? " is-on" : ""}` });
          pip.setAttr("aria-label", `Death save ${kind} ${i}`);
          pip.onclick = () => this.session.deathSave(c, kind, i, !on);
        });
      }
    }

    const conds = main.createDiv({ cls: "ri-conds" });
    if (s.dead && !(s.conditions || []).some((x) => x.name === "Dead")) conds.createSpan({ cls: "ri-cond is-dead", text: "Dead" });
    if (s.exhaustion) conds.createSpan({ cls: "ri-cond is-exhaustion", text: `Exhaustion ${s.exhaustion}` });
    for (const cond of s.conditions || []) {
      if (concCond && cond === concCond) continue; // shown as the purple badge
      const chip = conds.createEl("button", { cls: "ri-cond", text: cond.dur !== undefined ? `${cond.name} ${cond.dur}` : cond.name });
      chip.setAttr("aria-label", `Remove ${cond.name}`);
      chip.title = cond.dur !== undefined ? `${cond.dur} more turn(s) - click to remove` : "Click to remove";
      chip.onclick = () => this.session.removeCondition(c, cond.name);
    }
    const addCond = conds.createEl("button", { cls: "ri-cond ri-cond-add", text: "+ condition" });
    addCond.onclick = () => this.toggleEditor(c, "cond");

    // HP box
    const hp = row.createEl("button", { cls: "ri-hp" });
    hp.setAttr("aria-label", `Hit points for ${c.name}`);
    if (s.hp === undefined) {
      hp.setText(this.plugin.gp ? this.plugin.gp.hpLabel || "HP" : "HP");
      hp.addClass("ri-hp-none");
    } else {
      hp.createSpan({ cls: "ri-hp-now", text: String(s.hp) });
      hp.createSpan({ cls: "ri-hp-max", text: `/${s.maxHp ?? s.hp}` });
      if (s.temp) hp.createSpan({ cls: "ri-hp-temp", text: `+${s.temp}` });
    }
    hp.onclick = () => this.toggleEditor(c, "hp");

    // remove
    const del = row.createEl("button", { cls: "ri-del" });
    setIcon(del, "x");
    del.setAttr("aria-label", `Remove ${c.name}`);
    del.onclick = () => this.session.remove(c);

    if (this.openEditor && this.openEditor.c === c) this.editor(list, c, this.openEditor.kind);
  }

  toggleEditor(c, kind) {
    const same = this.openEditor && this.openEditor.c === c && this.openEditor.kind === kind;
    this.openEditor = same ? null : { c, kind };
    this.draw();
    const inp = this.el.querySelector(".ri-edit input");
    if (inp) inp.focus();
  }

  editor(list, c, kind) {
    const s = this.session.stat(c);
    const ed = list.createDiv({ cls: "ri-edit" });
    const input = ed.createEl("input", { type: kind === "cond" ? "text" : "number" });
    const val = () => Math.abs(parseInt(input.value, 10));
    const run = (fn) => async () => {
      this.openEditor = null;
      await fn();
      this.draw();
    };
    if (kind === "hp") {
      input.setAttr("placeholder", s.hp === undefined ? "Max HP" : "Amount");
      input.setAttr("inputmode", "numeric");
      if (s.hp === undefined) {
        if (s.group) input.setAttr("placeholder", "HP each");
        this.button(ed, "check", "Set HP", "ri-set", run(() => Number.isFinite(val()) && this.session.changeHp(c, val(), "max")));
      } else if (s.group) {
        // a whole group in one row: damage comes off the shared pool
        const tgt = ed.createEl("input", { type: "number", cls: "ri-targets" });
        tgt.setAttr("placeholder", `× all ${s.alive}`);
        tgt.setAttr("aria-label", "How many members the area attack hits (empty = all standing)");
        tgt.setAttr("inputmode", "numeric");
        const targets = () => { const n = parseInt(tgt.value, 10); return Number.isFinite(n) && n > 0 ? n : undefined; };
        if (this.plugin.sys.id === "cpred") {
          this.button(ed, "shield", "Body", "ri-damage", run(() => Number.isFinite(val()) && this.session.cpHit(c, val(), "body")), "One body hit: damage over SP comes off the pool");
          this.button(ed, "crosshair", "Head", "ri-damage ri-head", run(() => Number.isFinite(val()) && this.session.cpHit(c, val(), "head")), "One head hit: (damage - SP) × 2 off the pool");
          this.button(ed, "zap", "Direct", "ri-damage ri-direct", run(() => Number.isFinite(val()) && this.session.cpHit(c, val(), "direct")), "Direct damage off the pool");
          this.button(ed, "flame", "Area", "ri-area", run(() => Number.isFinite(val()) && this.session.cpHit(c, val(), "body", targets() ?? s.alive)), "Each target takes the damage (minus body SP)");
        } else {
          this.button(ed, "sword", "Damage", "ri-damage", run(() => Number.isFinite(val()) && this.session.groupHit(c, val(), "damage")), "Damage off the group's shared HP pool");
          this.button(ed, "flame", "Area", "ri-area", run(() => Number.isFinite(val()) && this.session.groupHit(c, val(), "area", targets())), "Each target takes the full amount (Fireball, Cone of Cold…)");
        }
        this.button(ed, "user-minus", "−1", "ri-drop", run(() => this.session.groupHit(c, Number.isFinite(val()) && val() > 0 ? val() : 1, "drop")), "Members fall: type how many (empty = 1)");
        this.button(ed, "heart", "Heal", "ri-heal", run(() => Number.isFinite(val()) && this.session.groupHit(c, val(), "heal")));
        this.button(ed, "pencil", "Each", "ri-max", run(() => Number.isFinite(val()) && this.session.groupSetEach(c, val())), "Set HP each (refills the group)");
      } else if (this.plugin.sys.id === "cpred") {
        // Cyberpunk RED: enter the rolled damage, pick where it hit
        this.button(ed, "shield", "Body", "ri-damage", run(() => Number.isFinite(val()) && this.session.cpHit(c, val(), "body")), "Body hit (SP body, ablates)");
        this.button(ed, "crosshair", "Head", "ri-damage ri-head", run(() => Number.isFinite(val()) && this.session.cpHit(c, val(), "head")), "Head hit (SP head, ablates, ×2)");
        this.button(ed, "zap", "Direct", "ri-damage ri-direct", run(() => Number.isFinite(val()) && this.session.cpHit(c, val(), "direct")), "Direct damage (ignores armor)");
        this.button(ed, "heart", "Heal", "ri-heal", run(() => Number.isFinite(val()) && this.session.changeHp(c, val(), "heal")));
      } else {
        this.button(ed, "sword", "Damage", "ri-damage", run(() => Number.isFinite(val()) && this.session.changeHp(c, val(), "damage")));
        this.button(ed, "heart", "Heal", "ri-heal", run(() => Number.isFinite(val()) && this.session.changeHp(c, val(), "heal")));
        this.button(ed, "shield-plus", "Temp", "ri-temp", run(() => Number.isFinite(val()) && this.session.changeHp(c, val(), "temp")));
        if (!s.live) this.button(ed, "pencil", "Max", "ri-max", run(() => Number.isFinite(val()) && this.session.changeHp(c, val(), "max")), "Set current and max HP");
      }
      input.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        const raw = input.value.trim();
        const pick = s.hp === undefined ? ".ri-set" : raw.startsWith("+") ? ".ri-heal" : ".ri-damage";
        const b = ed.querySelector(pick);
        if (b) b.click();
      });
      if (s.group && s.hp !== undefined) ed.createDiv({ cls: "ri-hint", text: `Group of ${s.group} · ${s.each ?? "?"} HP each · ${s.alive} standing. Damage comes off the shared pool; Area deals the amount to each of × targets (empty = everyone standing); −1 drops members.` });
      else if (this.plugin.sys.id === "cpred") ed.createDiv({ cls: "ri-hint", text: `Type the rolled damage. SP ${s.sp ? `${s.sp.head} head / ${s.sp.body} body` : "0"} is subtracted and ablates; head hits ×2. Enter = body hit, +N = heal.${s.live ? " Saved to the player's note." : ""}` });
      else if (this.plugin.gp && this.plugin.gp.soak) ed.createDiv({ cls: "ri-hint", text: `${this.plugin.gp.armorLabel || "Armor"} ${s.ac ?? 0} comes off each hit.${s.live ? " Saved to the player's note." : ""}` });
      else if (s.live) ed.createDiv({ cls: "ri-hint", text: this.plugin.gp ? "Saved to the player's note." : "Saved to the character sheet." });
    } else if (kind === "init") {
      input.setAttr("placeholder", "Initiative");
      input.setAttr("inputmode", "numeric");
      const set = run(() => {
        const v = parseInt(input.value, 10);
        return Number.isFinite(v) && this.session.setInit(c, v);
      });
      this.button(ed, "check", "Set", "ri-set", set);
      this.button(ed, "dices", `Roll ${signed(s.mod ?? 0)}`, "ri-rollone", run(async () => this.session.setInit(c, await this.plugin.rollInitFor(c.name, s.mod ?? 0, this.session))));
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); set(); }
      });
    } else {
      input.setAttr("placeholder", s.live ? "Poisoned, Prone…" : "Poisoned, Prone:2…");
      const id = `ri-conds-${Math.floor(Math.random() * 1e9)}`;
      input.setAttr("list", id);
      const dl = ed.createEl("datalist");
      dl.id = id;
      for (const name of this.plugin.conditionNames()) dl.createEl("option").setAttr("value", name);
      const add = run(async () => {
        for (const p of input.value.split(",").map((x) => x.trim()).filter(Boolean)) {
          const pc = parseCondition(p);
          await this.session.addCondition(c, pc.name, s.live ? undefined : pc.dur);
        }
      });
      this.button(ed, "plus", "Add", "ri-set", add);
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); add(); }
      });
      const quick = ed.createDiv({ cls: "ri-quick" });
      const have = new Set((s.conditions || []).map((x) => x.name.toLowerCase()));
      for (const q of this.plugin.sys.quick) {
        if (have.has(q.toLowerCase())) continue;
        const b = quick.createEl("button", { cls: "ri-cond", text: q });
        b.onclick = run(() => this.session.addCondition(c, q));
      }
    }
  }

  rowMenu(e, c) {
    const menu = new Menu();
    const r = this.session.r(c);
    if (r.kind === "creature" || r.kind === "bestiary" || this.plugin.atlasCardOf(this.session, c) || this.plugin.compactCardOf(this.session, c)) {
      menu.addItem((i) => i.setTitle("Show statblock").setIcon("scroll-text").onClick(() => this.plugin.showStatblock(this.session, c)));
    }
    if (c.link) menu.addItem((i) => i.setTitle(r.kind === "sheet" ? "Open character sheet" : "Open note").setIcon("file-text").onClick(() => this.app.workspace.openLinkText(c.link, this.session.sourcePath, true)));
    menu.addSeparator();
    menu.addItem((i) => i.setTitle(c.hidden ? "Reveal" : "Hide from players").setIcon(c.hidden ? "eye" : "eye-off").onClick(() => this.session.toggle(c, "hidden")));
    {
      const cur = this.session.disp(c);
      menu.addSeparator();
      if (c.player) {
        // a character who turns against the party: Enemy on / off
        const on = cur === "enemy";
        menu.addItem((i) => i.setTitle("Enemy (red)").setIcon("swords").setChecked(on).onClick(() => this.session.setDisposition(c, on ? "pc" : "enemy")));
      } else {
        for (const [d, label, icon] of [["enemy", "Enemy (red)", "swords"], ["neutral", "Neutral (yellow)", "circle-help"], ["ally", "Ally (green)", "heart-handshake"]]) {
          menu.addItem((i) => i.setTitle(label).setIcon(icon).setChecked(cur === d).onClick(() => this.session.setDisposition(c, d)));
        }
      }
      menu.addSeparator();
    }
    menu.addItem((i) => i.setTitle(c.off ? "Enable (takes turns)" : "Disable (skip turns)").setIcon("power").onClick(() => this.session.toggle(c, "off")));
    menu.addItem((i) => i.setTitle("Rename").setIcon("pencil").onClick(() => {
      new TextPromptModal(this.app, "Rename combatant", c.name, (v) => v && this.session.rename(c, v)).open();
    }));
    if (!c.player) menu.addItem((i) => i.setTitle("Duplicate").setIcon("copy").onClick(() => this.session.duplicate(c)));
    if (this.session.isGroup(c)) {
      menu.addItem((i) => i.setTitle("Split into smaller groups…").setIcon("layout-grid").onClick(() => {
        new TextPromptModal(this.app, `${c.name}: creatures per group`, "", (v) => {
          const x = parseInt(v, 10);
          if (Number.isFinite(x) && x >= 1) this.session.splitGroup(c, x);
        }).open();
      }));
      menu.addItem((i) => i.setTitle("Split into individual creatures").setIcon("users").onClick(() => this.session.splitGroup(c)));
    } else {
      const same = this.session.mergeCandidates(c);
      if (same.length > 1) menu.addItem((i) => i.setTitle(`Fight as one group (${same.length})`).setIcon("users").onClick(() => this.session.mergeGroup(c)));
    }
    menu.addSeparator();
    menu.addItem((i) => i.setTitle("Remove").setIcon("trash").onClick(() => this.session.remove(c)));
    menu.showAtMouseEvent(e);
  }

  encounterMenu(e) {
    const s = this.session;
    const menu = new Menu();
    menu.addItem((i) => i.setTitle("Rename encounter").setIcon("pencil").onClick(() => {
      new TextPromptModal(this.app, "Encounter name", s.enc.name, (v) => { s.enc.name = v || ""; s.commit(); }).open();
    }));
    menu.addItem((i) => i.setTitle("Ask players for initiative").setIcon("dices").onClick(() => new PlayerInitModal(this.plugin, s, (v) => s.rollInitiative(v)).open()));
    if (s.enc.round > 0) menu.addItem((i) => i.setTitle("Stop and go back to setup").setIcon("rotate-ccw").onClick(() => s.resetToSetup()));
    menu.addItem((i) => i.setTitle("Remove defeated monsters").setIcon("skull").onClick(() => s.clearDefeated()));
    menu.addItem((i) => i.setTitle("Sort by initiative").setIcon("arrow-down-wide-narrow").onClick(() => { sortKeepCurrent(s.enc, (c) => s.stat(c)); s.commit(); }));
    menu.addItem((i) => i.setTitle("Show on player screen").setIcon("monitor-up").onClick(() => this.plugin.showOnPlayerScreen(s)));
    menu.addItem((i) => i.setTitle("New combat…").setIcon("file-plus").onClick(() => new CombatWizardModal(this.plugin).open()));
    menu.addItem((i) => i.setTitle("Reload stats from notes").setIcon("refresh-cw").onClick(async () => {
      this.plugin.resolver.cache.clear();
      await s.resolveAll();
      this.draw();
    }));
    if (this.opts.sidebar) {
      menu.addSeparator();
      menu.addItem((i) => i.setTitle("Open encounter note").setIcon("file-text").onClick(() => this.app.workspace.openLinkText(s.sourcePath, "", false)));
      menu.addItem((i) => i.setTitle("Close in sidebar").setIcon("x").onClick(() => this.plugin.setActive(null)));
    }
    menu.showAtMouseEvent(e);
  }
}

// ---------------------------------------------------------------------------
// Hosts: code block + sidebar view
// ---------------------------------------------------------------------------

/** Keeps a session's PCs live: re-reads sheets when their files change. */
function watchSession(component, plugin, session, redraw) {
  let timer = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      session.refreshSheets();
      redraw();
    }, 120);
  };
  component.registerEvent(plugin.app.metadataCache.on("changed", (file) => {
    if (session.watchedPaths().has(file.path)) schedule();
  }));
  component.registerEvent(plugin.app.workspace.on("dnd-sheet:main-file-changed", (path) => {
    if (session.watchedPaths().has(path)) schedule();
  }));
  component.registerEvent(plugin.app.workspace.on("roll-initiative:sheet-written", (path) => {
    if (session.watchedPaths().has(path)) schedule();
  }));
  // a character sheet plugin registered (or left): look everyone up again
  component.registerEvent(plugin.app.workspace.on("roll-initiative:providers-changed", async () => {
    try { if (session.resolveAll) await session.resolveAll(); } catch (e) { /* drawn on the next change */ }
    redraw();
  }));
}

class BlockChild extends MarkdownRenderChild {
  constructor(plugin, el, ctx, source) {
    super(el);
    this.plugin = plugin;
    this.ctx = ctx;
    this.source = source;
  }
  async onload() {
    const locator = { getSection: () => this.ctx.getSectionInfo(this.containerEl) };
    this.session = new Session(this.plugin, this.ctx.sourcePath, locator);
    this.ui = new EncounterUI(this.plugin, this, this.session);
    this.session.onChange(() => this.ui.draw());
    await this.session.loadSource(this.source);
    this.ui.mount(this.containerEl);
    watchSession(this, this.plugin, this.session, () => this.ui.draw());
    this.registerEvent(this.plugin.app.workspace.on("roll-initiative:active-changed", () => this.ui.draw()));
  }
}

class InitiativeView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.session = null;
    this.ui = null;
  }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return "Roll Initiative"; }
  getIcon() { return "swords"; }

  async onOpen() {
    this.contentEl.addClass("ri-view");
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (this.session && file.path === this.session.sourcePath && !this.writing) this.scheduleReload();
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      const a = this.plugin.settings.active;
      if (a && a.path === oldPath) {
        a.path = file.path;
        this.plugin.saveSettings();
        if (this.session) this.session.sourcePath = file.path;
      }
    }));
    watchSession(this, this.plugin, { watchedPaths: () => (this.session ? this.session.watchedPaths() : new Set()), refreshSheets: () => this.session && this.session.refreshSheets(), resolveAll: async () => this.session && this.session.resolveAll() }, () => this.ui && this.ui.draw());
    await this.load();
  }

  scheduleReload() {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => this.load(), 150);
  }

  async load() {
    const active = this.plugin.settings.active;
    const el = this.contentEl;
    if (!active) {
      this.session = null;
      el.empty();
      const empty = el.createDiv({ cls: "ri-view-empty" });
      empty.createEl("p", { text: "No combat is running in the sidebar." });
      empty.createEl("p", { text: "Click the sidebar button on a roll-initiative block, or run the command “Run combat from current note”." });
      return;
    }
    const session = new Session(this.plugin, active.path, { id: active.id });
    const ok = await session.loadFromFile();
    if (!ok) {
      el.empty();
      el.createDiv({ cls: "ri-view-empty", text: `Couldn't find the combat block in ${active.path}.` });
      return;
    }
    // Keep an open editor across reloads when it's the same combatant name.
    const prev = this.ui && this.ui.openEditor;
    this.session = session;
    this.ui = new EncounterUI(this.plugin, this, session, { sidebar: true });
    if (prev) {
      const same = session.enc.combatants.find((c) => c.name === prev.c.name);
      if (same) this.ui.openEditor = { c: same, kind: prev.kind };
    }
    session.onChange(() => this.ui.draw());
    const commit = session.commit.bind(session);
    session.commit = async () => {
      this.writing = true;
      try { return await commit(); } finally { setTimeout(() => (this.writing = false), 300); }
    };
    // several initiatives at once: arrows to switch between them
    const fights = this.plugin.isLinked(session) ? await this.plugin.loadLinked(session) : [];
    if (this.session !== session) return; // a newer load took over
    el.empty();
    if (fights.length > 1) this.drawFightNav(el.createDiv({ cls: "ri-fights" }), session, fights);
    this.ui.mount(el.createDiv({ cls: "ri-view-body" }));
  }

  drawFightNav(nav, session, fights) {
    const p = this.plugin;
    const turn = p.linkState().turn;
    const idx = Math.max(0, fights.indexOf(session));
    const go = (s) => p.setActive(p.refOf(s));
    const arrow = (icon, d, tip) => {
      const b = nav.createEl("button", { cls: `ri-fights-arrow clickable-icon`, attr: { "aria-label": tip } });
      setIcon(b, icon);
      b.onclick = () => go(fights[(idx + d + fights.length) % fights.length]);
    };
    arrow("chevron-left", -1, "Previous initiative");
    const mid = nav.createDiv({ cls: "ri-fights-mid" });
    mid.createDiv({ cls: "ri-fights-name", text: session.enc.name || p.fightName(p.refOf(session)) });
    const sub = mid.createDiv({ cls: "ri-fights-sub" });
    const dots = sub.createSpan({ cls: "ri-fights-dots" });
    fights.forEach((s, i) => {
      const dot = dots.createSpan({ cls: "ri-fights-dot" });
      if (i === idx) dot.addClass("is-shown");
      if (p.sameRef(p.refOf(s), turn)) dot.addClass("is-turn");
      dot.setAttr("aria-label", `${s.enc.name || p.fightName(p.refOf(s))}${p.sameRef(p.refOf(s), turn) ? " - turn" : ""}`);
      dot.onclick = () => go(s);
    });
    const turnS = fights.find((s) => p.sameRef(p.refOf(s), turn));
    if (turnS === session) sub.createSpan({ cls: "ri-fights-turn is-here", text: "Turn here" });
    else if (turnS) {
      const t = sub.createSpan({ cls: "ri-fights-turn", text: `Turn: ${turnS.enc.name || p.fightName(turn)}` });
      t.setAttr("aria-label", "Go to the initiative whose turn it is");
      t.onclick = () => go(turnS);
    }
    arrow("chevron-right", 1, "Next initiative");
  }
}

// ---------------------------------------------------------------------------
// Modals
// ---------------------------------------------------------------------------

class CreatureSuggestModal extends FuzzySuggestModal {
  constructor(plugin, onPick) {
    super(plugin.app);
    this.plugin = plugin;
    this.onPick = onPick;
    this.setPlaceholder("Monster or character…");
    const folder = folderPath(plugin.settings.monsterFolder || plugin.bridge.monsterFolder());
    this.items = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = (this.app.metadataCache.getFileCache(f) || {}).frontmatter;
      if (plugin.bridge.isSheet(fm, f)) this.items.push({ file: f, pc: true });
      else if (folder && (f.path === folder || f.path.startsWith(folder + "/")) && !/^\d+\./.test(f.basename)) this.items.push({ file: f, pc: false });
    }
  }
  getItems() { return this.items; }
  getItemText(item) { return (item.pc ? "PC · " : "") + item.file.basename; }
  onChooseItem(item) { this.onPick(item.file, item.pc); }
}

class ListPickModal extends SuggestModal {
  constructor(app, items, placeholder, onPick) {
    super(app);
    this.items = items;
    this.onPick = onPick;
    this.setPlaceholder(placeholder);
  }
  getSuggestions(q) {
    const s = q.toLowerCase();
    return this.items.filter((i) => i.toLowerCase().includes(s));
  }
  renderSuggestion(item, el) { el.setText(item); }
  onChooseSuggestion(item) { this.onPick(item); }
}

class TextPromptModal extends Modal {
  constructor(app, title, value, onSubmit) {
    super(app);
    this.titleText = title;
    this.value = value || "";
    this.onSubmit = onSubmit;
  }
  onOpen() {
    this.titleEl.setText(this.titleText);
    const input = this.contentEl.createEl("input", { type: "text", cls: "ri-prompt" });
    input.value = this.value;
    const ok = () => { this.close(); this.onSubmit(input.value.trim()); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ok(); } });
    new Setting(this.contentEl).addButton((b) => b.setButtonText("Save").setCta().onClick(ok));
    setTimeout(() => input.focus(), 10);
  }
  onClose() { this.contentEl.empty(); }
}

/** Ask the table for player initiatives (or roll them) before combat. */
class PlayerInitModal extends Modal {
  constructor(plugin, session, onSubmit) {
    super(plugin.app);
    this.session = session;
    this.onSubmit = onSubmit;
  }
  onOpen() {
    const { contentEl } = this;
    this.titleEl.setText("Player initiative");
    contentEl.addClass("ri-pc-modal");
    contentEl.createEl("p", { cls: "ri-hint", text: "Type what each player rolled, or leave it empty to roll for them." });
    const inputs = new Map();
    const pcs = this.session.enc.combatants.filter((c) => c.player);
    for (const c of pcs) {
      const s = this.session.stat(c);
      const row = contentEl.createDiv({ cls: "ri-pc-row" });
      row.createSpan({ cls: "ri-pc-name", text: c.name });
      row.createSpan({ cls: "ri-pc-mod", text: signed(s.mod ?? 0) });
      const inp = row.createEl("input", { type: "number" });
      inp.setAttr("inputmode", "numeric");
      inp.placeholder = "roll";
      const dice = row.createEl("button", { cls: "ri-btn" });
      setIcon(dice, "dices");
      dice.onclick = async () => {
        dice.disabled = true;
        try { inp.value = String(await this.session.plugin.rollInitFor(c.name, s.mod ?? 0, this.session)); } finally { dice.disabled = false; }
      };
      inputs.set(c, inp);
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } });
    }
    const submit = () => {
      // empty = roll it (in the same batch as the monsters)
      const values = new Map();
      for (const [c, inp] of inputs) {
        const v = parseInt(inp.value, 10);
        values.set(c, Number.isFinite(v) ? v : null);
      }
      this.close();
      this.onSubmit(values);
    };
    new Setting(contentEl).addButton((b) => b.setButtonText("Start combat").setCta().onClick(submit));
    const first = contentEl.querySelector("input");
    if (first) setTimeout(() => first.focus(), 10);
  }
  onClose() { this.contentEl.empty(); }
}

class StatblockModal extends Modal {
  constructor(plugin, file, sourcePath) {
    super(plugin.app);
    this.plugin = plugin;
    this.file = file;
    this.sourcePath = sourcePath;
    this.component = new obsidian.Component();
  }
  async onOpen() {
    this.modalEl.addClass("ri-statblock-modal");
    this.titleEl.setText(this.file.basename);
    const text = await this.app.vault.cachedRead(this.file);
    const body = extractStatblock(text);
    this.component.load();
    const md = body !== null ? "```statblock\n" + body + "\n```" : text;
    await MarkdownRenderer.render(this.app, md, this.contentEl, this.file.path, this.component);
  }
  onClose() {
    this.component.unload();
    this.contentEl.empty();
  }
}

// ---------------------------------------------------------------------------
// Add-box autocomplete
// ---------------------------------------------------------------------------

const BaseInputSuggest = obsidian.AbstractInputSuggest || class {};
const SYNTAX_HINT = /\[\[|\b(?:hp|ac|init|mod|temp|player|pc|ally|neutral|hidden)\b/i;

/** Suggests character sheets, monsters and NPCs while typing in the add
 *  box. "3 gob" -> 3x Goblin. The last item always adds the text as typed. */
class CombatantSuggest extends BaseInputSuggest {
  /** only: "pc" (character sheets), "creature" (monsters + NPCs) or null (all) */
  constructor(plugin, inputEl, onAdd, only = null) {
    super(plugin.app, inputEl);
    this.plugin = plugin;
    this.inputEl = inputEl;
    this.onAdd = onAdd;
    this.only = only;
    this.limit = 12;
  }
  getSuggestions(raw) {
    const q = raw.trim();
    if (!q) return [];
    const gm = /^(.*\S)\s+(group|mob|minions|horde)$/i.exec(q);
    const asGroup = !!gm;
    const qq = gm ? gm[1] : q;
    const m = /^(\d+)\s*x?\s+(.+)$/i.exec(qq) || /^x(\d+)\s+(.+)$/i.exec(qq);
    const count = m ? Math.max(1, Math.min(asGroup ? 999 : 50, parseInt(m[1], 10))) : 1;
    const term = (m ? m[2] : qq).replace(/^\[\[/, "").replace(/\]\]$/, "").trim();
    const typed = { asTyped: true, text: q };
    if (!term) return [typed];
    if (SYNTAX_HINT.test(term)) return this.only === "pc" ? [] : [typed];
    const fuzzy = obsidian.prepareFuzzySearch(term);
    const scored = [];
    for (const it of this.plugin.combatantIndex()) {
      if (this.only === "pc" && !it.pc) continue;
      if (this.only === "creature" && it.pc) continue;
      const r = fuzzy(it.name);
      if (r) scored.push({ ...it, count, asGroup: asGroup && !it.pc, score: r.score });
    }
    scored.sort((a, b) => b.score - a.score || a.name.length - b.name.length);
    return this.only === "pc" ? scored.slice(0, this.limit) : [...scored.slice(0, this.limit), typed];
  }
  renderSuggestion(it, el) {
    el.addClass("ri-suggest");
    if (it.asTyped) {
      el.createSpan({ cls: "ri-suggest-name", text: `Add “${it.text}”` });
      el.createSpan({ cls: "ri-suggest-kind", text: "as typed" });
      return;
    }
    el.createSpan({ cls: "ri-suggest-name", text: (it.count > 1 && !it.pc ? `${it.count}× ` : "") + it.name + (it.asGroup ? " (one group)" : "") });
    el.createSpan({ cls: `ri-suggest-kind is-${it.kind.toLowerCase()}`, text: it.label });
  }
  selectSuggestion(it) {
    this.close();
    if (it.asTyped) return this.onAdd(it.text);
    const link = this.app.metadataCache.fileToLinktext(it.file, "", true);
    if (it.pc) return this.onAdd(`[[${link}]] player`);
    return this.onAdd(`${it.count > 1 ? `${it.count}x ` : ""}[[${link}]]${it.asGroup ? " group" : ""}`);
  }
}

// ---------------------------------------------------------------------------
// Statblock pane (right sidebar) - like Initiative Tracker's creature view
// ---------------------------------------------------------------------------

const STATBLOCK_VIEW = "roll-initiative-statblock";

class StatblockView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.title = "Statblock";
    this.child = null;
  }
  getViewType() { return STATBLOCK_VIEW; }
  getDisplayText() { return this.title; }
  getIcon() { return "scroll-text"; }
  async onOpen() {
    this.contentEl.addClass("ri-statblock-view");
    this.contentEl.createDiv({ cls: "ri-view-empty", text: "Click a monster's name in Roll Initiative to see its statblock here, or a character's name to see their character card." });
    // Links inside the rendered statblock (conditions, spells, etc.) got no
    // page-preview popover here, since only reading view wires that up for
    // MarkdownRenderer output - so hover is delegated to the
    // pane itself, just like in a note (GitHub issue: "No rollover in
    // Creature Sidebar").
    this.registerDomEvent(this.contentEl, "mouseover", (event) => {
      const a = event.target && event.target.closest ? event.target.closest("a.internal-link") : null;
      if (!a || (event.relatedTarget && a.contains(event.relatedTarget))) return;
      const linktext = a.getAttr("data-href") || a.getAttr("href");
      if (!linktext) return;
      this.app.workspace.trigger("hover-link", {
        event,
        source: STATBLOCK_VIEW,
        hoverParent: this,
        targetEl: a,
        linktext,
        sourcePath: this.sourcePath || "",
      });
    });
  }
  async show({ file, bestiaryName, name, sourcePath, atlasNote, compactNote }) {
    if (atlasNote) return this.showAtlas(atlasNote, name);
    if (compactNote) return this.showCompact(compactNote, name);
    this.sourcePath = file ? file.path : sourcePath || "";
    this.title = name || (file && file.basename) || bestiaryName || "Statblock";
    if (this.leaf.updateHeader) this.leaf.updateHeader();
    if (this.child) this.removeChild(this.child);
    this.child = new obsidian.Component();
    this.addChild(this.child);
    const el = this.contentEl;
    el.empty();
    let md;
    if (file) {
      const text = await this.app.vault.cachedRead(file);
      const body = extractStatblock(text);
      md = body !== null ? "```statblock\n" + body + "\n```" : text;
    } else {
      md = "```statblock\nmonster: " + bestiaryName + "\n```";
    }
    const wrap = el.createDiv({ cls: "ri-statblock-wrap" });
    await MarkdownRenderer.render(this.app, md, wrap, file ? file.path : sourcePath || "", this.child);
  }
  /** A character without Atlas VTT: One DnD Character Sheet (1.10.0+) draws
   *  the same compact card itself through its ```onednd-compact``` block,
   *  which shows the character of the note it is rendered for. Its
   *  checkboxes write straight to the character sheet. */
  async showCompact(file, name) {
    this.sourcePath = file.path;
    this.title = name || file.basename;
    if (this.leaf.updateHeader) this.leaf.updateHeader();
    if (this.child) this.removeChild(this.child);
    this.child = new obsidian.Component();
    this.addChild(this.child);
    const el = this.contentEl;
    el.empty();
    const wrap = el.createDiv({ cls: "ri-statblock-wrap ri-compact-card" });
    await MarkdownRenderer.render(this.app, "```onednd-compact\n```", wrap, file.path, this.child);
  }

  /** A character: the same card Atlas VTT shows when you Ctrl-hover the token.
   *  Drawn by Atlas itself through its ```atlas-statblock``` block, which
   *  shows the statblock of the note it is rendered for. */
  async showAtlas(note, name) {
    this.sourcePath = note.path;
    this.title = name || note.basename.replace(/\s*\(Atlas\)$/, "");
    if (this.leaf.updateHeader) this.leaf.updateHeader();
    if (this.child) this.removeChild(this.child);
    this.child = new obsidian.Component();
    this.addChild(this.child);
    const el = this.contentEl;
    el.empty();
    const wrap = el.createDiv({ cls: "ri-statblock-wrap ri-atlas-card" });
    await MarkdownRenderer.render(this.app, "```atlas-statblock\n```", wrap, note.path, this.child);
    // Atlas only makes the checkboxes clickable on the map; here a click
    // ticks / clears them the same way, straight in the (Atlas) note (the
    // character sheet picks the change up from there).
    this.child.registerDomEvent(wrap, "click", (e) => {
      const pip = e.target && e.target.closest ? e.target.closest(".atlas-sb-counter__pip") : null;
      if (!pip) return;
      e.preventDefault();
      this.toggleAtlasPip(note, pip).catch((err) => console.error("Roll for Initiative: counter", err));
    });
  }
  async toggleAtlasPip(note, pip) {
    const cell = pip.closest(".atlas-sb-counter");
    const nameEl = cell && cell.querySelector(".atlas-sb-counter__name");
    if (!nameEl) return;
    const pips = Array.from(cell.querySelectorAll(".atlas-sb-counter__pip"));
    const idx = pips.indexOf(pip);
    await this.app.fileManager.processFrontMatter(note, (fm) => setAtlasCounter(fm, nameEl.textContent, pips.length, idx));
  }
}

/** Tick or clear checkbox `idx` of the counter row named `name` (max `max`)
 *  in an Atlas statblock note's frontmatter - exactly what Atlas does on the
 *  map: an unticked box spends from there, a ticked one restores up to it.
 *  Rows with the same name in other fields (mirrors of the same resource)
 *  change with it. Returns how many rows changed. */
function setAtlasCounter(fm, name, max, idx) {
  const plain = (v) => String(v ?? "").replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2").trim();
  const want = plain(name);
  let n = 0;
  for (const key of Object.keys(fm)) {
    const rows = fm[key];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (!row || typeof row !== "object" || !("used" in row) || Number(row.max) !== max || plain(row.name) !== want) continue;
      const left = max - (Number(row.used) || 0);
      row.used = max - (idx < left ? idx : idx + 1);
      n++;
    }
  }
  return n;
}

// ---------------------------------------------------------------------------
// Encounter card: ```roll-encounter``` (Initiative Tracker's encounter syntax)
// ---------------------------------------------------------------------------

const ENCOUNTER_BLOCK = "roll-encounter";

const stripLink = (v) => {
  if (Array.isArray(v)) {
    const target = String(v.flat(Infinity)[0] ?? "");
    return { name: linkBasename(target), link: target, isLink: true };
  }
  const s = String(v ?? "").trim();
  const m = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/.exec(s);
  return m ? { name: m[2] || linkBasename(m[1]), link: m[1], isLink: true } : { name: s, isLink: false };
};

/** One creature entry, in any of Initiative Tracker's formats:
 *  "Goblin", "3: Goblin", {3: "Goblin, 7, 15, 2, hidden"}, {2: [[Kuo-toa]]},
 *  {2: ["Kuo-toa", "Boss"]}, {creature: Goblin, count: 2, hp: 7, ...}. */
function parseEncounterCreature(entry) {
  if (entry === null || entry === undefined) return null;
  let count = 1;
  let val = entry;
  if (typeof entry === "string") {
    const m = /^\s*(\d+)?\s*:?\s*(.+)$/.exec(entry);
    if (m && m[1] && /:|\s/.test(entry.slice(m[1].length, m[1].length + 2))) { count = parseInt(m[1], 10); val = m[2]; }
  } else if (typeof entry === "object" && !Array.isArray(entry) && !("creature" in entry)) {
    const [k, v] = Object.entries(entry)[0] || [];
    count = k;
    val = v;
  }
  const out = { count: 1, name: "", hidden: false };
  if (typeof count === "string" && /\d+d\d+/.test(count)) out.countDice = count;
  else out.count = Math.max(0, parseInt(count, 10) || 1);
  const nums = (arr) => {
    const n = arr.filter((x) => x !== "" && !isNaN(Number(x))).map(Number);
    [out.hp, out.ac, out.mod, out.xp] = n;
  };
  const flags = (arr) => {
    const low = arr.map((x) => String(x).trim().toLowerCase());
    if (low.includes("hidden")) out.hidden = true;
    if (low.some((x) => x === "ally" || x === "friend" || x === "friendly")) out.disp = "ally";
    if (low.includes("neutral")) out.disp = "neutral";
    for (const x of low) {
      const gm = GROUP_FLAG.exec(x);
      if (gm) out.group = gm[2] ? Math.max(1, parseInt(gm[2], 10)) : true;
      if (SINGLE_WORDS.includes(x)) out.group = false;
    }
    return arr.filter((x) => {
      const t = String(x).trim().toLowerCase();
      return !["hidden", "ally", "friend", "friendly", "neutral", ...SINGLE_WORDS].includes(t) && !GROUP_FLAG.test(t);
    });
  };
  if (typeof val === "string") {
    const parts = flags(val.split(/,\s*/));
    Object.assign(out, stripLink(parts[0]));
    nums(parts.slice(1));
  } else if (Array.isArray(val)) {
    // YAML reads [[Kuo-toa]] as a nested list: [["Kuo-toa"]] - that's a link.
    const head = val[0];
    if (Array.isArray(head)) {
      const target = String(head.flat(Infinity)[0] ?? "");
      Object.assign(out, { name: linkBasename(target), link: target, isLink: true });
    } else Object.assign(out, stripLink(head));
    const rest = flags(val.slice(1));
    if (typeof rest[0] === "string" && isNaN(Number(rest[0]))) out.display = rest.shift();
    nums(rest);
  } else if (typeof val === "object") {
    Object.assign(out, stripLink(val.creature));
    if (val.name) out.display = String(val.name);
    out.count = Math.max(0, parseInt(val.count ?? count, 10) || 1);
    for (const k of ["hp", "ac", "mod", "xp"]) if (val[k] !== undefined && !isNaN(Number(val[k]))) out[k] = Number(val[k]);
    if (val.hidden) out.hidden = true;
    if (val.ally || val.friend || val.friendly) out.disp = "ally";
    if (val.neutral) out.disp = "neutral";
    const gv = val.group ?? val.mob ?? val.minions;
    if (gv === false) out.group = false;
    else if (typeof gv === "number" && gv > 0) out.group = Math.round(gv);
    else if (gv) out.group = true;
  }
  if (out.display) out.name = out.display;
  if (!out.name && !out.link) return null;
  return out;
}

/** Unquoted [[links]] break YAML ("- 1: [[Wolf]], ally"), so quote any
 *  value that starts with [[ before parsing. */
function quoteLinks(doc) {
  return doc.split("\n").map((line) => {
    const m = /^(\s*(?:-\s+)?(?:[^\s:"'\[][^:"'\n]*:\s+)?)(\[\[.*?)\s*$/.exec(line);
    if (!m) return line;
    return `${m[1]}"${m[2].replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }).join("\n");
}

/** Parse one YAML document of a roll-encounter block (no vault access). */
function parseEncounterSpec(obj) {
  if (!obj || typeof obj !== "object") return null;
  const spec = { name: obj.name ? String(obj.name) : "", party: obj.party ? stripLink(obj.party).name : "", playersMode: "default", players: [], creatures: [], rollHP: obj.rollHP === true || obj.rollhp === true };
  const p = obj.players;
  if (p === false || p === "none") spec.playersMode = "none";
  else if (p === true) spec.playersMode = "default";
  else if (typeof p === "string") { spec.playersMode = "list"; spec.players.push(stripLink(p)); }
  else if (Array.isArray(p)) { spec.playersMode = "list"; for (const x of p) spec.players.push(stripLink(x)); }
  if (spec.party && spec.playersMode === "default") spec.playersMode = "party";
  for (const e of Array.isArray(obj.creatures) ? obj.creatures : []) {
    const c = parseEncounterCreature(e);
    if (c) spec.creatures.push(c);
  }
  return spec;
}

/** 2024 budget band -> the word shown to the table (no XP). */
const DIFFICULTY_WORDS = { Trivial: "Trivial", Low: "Easy", Moderate: "Medium", High: "Hard", "Beyond High": "Deadly" };
function difficultyWord(d) {
  return d && d.label ? DIFFICULTY_WORDS[d.label] || d.label : null;
}

const yamlStr = (s) => (/^[\w][\w '’().-]*$/.test(s) && !/^(true|false|null|yes|no|on|off|none)$/i.test(s) ? s : JSON.stringify(s));

/** Write a roll-encounter spec back as YAML (the format the card reads). */
function serializeEncounterSpec(spec) {
  const out = [];
  if (spec.name) out.push(`name: ${yamlStr(spec.name)}`);
  if (spec.playersMode === "party" && spec.party) out.push(`party: ${yamlStr(spec.party)}`);
  else if (spec.playersMode === "none") out.push("players: none");
  else if (spec.playersMode === "list") {
    if (!spec.players.length) out.push("players: none");
    else {
      out.push("players:");
      for (const p of spec.players) out.push(`  - ${p.isLink ? `[[${p.link}]]` : yamlStr(p.name)}`);
    }
  }
  if (spec.rollHP) out.push("rollHP: true");
  if (spec.creatures.length) {
    out.push("creatures:");
    for (const c of spec.creatures) {
      const base = c.isLink ? `[[${c.link}]]` : c.name;
      if (c.isLink && c.name && c.name !== linkBasename(c.link)) {
        out.push(`  - creature: ${base}`, `    name: ${yamlStr(c.name)}`, `    count: ${c.countDice || c.count}`);
        for (const k of ["hp", "ac", "mod", "xp"]) if (c[k] !== undefined) out.push(`    ${k}: ${c[k]}`);
        if (c.hidden) out.push("    hidden: true");
        if (c.disp === "ally") out.push("    ally: true");
        if (c.disp === "neutral") out.push("    neutral: true");
        if (c.group === false) out.push("    group: false");
        else if (c.group) out.push(`    group: ${c.group === true ? "true" : c.group}`);
        continue;
      }
      const extra = [];
      const nums = [c.hp, c.ac, c.mod, c.xp];
      while (nums.length && nums[nums.length - 1] === undefined) nums.pop();
      for (const n of nums) extra.push(n === undefined ? "" : String(n));
      if (c.hidden) extra.push("hidden");
      if (c.disp === "ally" || c.disp === "neutral") extra.push(c.disp);
      if (c.group === false) extra.push("single");
      else if (c.group) extra.push(c.group === true ? "group" : `group ${c.group}`);
      out.push(`  - ${c.countDice || c.count}: ${[base, ...extra].join(", ")}`);
    }
  }
  return out.join("\n");
}

class EncounterCard extends MarkdownRenderChild {
  constructor(plugin, el, ctx, source) {
    super(el);
    this.plugin = plugin;
    this.app = plugin.app;
    this.ctx = ctx;
    this.source = source;
  }

  async onload() {
    const root = this.containerEl.createDiv({ cls: "ri-encounter-container" });
    // Several encounters can share a block, separated by ---. An empty
    // block is one empty encounter, ready to be filled in.
    const docs = this.source.split(/^---\s*$/m);
    const nonEmpty = docs.map((d, i) => [d, i]).filter(([d]) => d.trim());
    const list = nonEmpty.length ? nonEmpty : [["", 0]];
    for (const [doc, index] of list) {
      let obj = {};
      if (doc.trim()) {
        try { obj = parseYaml(quoteLinks(doc)); } catch (e) { obj = null; }
      }
      const spec = obj === null ? null : parseEncounterSpec(obj || {});
      const el = root.createDiv({ cls: "ri ri-encounter" });
      if (!spec) {
        el.createDiv({ cls: "ri-empty", text: "This encounter's YAML couldn't be read - check name, party and creatures." });
        continue;
      }
      await this.renderSpec(el, spec, index);
    }
  }

  /** Save one encounter (doc) back into the block. */
  async save(spec, index) {
    const info = this.ctx.getSectionInfo(this.containerEl);
    const file = this.app.vault.getAbstractFileByPath(this.ctx.sourcePath);
    if (!info || !(file instanceof TFile)) {
      new Notice("Open the note itself to edit this encounter.");
      return;
    }
    this.plugin.lastCardEdit = { field: (this.plugin.lastCardEdit || {}).field, path: this.ctx.sourcePath, line: info.lineStart, at: Date.now() };
    await this.app.vault.process(file, (data) => {
      const lines = data.split("\n");
      const m = new RegExp("^((?:\\s*>)*\\s*)(`{3,}|~{3,})\\s*" + ENCOUNTER_BLOCK + "\\b").exec(lines[info.lineStart] || "");
      if (!m) return data;
      const prefix = m[1];
      let end = -1;
      for (let j = info.lineStart + 1; j < lines.length; j++) {
        const t = lines[j].slice(prefix.length).trim();
        if (t.startsWith(m[2]) && t.replace(/[`~]/g, "") === "") { end = j; break; }
      }
      if (end < 0) return data;
      const body = lines.slice(info.lineStart + 1, end).map((l) => l.slice(prefix.length)).join("\n");
      const docs = body.split(/^---\s*$/m).map((d) => d.replace(/^\n+|\n+$/g, ""));
      while (docs.length <= index) docs.push("");
      docs[index] = serializeEncounterSpec(spec);
      const text = docs.join("\n---\n").replace(/^\n+|\n+$/g, "");
      const newBody = text ? text.split("\n").map((l) => prefix + l) : [];
      lines.splice(info.lineStart + 1, end - info.lineStart - 1, ...newBody);
      return lines.join("\n");
    });
  }

  /** Fixed-width HP / AC cells so the numbers line up in columns. */
  stat(parent, kind, icon, text, title) {
    const cell = parent.createSpan({ cls: `ri-enc-stat is-${kind}` });
    if (text === undefined || text === null || text === "") { cell.addClass("is-empty"); return cell; }
    setIcon(cell.createSpan({ cls: "ri-enc-stat-icon" }), icon);
    cell.createSpan({ cls: "ri-enc-stat-val", text: String(text) });
    if (title) cell.title = title;
    return cell;
  }

  mini(parent, image, name, colour) {
    const ui = { app: this.app, session: { sourcePath: this.ctx.sourcePath } };
    const t = parent.createDiv({ cls: `ri-token ri-token-mini is-${colour}` });
    const face = t.createDiv({ cls: "ri-token-face" });
    const src = EncounterUI.prototype.imageSrc.call(ui, image);
    const initials = () => { face.empty(); face.addClass("is-initials"); face.setText(name.slice(0, 1).toUpperCase()); };
    if (src) { const img = face.createEl("img"); img.src = src; img.alt = ""; img.onerror = initials; }
    else initials();
  }

  async renderSpec(el, spec, index) {
    const plan = await this.plugin.resolveEncounter(spec, this.ctx.sourcePath);
    const save = () => this.save(spec, index);

    // ---- header: name + difficulty badge ----
    const head = el.createDiv({ cls: "ri-enc-head" });
    const title = head.createEl("h3", { cls: "ri-enc-title", text: spec.name || "New encounter" });
    title.title = "Click to rename";
    title.onclick = () => new TextPromptModal(this.app, "Encounter name", spec.name, (v) => { spec.name = v; save(); }).open();
    if (this.plugin.atlas && this.plugin.atlas.installed) {
      const fromAtlas = head.createEl("button", { cls: "ri-btn ri-enc-atlas" });
      setIcon(fromAtlas.createSpan({ cls: "ri-btn-icon" }), "map");
      fromAtlas.createSpan({ text: "From Atlas" });
      fromAtlas.setAttr("aria-label", "Fill this encounter from an Atlas VTT encounter");
      fromAtlas.onclick = (e) => {
        e.preventDefault();
        this.plugin.atlas.pickEncounter((enc) => {
          const from = this.plugin.atlas.specFromEncounter(enc);
          spec.name = spec.name || from.name;
          spec.playersMode = from.players.length ? "list" : spec.playersMode;
          if (from.players.length) spec.players = from.players;
          spec.creatures = from.creatures;
          save();
        });
      };
    }
    const word = difficultyWord(plan.difficulty);
    if (word) {
      const badge = head.createSpan({ cls: `ri-enc-badge ri-diff-${plan.difficulty.label.toLowerCase().replace(/\s+/g, "-")}`, text: `${word} encounter` });
      badge.title = "Difficulty for this party (2024 rules)";
    }

    // ---- players: party picker or single characters ----
    const groups = this.plugin.bridge.partyGroups();
    const cols = el.createDiv({ cls: "ri-enc-columns" });
    const psec = cols.createDiv({ cls: "ri-enc-section ri-enc-players" });
    const phead = psec.createDiv({ cls: "ri-enc-section-head" });
    phead.createEl("h4", { text: "Players" });
    const select = phead.createEl("select", { cls: "dropdown ri-enc-party" });
    const current = spec.playersMode === "party" ? `party:${spec.party}`
      : spec.playersMode === "default" ? (groups[0] ? `party:${groups[0].name}` : "list")
      : "list"; // custom list (also an empty one)
    for (const g of groups) select.createEl("option", { text: g.name, value: `party:${g.name}` });
    select.createEl("option", { text: "Custom characters", value: "list" });
    select.value = current;
    select.onchange = () => {
      const v = select.value;
      if (v.startsWith("party:")) { spec.playersMode = "party"; spec.party = v.slice(6); }
      else if (v === "list") {
        spec.playersMode = "list";
        // start from whoever is in the fight now
        spec.players = plan.players.map((p) => (p.link ? { name: p.name, link: p.link, isLink: true } : { name: p.name, isLink: false }));
      }
      save();
    };

    // Players in this fight. × takes one out (a party becomes a custom
    // list), and the input below adds character sheets by name.
    const asList = () => plan.players.map((p) => (p.link ? { name: p.name, link: p.link, isLink: true } : { name: p.name, isLink: false }));
    const ul = psec.createEl("ul", { cls: "ri-enc-list" });
    this.alignLists = [ul];
    if (!plan.players.length) ul.createEl("li", { cls: "ri-empty", text: spec.playersMode === "none" ? "No players - monsters only." : "No characters yet - type a name below." });
    plan.players.forEach((p, i) => {
      const li = ul.createEl("li");
      this.mini(li, p.image, p.name, "pc");
      if (p.link) {
        const a = li.createEl("a", { cls: "internal-link", text: p.name });
        a.setAttr("data-href", p.link);
        a.onclick = (e) => { e.preventDefault(); this.app.workspace.openLinkText(p.link, this.ctx.sourcePath, e.ctrlKey || e.metaKey); };
      } else li.createSpan({ text: p.name });
      // name · HP · AC · class + level (right)
      const pst = li.createSpan({ cls: "ri-enc-stats is-first" });
      this.stat(pst, "hp", "heart", p.hp !== undefined ? `${p.hp}/${p.maxHp ?? p.hp}` : "", "Hit points (from the character sheet)");
      if (p.sp) this.stat(pst, "ac", "shield", `${p.sp.head}/${p.sp.body}`, "Stopping Power head / body");
      else this.stat(pst, "ac", "shield", p.ac, "Armor class (from the character sheet)");
      const who = [p.cls, p.level ? (p.cls ? String(p.level) : `Level ${p.level}`) : null].filter(Boolean).join(" ");
      const whoEl = pst.createSpan({ cls: "ri-enc-stat is-who", text: who });
      if (p.cls) whoEl.title = `${p.cls}, level ${p.level ?? "?"}`;
      const del = li.createEl("button", { cls: "ri-del" });
      setIcon(del, "x");
      del.setAttr("aria-label", `Remove ${p.name}`);

      del.onclick = (e) => {
        e.preventDefault();
        const list = asList();
        list.splice(i, 1);
        spec.playersMode = "list";
        spec.players = list;
        save();
      };
    });
    const padd = psec.createDiv({ cls: "ri-add" });
    const pinput = padd.createEl("input", { type: "text", cls: "ri-add-input", attr: { placeholder: "Add character… (type a name)" } });
    const addPlayer = (text) => {
      const parsed = parseCombatantLine(text)[0];
      if (!parsed) return;
      const list = spec.playersMode === "none" ? [] : asList();
      const key = (parsed.link || parsed.name).toLowerCase();
      if (!list.some((p) => (p.link || p.name).toLowerCase() === key)) {
        list.push(parsed.link ? { name: parsed.name, link: parsed.link, isLink: true } : { name: parsed.name, isLink: false });
      }
      spec.playersMode = "list";
      spec.players = list;
      pinput.value = "";
      this.plugin.lastCardEdit = { ...(this.plugin.lastCardEdit || {}), field: "players" };
      save();
    };
    if (typeof obsidian.AbstractInputSuggest === "function") new CombatantSuggest(this.plugin, pinput, addPlayer, "pc");
    else pinput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addPlayer(`${pinput.value.trim()} player`); } });

    // ---- creatures with - / + ----
    const csec = cols.createDiv({ cls: "ri-enc-section ri-enc-creatures" });
    const chead = csec.createDiv({ cls: "ri-enc-section-head" });
    chead.createEl("h4", { text: "Creatures" });
    const rollLbl = chead.createEl("label", { cls: "ri-enc-rollhp" });
    if (!this.plugin.sys.rollHp) rollLbl.addClass("ri-hidden");
    const rollCb = rollLbl.createEl("input", { type: "checkbox" });
    rollCb.checked = !!spec.rollHP;
    rollLbl.createSpan({ text: "Roll for HP" });
    rollLbl.title = "On: each creature's HP is rolled from its hit dice when you press Roll Initiative. Off: the statblock's average HP.";
    rollCb.onchange = () => { spec.rollHP = rollCb.checked; save(); };
    const cul = csec.createEl("ul", { cls: "ri-enc-list" });
    (this.alignLists = this.alignLists || []).push(cul);
    if (!plan.creatures.length) cul.createEl("li", { cls: "ri-empty", text: "No creatures yet - add some below." });
    plan.creatures.forEach((c, i) => {
      const li = cul.createEl("li");
      const stepper = li.createDiv({ cls: "ri-enc-stepper" });
      const minus = stepper.createEl("button", { cls: "ri-enc-step", text: "−" });
      minus.setAttr("aria-label", `One less ${c.name}`);
      stepper.createSpan({ cls: "ri-enc-count", text: c.countDice || String(c.count) });
      const plus = stepper.createEl("button", { cls: "ri-enc-step", text: "+" });
      plus.setAttr("aria-label", `One more ${c.name}`);
      const sc = spec.creatures[i];
      minus.onclick = (e) => {
        e.preventDefault();
        if (sc.countDice) { delete sc.countDice; sc.count = 1; }
        else if (sc.count <= 1) spec.creatures.splice(i, 1);
        else sc.count -= 1;
        save();
      };
      plus.onclick = (e) => {
        e.preventDefault();
        if (sc.countDice) { delete sc.countDice; sc.count = 1; }
        sc.count = Math.min(50, (sc.count || 0) + 1);
        save();
      };
      this.mini(li, c.stats.image, c.name, c.disp === "ally" ? "ally" : c.disp === "neutral" ? "neutral" : "enemy");
      const a = li.createEl("a", { cls: "ri-statblock-link", text: c.name });
      a.onclick = (e) => {
        e.preventDefault();
        if ((e.ctrlKey || e.metaKey) && c.link) this.app.workspace.openLinkText(c.link, this.ctx.sourcePath, true);
        else this.plugin.showStatblockFor({ file: c.file, bestiaryName: c.file ? null : c.name, name: c.name, sourcePath: this.ctx.sourcePath });
      };
      if (c.hidden) setIcon(a.createSpan({ cls: "ri-tag is-icon ri-enc-hidden" }), "eye-off");
      // ally / neutral is shown by the token's rim colour (keeps rows compact)
      a.title = c.disp === "ally" ? `${c.name} (ally)` : c.disp === "neutral" ? `${c.name} (neutral)` : c.name;
      if ((c.count || 0) > 1 || c.countDice) {
        // armies / minions: one row per group with a shared HP pool
        const n = c.count || 2;
        const size = this.plugin.groupingOf(c, n);
        const g = li.createEl("button", { cls: `ri-enc-group${size ? " is-on" : ""}` });
        setIcon(g.createSpan({ cls: "ri-enc-group-icon" }), "users");
        if (size && size < n) { g.addClass("has-size"); g.createSpan({ cls: "ri-enc-group-size", text: String(size) }); }
        const chunks = size ? groupChunks(n, size) : [];
        const what = !size ? "one by one" : chunks.length === 1 ? `one group of ${n}` : `${chunks.length} groups of ${size}${chunks[chunks.length - 1] !== size ? ` (last ${chunks[chunks.length - 1]})` : ""}`;
        g.setAttr("aria-label", `${c.name}: ${what}`);
        g.title = `${c.name}: ${what}. Click to change.`;
        g.onclick = (e) => {
          e.preventDefault();
          const set = (v) => { sc.group = v; save(); };
          const menu = new Menu();
          menu.addItem((i) => i.setTitle("One by one (a row each)").setIcon("user").setChecked(!size).onClick(() => set(false)));
          menu.addItem((i) => i.setTitle(`One group of ${n}`).setIcon("users").setChecked(size === n).onClick(() => set(true)));
          const sizes = [5, 10, 20, 25, 50].filter((x) => x < n && x >= 2);
          for (const x of sizes) {
            const k = groupChunks(n, x).length;
            menu.addItem((i) => i.setTitle(`Groups of ${x} (${k} groups)`).setIcon("layout-grid").setChecked(size === x && x < n).onClick(() => set(x)));
          }
          menu.addItem((i) => i.setTitle("Groups of… (custom size)").setIcon("pencil").onClick(() => {
            new TextPromptModal(this.app, `${c.name}: creatures per group`, size && size < n ? String(size) : "", (v) => {
              const x = parseInt(v, 10);
              if (Number.isFinite(x) && x >= 1) set(x >= n ? true : x);
            }).open();
          }));
          menu.showAtMouseEvent(e);
        };
      }
      // HP / AC straight from the statblock (typed numbers only for
      // creatures that have no statblock) + CR, in fixed-width columns.
      const meta = li.createSpan({ cls: "ri-enc-stats is-first" });
      const hp = c.stats.hp ?? c.hp;
      const ac = c.stats.ac ?? c.ac;
      if (spec.rollHP && c.stats.hitDice) {
        this.stat(meta, "hp", "dices", c.stats.hitDice.replace(/\s+/g, ""), `HP rolled from ${c.stats.hitDice} for each creature (average ${hp ?? "?"})`).addClass("is-rolled");
      } else {
        this.stat(meta, "hp", "heart", hp, c.stats.hitDice ? `Hit points ${hp} (${c.stats.hitDice})` : `Hit points ${hp}`);
      }
      if (c.stats.sp) this.stat(meta, "ac", "shield", `${c.stats.sp.head}/${c.stats.sp.body}`, "Stopping Power head / body");
      else this.stat(meta, "ac", "shield", ac, c.stats.acText ? `Armor class ${c.stats.acText}` : `Armor class ${ac}`);
      const cr = meta.createSpan({ cls: "ri-enc-stat is-cr" });
      if (c.stats.cr !== undefined) cr.createSpan({ cls: "ri-enc-cr", text: `CR ${c.stats.cr}` });
      else if (c.stats.threat) cr.createSpan({ cls: "ri-enc-cr", text: c.stats.threat });
    });

    for (const l of this.alignLists) alignCardColumns(l);

    // add box (same autocomplete as the tracker)
    const add = csec.createDiv({ cls: "ri-add" });
    const input = add.createEl("input", { type: "text", cls: "ri-add-input", attr: { placeholder: this.plugin.sys.id === "cpred" ? "Add enemy… (3 gang = 3 gangers)" : "Add creature… (3 gob = 3 goblins)" } });
    const addText = (text) => {
      const parsed = parseCombatantLine(text);
      if (!parsed.length) return;
      const first = parsed[0];
      if (first.player) {
        // a character typed here goes into the player list
        spec.playersMode = "list";
        if (!spec.players.length) spec.players = plan.players.map((p) => (p.link ? { name: p.name, link: p.link, isLink: true } : { name: p.name, isLink: false }));
        spec.players.push(first.link ? { name: first.name, link: first.link, isLink: true } : { name: first.name, isLink: false });
      } else {
        const name = first.name.replace(/\s+\d+$/, "");
        const entry = first.link ? { name: linkBasename(first.link), link: first.link, isLink: true } : { name, isLink: false };
        entry.count = parsed.length;
        for (const k of ["hp", "ac", "mod", "xp"]) if (first[k] !== undefined) entry[k] = first[k];
        if (first.hidden) entry.hidden = true;
        if (first.disp) entry.disp = first.disp;
        const same = spec.creatures.find((x) => (x.link || x.name) === (entry.link || entry.name) && !x.hp && !entry.hp);
        if (same) same.count = Math.min(50, (same.count || 1) + entry.count);
        else spec.creatures.push(entry);
      }
      input.value = "";
      this.plugin.lastCardEdit = { ...(this.plugin.lastCardEdit || {}), field: "creatures" };
      save();
    };
    if (typeof obsidian.AbstractInputSuggest === "function") new CombatantSuggest(this.plugin, input, addText, "creature");
    else input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addText(input.value.trim()); } });
    const le = this.plugin.lastCardEdit;
    const info = this.ctx.getSectionInfo && this.ctx.getSectionInfo(this.containerEl);
    if (le && info && le.path === this.ctx.sourcePath && le.line === info.lineStart && Date.now() - le.at < 4000) {
      setTimeout(() => (le.field === "players" ? pinput : input).focus(), 30);
    }

    // ---- start ----
    const start = el.createDiv({ cls: "ri-enc-start" });
    const btn = start.createEl("button", { cls: "ri-btn ri-roll ri-enc-roll" });
    setIcon(btn.createSpan({ cls: "ri-btn-icon" }), "dices");
    btn.createSpan({ text: "Roll Initiative" });
    if (!plan.creatures.length && !plan.players.length) btn.disabled = true;
    btn.onclick = (e) => {
      e.preventDefault();
      this.plugin.startEncounter(spec, this.ctx.sourcePath);
    };
    // another initiative is running: start this one next to it
    const along = start.createEl("button", { cls: "ri-btn ri-enc-along" });
    setIcon(along.createSpan({ cls: "ri-btn-icon" }), "copy-plus");
    along.createSpan({ text: "Run alongside" });
    along.setAttr("aria-label", "Start this initiative next to the one that's running. They share one turn order.");
    along.disabled = btn.disabled;
    along.onclick = (e) => {
      e.preventDefault();
      this.plugin.startEncounter(spec, this.ctx.sourcePath, "alongside");
    };
    const showAlong = () => this.plugin.anyRunning().then((v) => along.toggleClass("ri-hidden", !v)).catch(() => {});
    along.addClass("ri-hidden");
    showAlong();
    if (!this._alongWatch) {
      this._alongWatch = [];
      let t = null;
      const later = () => { if (t) clearTimeout(t); t = setTimeout(() => { t = null; for (const f of this._alongWatch) f(); }, 300); };
      this.registerEvent(this.app.workspace.on("roll-initiative:change", later));
      this.registerEvent(this.app.workspace.on("roll-initiative:active-changed", later));
    }
    this._alongWatch.push(showAlong);
  }
}

// ---------------------------------------------------------------------------
// New combat wizard (left ribbon): encounter note or initiative text
// ---------------------------------------------------------------------------

const WIZARD_KINDS = {
  encounter: {
    title: "Combat encounter",
    icon: "swords",
    desc: "A full encounter note in your encounters folder. It shows the whole initiative order: every player and creature on its own row, with HP, conditions and turns. Use it for a fight you're about to run.",
    button: "Create encounter note",
  },
  initiative: {
    title: "Initiative tracker",
    icon: "dices",
    desc: "A compact, prepared encounter (players and creatures) with a Roll Initiative button, as text you paste into any note: your adventure, a location, a session plan. Press the button when the fight starts.",
    button: "Create initiative text",
  },
};

class CombatWizardModal extends Modal {
  /** opts: { players: [note paths], returnText: bool, onDone(result | null) } */
  constructor(plugin, kind = null, opts = {}) {
    super(plugin.app);
    this.plugin = plugin;
    this.kind = kind;
    this.opts = opts || {};
    this.done = false;
    const first = plugin.partyGroupNames()[0];
    this.spec = { name: "", party: first || "", playersMode: first ? "party" : "none", players: [], creatures: [], rollHP: false };
    const pre = Array.isArray(this.opts.players) ? this.opts.players.filter((x) => typeof x === "string" && x.trim()) : [];
    if (pre.length) {
      const mc = plugin.app.metadataCache;
      this.spec.playersMode = "list";
      this.spec.party = "";
      this.spec.players = pre.map((raw) => {
        const p = raw.replace(/^\[\[|\]\]$/g, "").split("|")[0];
        const f = plugin.app.vault.getAbstractFileByPath(p) || plugin.app.vault.getAbstractFileByPath(`${p}.md`) || mc.getFirstLinkpathDest(p.replace(/\.md$/, ""), "");
        if (f instanceof TFile) return { name: f.basename, link: mc.fileToLinktext(f, "", true), isLink: true };
        return { name: linkBasename(p), link: p.replace(/\.md$/, ""), isLink: true };
      });
    }
  }
  onOpen() {
    this.modalEl.addClass("ri-wizard-modal");
    this.draw();
  }
  onClose() {
    this.contentEl.empty();
    if (!this.done && this.opts.onDone) { this.done = true; this.opts.onDone(null); }
  }
  /** Report what was created (api.newCombat + the roll-initiative:created event). */
  created(result) {
    this.app.workspace.trigger("roll-initiative:created", result);
    if (!this.done && this.opts.onDone) { this.done = true; this.opts.onDone(result); }
  }

  drawChoice(el) {
    this.titleEl.setText("New combat");
    el.createEl("p", { cls: "ri-wiz-lead", text: "What do you want to prepare?" });
    const opts = el.createDiv({ cls: "ri-wiz-options" });
    for (const [key, k] of Object.entries(WIZARD_KINDS)) {
      const b = opts.createEl("button", { cls: `ri-wiz-option is-${key}` });
      setIcon(b.createDiv({ cls: "ri-wiz-option-icon" }), k.icon);
      const t = b.createDiv({ cls: "ri-wiz-option-text" });
      t.createDiv({ cls: "ri-wiz-option-title", text: k.title });
      t.createDiv({ cls: "ri-wiz-option-desc", text: k.desc });
      b.onclick = (e) => { e.preventDefault(); this.kind = key; this.draw(); };
    }
    const foot = el.createDiv({ cls: "ri-wiz-foot" });
    const side = foot.createEl("button", { cls: "ri-wiz-link", text: "Open the initiative sidebar instead" });
    side.onclick = (e) => { e.preventDefault(); this.close(); this.plugin.revealView(); };
  }

  drawSetup(el) {
    const k = WIZARD_KINDS[this.kind];
    const spec = this.spec;
    this.titleEl.setText(k.title);
    el.createEl("p", { cls: "ri-wiz-lead", text: k.desc });

    // name
    const nameRow = el.createDiv({ cls: "ri-wiz-row" });
    nameRow.createEl("label", { cls: "ri-wiz-label", text: "Name" });
    const name = nameRow.createEl("input", { type: "text", cls: "ri-wiz-name", attr: { placeholder: "Ambush at the old mill" } });
    name.value = spec.name;
    name.addEventListener("input", () => { spec.name = name.value.trim(); });

    // players
    const pRow = el.createDiv({ cls: "ri-wiz-row" });
    pRow.createEl("label", { cls: "ri-wiz-label", text: "Players" });
    const pBox = pRow.createDiv({ cls: "ri-wiz-field" });
    const sel = pBox.createEl("select", { cls: "dropdown" });
    for (const g of this.plugin.partyGroupNames()) sel.createEl("option", { text: g, value: `party:${g}` });
    sel.createEl("option", { text: "Choose characters…", value: "list" });
    sel.createEl("option", { text: "No players", value: "none" });
    sel.value = spec.playersMode === "party" ? `party:${spec.party}` : spec.playersMode === "list" ? "list" : "none";
    sel.onchange = () => {
      const v = sel.value;
      if (v.startsWith("party:")) { spec.playersMode = "party"; spec.party = v.slice(6); }
      else { spec.playersMode = v; spec.party = ""; }
      this.draw();
    };
    if (spec.playersMode === "list") {
      const chips = pBox.createDiv({ cls: "ri-wiz-chips" });
      spec.players.forEach((p, i) => {
        const chip = chips.createSpan({ cls: "ri-wiz-chip", text: p.name });
        const x = chip.createEl("button", { cls: "ri-wiz-chip-x", text: "×" });
        x.setAttr("aria-label", `Remove ${p.name}`);
        x.onclick = (e) => { e.preventDefault(); spec.players.splice(i, 1); this.draw(); };
      });
      const pin = pBox.createEl("input", { type: "text", cls: "ri-wiz-add", attr: { placeholder: "Add character… (type a name)" } });
      const addP = (text) => { if (specAddText(spec, /\bplayer\b|\bpc\b/i.test(text) ? text : `${text} player`)) this.draw(true); };
      if (typeof obsidian.AbstractInputSuggest === "function") new CombatantSuggest(this.plugin, pin, addP, "pc");
      else pin.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addP(pin.value.trim()); } });
    }

    // creatures
    const cRow = el.createDiv({ cls: "ri-wiz-row is-creatures" });
    cRow.createEl("label", { cls: "ri-wiz-label", text: this.plugin.sys.id === "cpred" ? "Enemies" : "Creatures" });
    const cBox = cRow.createDiv({ cls: "ri-wiz-field" });
    const list = cBox.createDiv({ cls: "ri-wiz-list" });
    if (!spec.creatures.length) list.createDiv({ cls: "ri-wiz-empty", text: "Nothing yet - type below. 3 gob = 3 goblins, 40 gob group = an army." });
    spec.creatures.forEach((c, i) => {
      const row = list.createDiv({ cls: "ri-wiz-crow" });
      const minus = row.createEl("button", { cls: "ri-wiz-step", text: "−" });
      row.createSpan({ cls: "ri-wiz-count", text: String(c.count || 1) });
      const plus = row.createEl("button", { cls: "ri-wiz-step", text: "+" });
      minus.setAttr("aria-label", `One less ${c.name}`);
      plus.setAttr("aria-label", `One more ${c.name}`);
      minus.onclick = (e) => { e.preventDefault(); if ((c.count || 1) <= 1) spec.creatures.splice(i, 1); else c.count -= 1; this.draw(); };
      plus.onclick = (e) => { e.preventDefault(); c.count = Math.min(999, (c.count || 1) + 1); this.draw(); };
      row.createSpan({ cls: "ri-wiz-cname", text: c.name });
      if ((c.count || 1) > 1) {
        // armies: one by one, one group, or groups of N
        const n = c.count;
        const size = this.plugin.groupingOf(c, n);
        const gs = row.createEl("select", { cls: "dropdown ri-wiz-group" });
        gs.setAttr("aria-label", `How to run ${c.name}`);
        gs.createEl("option", { text: "One by one", value: "single" });
        gs.createEl("option", { text: `One group of ${n}`, value: "all" });
        for (const x of [5, 10, 20, 25, 50].filter((v) => v < n && v >= 2)) gs.createEl("option", { text: `Groups of ${x} (${groupChunks(n, x).length})`, value: String(x) });
        if (size && size < n && ![5, 10, 20, 25, 50].includes(size)) gs.createEl("option", { text: `Groups of ${size} (${groupChunks(n, size).length})`, value: String(size) });
        gs.value = !size ? "single" : size >= n ? "all" : String(size);
        gs.onchange = () => {
          const v = gs.value;
          c.group = v === "single" ? false : v === "all" ? true : parseInt(v, 10);
          this.draw();
        };
      }
      const x = row.createEl("button", { cls: "ri-wiz-x", text: "×" });
      x.setAttr("aria-label", `Remove ${c.name}`);
      x.onclick = (e) => { e.preventDefault(); spec.creatures.splice(i, 1); this.draw(); };
    });
    const cin = cBox.createEl("input", { type: "text", cls: "ri-wiz-add", attr: { placeholder: this.plugin.sys.id === "cpred" ? "Add enemy… (3 gang = 3 gangers)" : "Add creature… (3 gob = 3 goblins · 40 gob group)" } });
    const addC = (text) => { if (specAddText(spec, text)) this.draw(true); };
    if (typeof obsidian.AbstractInputSuggest === "function") new CombatantSuggest(this.plugin, cin, addC, "creature");
    else cin.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addC(cin.value.trim()); } });
    if (this.refocus) { setTimeout(() => cin.focus(), 10); this.refocus = false; }

    // options + difficulty
    const opt = el.createDiv({ cls: "ri-wiz-opts" });
    if (this.plugin.sys.rollHp) {
      const lbl = opt.createEl("label", { cls: "ri-wiz-check" });
      const cb = lbl.createEl("input", { type: "checkbox" });
      cb.checked = !!spec.rollHP;
      lbl.createSpan({ text: "Roll for HP" });
      cb.onchange = () => { spec.rollHP = cb.checked; };
    }
    const diff = opt.createSpan({ cls: "ri-wiz-diff" });
    this.updateDifficulty(diff);

    // buttons
    const foot = el.createDiv({ cls: "ri-wiz-foot" });
    const back = foot.createEl("button", { text: "‹ Back" });
    back.onclick = (e) => { e.preventDefault(); this.kind = null; this.draw(); };
    const go = foot.createEl("button", { cls: "mod-cta", text: k.button });
    go.onclick = async (e) => {
      e.preventDefault();
      go.disabled = true;
      try { await this.finish(); } finally { go.disabled = false; }
    };
  }

  async updateDifficulty(span) {
    if (!this.plugin.sys.difficulty || !this.spec.creatures.length) return;
    try {
      const plan = await this.plugin.resolveEncounter(this.spec, "");
      const w = difficultyWord(plan.difficulty);
      if (w) { span.setText(`${w} encounter`); span.addClass(`is-${String(plan.difficulty.label).toLowerCase().replace(/\s+/g, "-")}`); }
    } catch (e) { /* no difficulty */ }
  }

  draw(refocus = false) {
    if (refocus) this.refocus = true;
    const el = this.contentEl;
    el.empty();
    el.addClass("ri-wizard");
    if (!this.kind) this.drawChoice(el);
    else this.drawSetup(el);
  }

  async finish() {
    const spec = this.spec;
    if (!spec.creatures.length && spec.playersMode === "none") { new Notice("Add some creatures first."); return; }
    if (this.kind === "encounter") {
      const title = spec.name || `Encounter ${new Date().toISOString().slice(0, 10)}`;
      const id = randomId();
      const body = await this.plugin.encounterNoteBody({ ...spec, name: title }, "", id);
      const file = await this.plugin.newEncounterNote(title, body);
      this.created({ kind: "encounter", path: file.path, id, name: title });
      this.close();
      new Notice(`Encounter note created: ${file.path}`);
    } else {
      const text = this.plugin.initiativeCardText(spec);
      this.created({ kind: "initiative", text, name: spec.name || "" });
      this.close();
      if (!this.opts.returnText) new CopyTextModal(this.app, "Initiative tracker", "Copy this into the note where the fight happens. It shows as a prepared encounter with a Roll Initiative button.", text).open();
    }
  }
}

/** Shows prepared text with a "Copy and Close" button. */
class CopyTextModal extends Modal {
  constructor(app, title, hint, text) {
    super(app);
    this.titleText = title;
    this.hint = hint;
    this.text = text;
  }
  onOpen() {
    this.titleEl.setText(this.titleText);
    this.modalEl.addClass("ri-wizard-modal");
    const el = this.contentEl;
    el.addClass("ri-wizard");
    el.createEl("p", { cls: "ri-wiz-lead", text: this.hint });
    const ta = el.createEl("textarea", { cls: "ri-wiz-code" });
    ta.value = this.text;
    ta.readOnly = true;
    ta.rows = Math.min(16, this.text.split("\n").length + 1);
    const foot = el.createDiv({ cls: "ri-wiz-foot" });
    const cancel = foot.createEl("button", { text: "Close" });
    cancel.onclick = () => this.close();
    const copy = foot.createEl("button", { cls: "mod-cta", text: "Copy and Close" });
    copy.onclick = async () => {
      let ok = false;
      try { await navigator.clipboard.writeText(this.text); ok = true; } catch (e) {
        try { ta.select(); ok = document.execCommand("copy"); } catch (e2) { ok = false; }
      }
      new Notice(ok ? "Copied - paste it into your note." : "Couldn't copy - select the text and copy it yourself.");
      if (ok) this.close();
    };
    setTimeout(() => { ta.focus(); ta.select(); }, 10);
  }
  onClose() { this.contentEl.empty(); }
}

// ---------------------------------------------------------------------------
// Player screen (TTRPG Tools - Player Screen): a live, read-only view of the
// running fight without HP numbers or AC.
// ---------------------------------------------------------------------------

const PLAYER_BLOCK = "roll-initiative-players";
/** roll-initiative:change payload when no fight is active. */
const EMPTY_STATE = () => ({ sourcePath: null, id: null, name: "", round: 0, running: false, ended: false, current: null, next: null, combatants: [], cleared: true });
const SCREEN_PLUGIN_ID = "ttrpg-tools-screen";

/** Draw the players' view of a session into `el`. Pure DOM, no controls. */
function renderPlayerView(el, plugin, session) {
  el.empty();
  const root = el.createDiv({ cls: "ri ri-player-view" });
  if (!session) {
    root.createDiv({ cls: "ri-empty", text: "No fight is running." });
    return root;
  }
  const enc = session.enc;
  if (session.isRunning()) root.addClass("ri-live");
  if (enc.ended) root.addClass("ri-ended");
  const head = root.createDiv({ cls: "ri-head" });
  const left = head.createDiv({ cls: "ri-head-left" });
  const round = left.createDiv({ cls: "ri-round" });
  if (enc.ended) {
    round.createSpan({ cls: "ri-round-label", text: "Ended" });
    round.createSpan({ cls: "ri-round-num", text: String(enc.round) });
  } else if (enc.round > 0) {
    round.createSpan({ cls: "ri-round-label", text: "Round" });
    round.createSpan({ cls: "ri-round-num", text: String(enc.round) });
  } else {
    round.createSpan({ cls: "ri-round-label", text: "Ready" });
  }
  const info = left.createDiv({ cls: "ri-info" });
  if (enc.name) info.createSpan({ cls: "ri-enc-name", text: enc.name });

  const ui = { app: plugin.app, session };
  const numbers = EncounterUI.prototype.tokenNumbers.call(ui);
  const bars = plugin.settings.playerScreenBars || "all";
  const concOn = plugin.concentrationOn();
  // Concentration is silent in the fiction: by default players only see their own
  const concVisible = (c) => c.player || !!plugin.settings.playerScreenMonsterConc;
  if (concOn) {
    const who = enc.combatants.filter((c) => !c.hidden && concVisible(c) && concentrationCond(session.stat(c).conditions));
    if (who.length) {
      const strip = root.createDiv({ cls: "ri-conc-strip" });
      setIcon(strip.createSpan({ cls: "ri-conc-icon" }), "sparkles");
      strip.createSpan({ cls: "ri-conc-label", text: "Concentrating" });
      for (const c of who) strip.createSpan({ cls: "ri-conc-name", text: c.name });
    }
  }
  const list = root.createDiv({ cls: "ri-list" });
  let shown = 0;
  for (const c of enc.combatants) {
    if (c.hidden) continue;
    shown++;
    const s = session.stat(c);
    const row = list.createDiv({ cls: "ri-row" });
    if (c.current) row.addClass("is-current");
    if (c.player) row.addClass("is-player");
    row.addClass(`is-${session.disp(c)}`);
    if (c.off) row.addClass("is-off");
    if (s.dead || session.isDown(c)) row.addClass("is-down");

    // token (no menu on the player screen)
    const tok = row.createDiv({ cls: `ri-token is-${session.colour(c)}` });
    if (session.isCharmed(c)) tok.addClass("is-charmed");
    const face = tok.createDiv({ cls: "ri-token-face" });
    const initials = () => {
      face.empty();
      face.addClass("is-initials");
      face.setText(c.name.replace(/\s+\d+$/, "").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase());
    };
    const src = EncounterUI.prototype.imageSrc.call(ui, s.image);
    if (src) {
      const img = face.createEl("img");
      img.src = src;
      img.alt = "";
      img.onerror = initials;
    } else initials();
    if (numbers.get(c) !== undefined) tok.createSpan({ cls: "ri-token-num", text: String(numbers.get(c)) });

    row.createDiv({ cls: "ri-init", text: plugin.initLabel(c.init) });

    const main = row.createDiv({ cls: "ri-main" });
    const top = main.createDiv({ cls: "ri-top" });
    top.createSpan({ cls: "ri-name", text: c.name });
    if (c.player) top.createSpan({ cls: "ri-tag is-live", text: "PC" });
    const disp = session.disp(c);
    if (c.player && disp === "enemy") top.createSpan({ cls: "ri-tag is-enemy", text: "ENEMY" });
    if (disp === "ally") top.createSpan({ cls: "ri-tag is-ally", text: "ALLY" });
    else if (disp === "neutral") top.createSpan({ cls: "ri-tag is-neutral", text: "NEUTRAL" });
    if (s.group) {
      const g = top.createSpan({ cls: "ri-tag is-group" });
      setIcon(g.createSpan({ cls: "ri-tag-icon" }), "users");
      g.createSpan({ text: `${s.alive}/${s.group}` });
      const fl = plugin.casualtyFor(session, c);
      if (fl) {
        g.addClass(fl.delta < 0 ? "is-hit" : "is-healed");
        g.createSpan({ cls: `ri-casualty ${fl.delta < 0 ? "is-loss" : "is-gain"}`, text: fl.delta < 0 ? `−${-fl.delta}` : `+${fl.delta}` });
      }
    }

    const showBar = bars === "all" || (bars === "players" && c.player);
    if (showBar && s.hp !== undefined) {
      const max = Math.max(1, s.maxHp ?? s.hp);
      const ratio = Math.max(0, Math.min(1, s.hp / max));
      const bar = main.createDiv({ cls: "ri-bar" });
      const fill = bar.createDiv({ cls: "ri-bar-fill" });
      setCssVars(fill, { "--ri-pct": `${Math.round(ratio * 100)}%` });
      fill.addClass(hpBand(s.hp, max));
    }

    // death saves (read-only)
    if (s.live && s.system !== "cpred" && s.hp <= 0 && !s.dead && s.deathSaves) {
      const ds = main.createDiv({ cls: "ri-ds" });
      for (const kind of ["success", "fail"]) {
        const grp = ds.createDiv({ cls: `ri-ds-group is-${kind}` });
        grp.createSpan({ cls: "ri-ds-label", text: kind === "success" ? "Saves" : "Fails" });
        [0, 1, 2].forEach((i) => grp.createSpan({ cls: `ri-ds-pip${s.deathSaves[kind][i] ? " is-on" : ""}` }));
      }
    }

    const conds = main.createDiv({ cls: "ri-conds" });
    if (s.dead && !(s.conditions || []).some((x) => x.name === "Dead")) conds.createSpan({ cls: "ri-cond is-dead", text: "Dead" });
    if (s.exhaustion) conds.createSpan({ cls: "ri-cond is-exhaustion", text: `Exhaustion ${s.exhaustion}` });
    const cc = concentrationCond(s.conditions);
    if (cc && concOn && concVisible(c)) top.createSpan({ cls: "ri-tag is-conc", text: "Concentrating" });
    for (const cond of s.conditions || []) {
      if (cond === cc && (concOn || !concVisible(c))) continue; // badge instead, or a monster's (hidden)
      conds.createSpan({ cls: "ri-cond", text: cond.dur !== undefined ? `${cond.name} ${cond.dur}` : cond.name });
    }
  }
  if (!shown) list.createDiv({ cls: "ri-empty", text: "Waiting for the fight to start…" });
  return root;
}

/** The block the player screen renders: follows the running fight live. */
class PlayerScreenChild extends MarkdownRenderChild {
  constructor(plugin, el) {
    super(el);
    this.plugin = plugin;
    this.timer = null;
  }
  onload() {
    this.refresh();
    const later = () => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => { this.timer = null; this.refresh(); }, 80);
    };
    const ws = this.plugin.app.workspace;
    this.registerEvent(ws.on("roll-initiative:change", later));
    this.registerEvent(ws.on("roll-initiative:sheet-written", later));
    this.registerEvent(ws.on("dnd-sheet:main-file-changed", later));
    this.registerEvent(ws.on("dnd-sheet:conditions-changed", later));
    this.registerEvent(ws.on("cpr-sheet:refresh", later));
    this.registerEvent(this.plugin.app.metadataCache.on("changed", (file) => {
      const s = this.session;
      if (s && s.watchedPaths().has(file.path)) later();
    }));
  }
  onunload() { if (this.timer) clearTimeout(this.timer); }
  async refresh() {
    try {
      this.session = await this.plugin.playerScreenSession();
      if (this.session) this.session.refreshSheets();
      renderPlayerView(this.containerEl, this.plugin, this.session);
    } catch (e) {
      console.error("Roll for Initiative: player screen", e);
    }
  }
}

// ---------------------------------------------------------------------------
// Rolled damage / healing -> "Who takes the damage?" (GM screen dice tray,
// character sheet buttons and Fantasy Statblocks via Dice Roller)
// ---------------------------------------------------------------------------

const GMS_ID = "game-master-screen";

/** Who rolled what, read from around a clicked Dice Roller button (the
 *  character sheet's Actions/Spells rows or a Fantasy Statblocks action).
 *  Same rules as the Game Master Interactive Screen, for when it isn't installed. */
function diceRollContext(el, noteOf) {
  const clean = (x) => String(x || "").replace(/\s+/g, " ").replace(/[.:]\s*$/, "").trim();
  const ctx = { who: null, whoPath: null, action: null, kind: null, damageType: null };
  const formula = String((el.getAttribute && el.getAttribute("data-dice")) || el.textContent || "").toLowerCase();
  const isD20 = /(^|[^\d])1?d20/.test(formula);
  const cell = el.closest && el.closest(".dice-roll-cell");
  if (cell) {
    // climb to the whole row (spell rows wrap their cells in .spell-stats-wrap since sheet 1.8)
    let row = cell.parentElement;
    for (let depth = 0; row && depth < 6 && !row.querySelector(".action-name") && !row.matches(".spell-row, .action-row") && row.parentElement; depth++) row = row.parentElement;
    if (row) {
      const cells = Array.from(row.querySelectorAll(".dice-roll-cell"));
      const idx = cells.indexOf(cell);
      const nameEl = row.querySelector(".action-name") || row.querySelector("a.internal-link") || row.firstElementChild;
      if (nameEl && !nameEl.contains(el)) ctx.action = clean(nameEl.textContent).replace(/\s*↑$/, "");
      const own = clean((cell.textContent || "").replace(el.textContent || "", ""));
      if (idx === 0 && isD20) ctx.kind = "attack";
      else {
        const types = Array.from(row.querySelectorAll(".action-stat > b")).map((b) => clean(b.textContent)).filter(Boolean);
        ctx.damageType = own || (types.length ? types[types.length - 1] : null);
        ctx.kind = /heal|léč/i.test(ctx.damageType || "") ? "healing" : isD20 ? "roll" : "damage";
        if (ctx.kind === "healing") ctx.damageType = null;
      }
    }
  }
  const sb = el.closest && el.closest(".statblock");
  if (sb) {
    const nm = sb.querySelector(".name, .statblock-name, .heading h1, h1");
    if (nm) ctx.who = clean(nm.textContent);
    const prop = el.closest(".property, .statblock-item-container, li");
    const pn = prop && prop.querySelector(".property-name, strong, b");
    if (pn && !pn.contains(el)) ctx.action = clean(pn.textContent);
    if (!ctx.kind) {
      let after = "";
      for (let n = el.nextSibling; n && after.length < 60; n = n.nextSibling) after += n.textContent || "";
      const dm = /^\)?\s*([A-Za-zÀ-ž]+)\s+damage/i.exec(after.trim());
      if (isD20) ctx.kind = "attack";
      else if (dm) { ctx.kind = "damage"; ctx.damageType = dm[1]; }
      else if (/hit point|heal/i.test(after)) ctx.kind = "healing";
      else ctx.kind = "damage";
    }
  }
  if (!ctx.who && noteOf) {
    const n = noteOf(el);
    if (n) { ctx.who = n.name; ctx.whoPath = n.path; }
  }
  return ctx;
}

/** Side of a combatant for target ordering: "party" | "enemy" | "neutral". */
function sideOf(session, c) {
  const d = session.disp(c);
  return d === "pc" || d === "ally" ? "party" : d;
}

/** Order the fight's combatants for a damage / heal prompt: the likely
 *  targets first (the other side for damage, the roller's own side for
 *  healing); for damage the attacker and anyone down go last. */
function damageTargets(session, req) {
  const list = session.enc.combatants.filter((c) => !c.off);
  const norm = (s) => String(s || "").trim().toLowerCase();
  let by = null;
  if (req.whoPath) by = list.find((c) => { const r = session.r(c); return r.path === req.whoPath || (r.file && r.file.path === req.whoPath); }) || null;
  if (!by && req.who) {
    const w = norm(req.who);
    by = list.find((c) => c.current && (norm(c.name) === w || norm(c.name.replace(/\s+\d+$/, "")) === w))
      || list.find((c) => norm(c.name) === w || norm(c.name.replace(/\s+\d+$/, "")) === w || (c.link && norm(linkBasename(c.link)) === w)) || null;
  }
  if (!by) by = list.find((c) => c.current) || null;
  const bySide = by ? sideOf(session, by) : null;
  const want = req.heal ? (bySide || "party") : bySide === "party" ? "enemy" : bySide === "enemy" ? "party" : null;
  const order = new Map(list.map((c, i) => [c, i]));
  const score = (c) => {
    let s = 0;
    if (want && sideOf(session, c) !== want) s += 10;
    if (c === by && !req.heal) s += 20; // an attacker rarely hits itself; a healer often heals itself
    if (!req.heal && session.isDown(c)) s += 40;
    return s;
  };
  return { by, targets: list.slice().sort((a, b) => score(a) - score(b) || order.get(a) - order.get(b)) };
}

/** "Who takes the damage?" / "Who takes the heal?" */
class DamageTargetModal extends Modal {
  constructor(plugin, req, onClosed) {
    super(plugin.app);
    this.plugin = plugin;
    this.req = req;
    this.onClosed = onClosed;
    this.amount = req.amount;
    this.multi = false;
    this.picked = new Set();
    this.tokenOf = new Map(); // fighter -> the map token the GM clicked
  }
  onOpen() {
    this.modalEl.addClass("ri-dmg-modal");
    // An open Atlas map: clicking a fighter's token picks it, so the window
    // lets clicks through to the map and moves to the side.
    const atlas = this.plugin.atlas;
    this.unwatch = atlas && atlas.watchSelection ? atlas.watchSelection(this.req.session, (c, tokenId) => {
      if (tokenId) this.tokenOf.set(c, tokenId);
      if (this.multi) {
        if (this.picked.has(c)) this.picked.delete(c); else this.picked.add(c);
        this.draw();
      } else this.apply([c]);
    }) : null;
    if (this.unwatch) this.containerEl.addClass("ri-dmg-passthrough");
    this.draw();
  }
  onClose() {
    if (this.unwatch) { this.unwatch(); this.unwatch = null; }
    this.contentEl.empty();
    if (this.onClosed) { const f = this.onClosed; this.onClosed = null; f(); }
  }
  draw() {
    const { req } = this;
    const session = req.session;
    const el = this.contentEl;
    el.empty();
    el.addClass("ri-dmg");
    this.titleEl.setText(req.heal ? "Who takes the heal?" : "Who takes the damage?");
    const what = [`${req.amount}${req.damageType ? ` ${req.damageType}` : ""} ${req.heal ? "healing" : "damage"}`];
    const from = [req.who, req.action].filter(Boolean).join(" – ");
    if (from) what.push(from);
    if (req.crit) what.push("critical");
    el.createDiv({ cls: `ri-dmg-what ${req.heal ? "is-heal" : "is-damage"}`, text: what.join(" · ") });
    if (this.unwatch) el.createDiv({ cls: "ri-dmg-maphint", text: this.multi ? "…or click their tokens on the map." : "…or click the token on the map." });

    const amt = el.createDiv({ cls: "ri-dmg-amount" });
    amt.createSpan({ cls: "ri-dmg-label", text: req.heal ? "Heal" : "Damage" });
    const inp = amt.createEl("input", { type: "number" });
    inp.value = String(this.amount);
    inp.setAttr("aria-label", "Amount");
    inp.addEventListener("input", () => { const v = parseInt(inp.value, 10); this.amount = Number.isFinite(v) && v >= 0 ? v : 0; });
    if (!req.heal) {
      const half = amt.createEl("button", { text: "½", attr: { "aria-label": "Half (save or resistance)" } });
      half.title = "Half damage (successful save, resistance)";
      half.onclick = (e) => { e.preventDefault(); this.amount = Math.floor(req.amount / 2); inp.value = String(this.amount); };
      const full = amt.createEl("button", { text: "Full" });
      full.onclick = (e) => { e.preventDefault(); this.amount = req.amount; inp.value = String(this.amount); };
    }

    const { by, targets } = damageTargets(session, req);
    const list = el.createDiv({ cls: "ri-dmg-list" });
    if (!targets.length) list.createDiv({ cls: "ri-dmg-empty", text: "Nobody is in the fight." });
    const ui = { app: this.app, session };
    for (const c of targets) {
      const s = session.stat(c);
      const row = list.createEl("button", { cls: `ri-dmg-row is-${session.colour(c)}` });
      if (session.isDown(c)) row.addClass("is-down");
      if (c === by) row.addClass("is-by");
      if (this.multi) {
        const cb = row.createEl("input", { type: "checkbox", cls: "ri-dmg-check" });
        cb.checked = this.picked.has(c);
        cb.tabIndex = -1;
      }
      const tok = row.createDiv({ cls: `ri-token ri-token-mini is-${session.colour(c)}` });
      const face = tok.createDiv({ cls: "ri-token-face" });
      const src = EncounterUI.prototype.imageSrc.call(ui, s.image);
      if (src) { const img = face.createEl("img"); img.src = src; img.alt = ""; }
      else { face.addClass("is-initials"); face.setText(c.name.replace(/\s+\d+$/, "").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase()); }
      const name = row.createSpan({ cls: "ri-dmg-name", text: c.name });
      if (c.player) name.createSpan({ cls: "ri-tag is-live", text: "PC" });
      if (s.group) name.createSpan({ cls: "ri-tag is-group", text: `${s.alive}/${s.group}` });
      if (c.hidden) name.createSpan({ cls: "ri-tag", text: "hidden" });
      if (c === by) name.createSpan({ cls: "ri-dmg-by", text: req.heal ? "healer" : "attacker" });
      row.createSpan({ cls: "ri-dmg-hp", text: s.hp !== undefined ? `${s.hp}/${s.maxHp ?? s.hp}` : "–" });
      row.onclick = async (e) => {
        e.preventDefault();
        if (this.multi) {
          if (this.picked.has(c)) this.picked.delete(c); else this.picked.add(c);
          this.draw();
          return;
        }
        await this.apply([c]);
      };
    }

    const foot = el.createDiv({ cls: "ri-dmg-foot" });
    const several = foot.createEl("button", { cls: "ri-dmg-several", text: this.multi ? "One target" : "Several targets…" });
    several.onclick = (e) => { e.preventDefault(); this.multi = !this.multi; this.picked.clear(); this.draw(); };
    const nobody = foot.createEl("button", { text: "Nobody" });
    nobody.onclick = (e) => { e.preventDefault(); this.close(); };
    if (this.multi) {
      const go = foot.createEl("button", { cls: "mod-cta", text: `Apply to ${this.picked.size || "…"}` });
      go.disabled = !this.picked.size;
      go.onclick = async (e) => { e.preventDefault(); await this.apply([...this.picked]); };
    }
  }
  /** Apply the amount to these combatants (HP, sheets, groups, armor - all as usual). */
  async apply(targets) {
    const { req } = this;
    const amount = this.amount;
    this.close();
    if (!amount || !targets.length) return;
    for (const c of targets) await req.session.changeHp(c, amount, req.heal ? "heal" : "damage", this.tokenOf.get(c));
    const names = targets.map((c) => c.name).join(", ");
    new Notice(`${names}: ${req.heal ? "+" : "−"}${amount} HP${req.damageType && !req.heal ? ` (${req.damageType})` : ""}`);
  }
}

class ConfirmModal extends Modal {
  constructor(app, title, message, buttons) {
    super(app);
    this.titleText = title;
    this.message = message;
    this.buttons = buttons; // [{ text, value, cta, warning }]
    this.result = null;
    this.promise = new Promise((res) => (this.resolve = res));
  }
  onOpen() {
    this.titleEl.setText(this.titleText);
    this.contentEl.createEl("p", { text: this.message });
    const row = new Setting(this.contentEl);
    for (const b of this.buttons) {
      row.addButton((btn) => {
        btn.setButtonText(b.text).onClick(() => { this.result = b.value; this.close(); });
        if (b.cta) btn.setCta();
        if (b.warning) btn.setWarning();
      });
    }
  }
  onClose() {
    this.contentEl.empty();
    this.resolve(this.result);
  }
  ask() {
    this.open();
    return this.promise;
  }
}

// ---------------------------------------------------------------------------
// Atlas VTT link
//  - reads Atlas encounters (atlas-vtt/collections/*/encounters/*.json)
//  - live-syncs the running fight with open Atlas maps: initiative order,
//    current turn, round, HP and conditions go onto the map tokens; HP and
//    conditions changed on the map come back. Atlas has no public API yet, so
//    this talks to an open map's own store (the same one "Connect for Atlas
//    VTT" uses). Everything is wrapped so an Atlas change can't break combat.
// ---------------------------------------------------------------------------

const ATLAS_ID = "atlas-vtt";

const imageBaseName = (p) => {
  const file = String(p || "").split("/").pop().replace(/\.[a-z0-9]+$/i, "");
  return file.replace(/_\d{10,}_[a-z0-9]+$/i, "").replace(/_/g, " ").trim();
};

/** Find the character sheet a token stands for (by name, first name or the
 *  token image's file name). `sheets` = combatantIndex() PC items. */
function matchSheet(sheets, candidates) {
  const norm = (s) => String(s || "").trim().toLowerCase();
  const cands = candidates.map(norm).filter((s) => s && s !== "token");
  for (const c of cands) {
    const hit = sheets.find((s) => norm(s.name) === c || norm(s.file.basename) === c);
    if (hit) return hit;
  }
  for (const c of cands) {
    const first = c.split(/\s+/)[0];
    const hit = sheets.find((s) => norm(s.name).split(/\s+/)[0] === first || norm(s.file.basename).split(/\s+/)[0] === first);
    if (hit) return hit;
  }
  return null;
}

/** Atlas encounter JSON -> roll-encounter spec (pure, testable). */
function atlasEncounterToSpec(json, { sheets, fileFor, isSheetFile, linkFor }) {
  const rec = json.atlasRecord || {};
  const spec = { name: rec.name || "Atlas encounter", party: "", playersMode: "list", players: [], creatures: [], rollHP: false, atlas: { id: rec.id, collection: rec.collection } };
  const seenPlayers = new Set();
  const byKey = new Map();
  for (const t of Array.isArray(json.tokens) ? json.tokens : []) {
    const st = t.state || {};
    const name = st.name || t.name || "";
    const sbPath = t.statblockPath || st.statblockPath || null;
    const file = sbPath ? fileFor(sbPath) : null;
    let sheet = null;
    if (file && isSheetFile(file)) sheet = sheets.find((s) => s.file.path === file.path) || { file, name: file.basename };
    if (!sheet && !file) sheet = matchSheet(sheets, [name, t.name, imageBaseName(st.imagePath || t.imagePath)]);
    if (sheet) {
      if (seenPlayers.has(sheet.file.path)) continue;
      seenPlayers.add(sheet.file.path);
      spec.players.push({ name: sheet.name, link: linkFor(sheet.file), isLink: true });
      continue;
    }
    if (file) {
      const key = file.path;
      if (byKey.has(key)) byKey.get(key).count++;
      else {
        const c = { count: 1, name: file.basename, link: linkFor(file), isLink: true };
        byKey.set(key, c);
        spec.creatures.push(c);
      }
      continue;
    }
    if (!name || name === "Token") continue;
    const base = name.replace(/\s+\d+$/, "");
    const key = "name:" + base.toLowerCase();
    if (byKey.has(key)) byKey.get(key).count++;
    else {
      const c = { count: 1, name: base, isLink: false };
      byKey.set(key, c);
      spec.creatures.push(c);
    }
  }
  return spec;
}

/** Spread a group's HP over its map tokens, changing as little as possible:
 *  damage finishes off the most hurt token first, healing tops up the hurt
 *  ones first, then brings fallen ones back. `cur` = the tokens' HP now. */
function spreadGroupHp(cur, target, each, prefer = -1) {
  const out = cur.map((h) => Math.max(0, Math.min(each, Number.isFinite(h) ? h : each)));
  target = Math.max(0, Math.min(each * out.length, Math.round(target)));
  let diff = target - out.reduce((a, b) => a + b, 0);
  while (diff < 0) {
    // the token the GM picked takes the damage first (while it still stands);
    // otherwise the most hurt token still standing (the last one when they're even)
    let k = -1;
    if (prefer >= 0 && prefer < out.length && out[prefer] > 0) k = prefer;
    else out.forEach((h, i) => { if (h > 0 && (k < 0 || h <= out[k])) k = i; });
    if (k < 0) break;
    const take = Math.min(out[k], -diff);
    out[k] -= take;
    diff += take;
  }
  while (diff > 0) {
    // hurt but standing first, then the fallen, in order
    let k = out.findIndex((h) => h > 0 && h < each);
    if (k < 0) k = out.findIndex((h) => h === 0);
    if (k < 0) break;
    const give = Math.min(each - out[k], diff);
    out[k] += give;
    diff -= give;
  }
  return out;
}

// the soft halo under each fighter's token on the GM's map
const FACTION_COLORS = { pc: "#3b82f6", enemy: "#ef4444", ally: "#22c55e", neutral: "#eab308" };

class AtlasLink {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.views = new Map(); // view -> { unsub, viewId }
    this.maps = new Map(); // `${viewId}|${fightKey}` -> Map(combatantName -> tokenId)
    this.groupMaps = new Map(); // same key -> Map(groupName -> [tokenId, …])
    this.pushed = new Map(); // tokenId -> { hp, max, conds: Set }
    this.pushing = false;
    this.conditionIds = null; // name(lower) -> id
    this.pullTimer = null;
  }

  get root() {
    return (this.plugin.settings.atlasFolder || "atlas-vtt").replace(/\/+$/, "");
  }
  get installed() {
    const p = this.app.plugins && this.app.plugins.plugins;
    return !!(p && p[ATLAS_ID]);
  }

  // ---- encounters (files) ----

  async listEncounters() {
    const out = [];
    const adapter = this.app.vault.adapter;
    const base = `${this.root}/collections`;
    try {
      if (!(await adapter.exists(base))) return out;
      const cols = await adapter.list(base);
      for (const col of cols.folders) {
        const encDir = `${col}/encounters`;
        if (!(await adapter.exists(encDir))) continue;
        const files = await adapter.list(encDir);
        for (const f of files.files.filter((x) => x.endsWith(".json"))) {
          try {
            const json = JSON.parse(await adapter.read(f));
            const rec = json.atlasRecord || {};
            out.push({
              path: f,
              json,
              id: rec.id || f,
              name: rec.name || f.split("/").pop(),
              collection: rec.collection || col.split("/").pop(),
              count: Array.isArray(json.tokens) ? json.tokens.length : 0,
              modifiedAt: rec.modifiedAt || 0,
              difficulty: json.difficulty,
            });
          } catch (e) {
            console.warn("Roll for Initiative: couldn't read Atlas encounter", f, e);
          }
        }
      }
    } catch (e) {
      console.warn("Roll for Initiative: couldn't list Atlas encounters", e);
    }
    return out.sort((a, b) => b.modifiedAt - a.modifiedAt);
  }

  specFromEncounter(enc) {
    const mc = this.app.metadataCache;
    const sheets = this.plugin.combatantIndex().filter((x) => x.pc);
    return atlasEncounterToSpec(enc.json, {
      sheets,
      fileFor: (p) => {
        const f = this.app.vault.getAbstractFileByPath(obsidian.normalizePath ? obsidian.normalizePath(p) : p);
        if (!(f instanceof TFile)) return null;
        // a character token links to the sheet's Atlas.md statblock: use the character note
        return (this.plugin.bridge.sheetOfCompanion && this.plugin.bridge.sheetOfCompanion(f)) || f;
      },
      isSheetFile: (f) => this.plugin.bridge.isSheet((mc.getFileCache(f) || {}).frontmatter, f),
      linkFor: (f) => mc.fileToLinktext(f, "", true),
    });
  }

  pickEncounter(onPick) {
    this.listEncounters().then((list) => {
      if (!list.length) {
        new Notice(this.installed ? "No Atlas encounters found yet - save one in Atlas first." : "Atlas VTT isn't installed.");
        return;
      }
      new AtlasEncounterModal(this.app, list, onPick).open();
    });
  }

  // ---- live sync with open maps ----

  start() {
    const p = this.plugin;
    p.registerInterval(window.setInterval(() => this.tick(), 1500));
    p.registerEvent(this.app.workspace.on("layout-change", () => this.tick()));
    // the bar belongs to its map: hide it while another tab is shown
    p.registerEvent(this.app.workspace.on("active-leaf-change", () => { for (const v of this.views.keys()) this.drawSelBar(v); }));
    p.registerEvent(this.app.workspace.on("resize", () => { for (const v of this.views.keys()) this.placeBar(v); }));
    p.registerEvent(this.app.workspace.on("roll-initiative:change", () => this.tick()));
    // spells and attacks Combat+ for Atlas VTT casts at creatures (no area): watched, read only
    p.registerInterval(window.setInterval(() => { try { this.watchCombatPlus(); } catch (e) { /* not ready */ } }, 300));
    // who attacks: the creature whose statblock button was clicked (window capture runs before Combat+'s
    // own handler; we only look, the click goes on to Combat+ untouched)
    const press = (e) => { try { this.noteCaster(e); } catch (err) { /* not ours */ } };
    window.addEventListener("pointerdown", press, true);
    p.register(() => window.removeEventListener("pointerdown", press, true));
    p.register(() => this.detachAll());
  }

  mapViews() {
    const out = [];
    this.app.workspace.iterateAllLeaves((leaf) => {
      const v = leaf.view;
      const store = v && v.atlasStore;
      if (!store || typeof store.getState !== "function" || typeof store.subscribe !== "function") return;
      try {
        const st = store.getState();
        if (st.remoteView != null || !st.objects || !st.objects.tokens) return;
        out.push(v);
      } catch (e) { /* not ready */ }
    });
    return out;
  }

  detachAll() {
    for (const [, rec] of this.views) { try { rec.unsub(); } catch (e) { /* gone */ } }
    this.views.clear();
    this.removeSelBars();
    this.clearTurnRings();
  }

  // ---- whose turn it is: rings over the map ----
  // Roll for Initiative's own marks, drawn over the map canvas (pointer events
  // pass through, so the tokens can still be clicked, dragged and selected).
  // Atlas itself isn't changed.

  /** Show the turn ring on these tokens of a map (null / [] = none). */
  setTurnRing(view, ids) {
    if (!this.rings) this.rings = new Map();
    let r = this.rings.get(view);
    const list = (ids || []).filter(Boolean);
    if (!list.length) {
      if (r) { r.stop = true; if (r.box) r.box.remove(); this.rings.delete(view); }
      return;
    }
    if (r && r.ids.join() === list.join()) return;
    if (!r) {
      r = { ids: list, marks: new Map(), box: null, stop: false };
      this.rings.set(view, r);
      this.ringLoop(view, r);
    }
    r.ids = list;
  }
  clearTurnRings() {
    if (this.rings) for (const [v] of [...this.rings]) this.setTurnRing(v, null);
    if (this.layers) for (const [name, m] of [...this.layers]) for (const [v] of [...m]) this.setLayer(name, v, null);
  }
  /** Extra mark layers over a map (same overlay machinery as the turn ring):
   *  "glow" = a soft faction-coloured halo around every fighter's token (GM window),
   *  "player" = the turn ring on the players' window. `opts`: cls, boxCls, colors
   *  (tokenId -> colour), src (view to read the tokens from), pad, mul. */
  setLayer(name, view, ids, opts) {
    if (!this.layers) this.layers = new Map();
    let m = this.layers.get(name);
    if (!m) { m = new Map(); this.layers.set(name, m); }
    let r = m.get(view);
    const list = (ids || []).filter(Boolean);
    if (!list.length) {
      if (r) { r.stop = true; if (r.box) r.box.remove(); m.delete(view); }
      return;
    }
    const key = `${list.join()}|${opts && opts.colors ? [...opts.colors.values()].join() : ""}`;
    if (r && r.key === key) return;
    if (!r) {
      r = { ids: list, marks: new Map(), box: null, stop: false, opts, key };
      m.set(view, r);
      this.ringLoop(view, r);
    }
    r.ids = list; r.opts = opts; r.key = key;
  }
  /** The players' window(s): Atlas's player view mirrors the GM's map as a "remote view". */
  playerViews() {
    const out = [];
    this.app.workspace.iterateAllLeaves((leaf) => {
      const v = leaf.view;
      if (!v) return;
      // Atlas 0.21+: the player window is its own view ("atlas-vtt-local-player"), usually in a
      // popout window, showing a picture of the GM's map through the players' eyes
      let vt = "";
      try { vt = v.getViewType ? v.getViewType() : ""; } catch (e) { vt = ""; }
      if (vt === "atlas-vtt-local-player") { if (!v.isClosed) out.push(v); return; }
      const store = v.atlasStore;
      if (!store || typeof store.getState !== "function") return;
      try { if (store.getState().remoteView != null) out.push(v); } catch (e) { /* not ready */ }
    });
    return out;
  }
  /** Where the players' window shows the map: its canvas and the camera it's framed with. */
  playerFrame(pv) {
    try {
      const doc = (pv.contentEl && pv.contentEl.ownerDocument) || null;
      if (!doc) return null;
      let canvas = doc.getElementById ? doc.getElementById("atlas-player-canvas") : null;
      if (!canvas) {
        let area = 0;
        for (const c of doc.querySelectorAll("canvas")) { const b = c.getBoundingClientRect(); if (b.width * b.height > area) { area = b.width * b.height; canvas = c; } }
      }
      const cam = pv.getState ? (pv.getState() || {}).camera : null;
      if (!canvas || !cam || !Number.isFinite(cam.centerX) || !Number.isFinite(cam.centerY)) return null;
      return { canvas, cam };
    } catch (e) { return null; }
  }
  /** Which of these tokens the players can see on the GM's map `view`: not hidden, and (with fog
   *  of war or lighting) standing where the players see. Unknown sight: only hidden ones drop out. */
  tokensPlayersSee(view, ids) {
    const st = view.atlasStore.getState();
    const toks = (st.objects && st.objects.tokens) || {};
    const list = ids.filter((id) => toks[id] && !toks[id].isHidden && toks[id].hidden !== true && toks[id].visible !== false);
    let renderer = null;
    try {
      const svc = view.serviceManager && view.serviceManager.getRendererService && view.serviceManager.getRendererService();
      renderer = svc && svc.getRenderer ? svc.getRenderer() : null;
    } catch (e) { renderer = null; }
    if (!renderer || typeof renderer.playersSeeMapAt !== "function") return new Set(list);
    let seen = null;
    try { seen = renderer.playersSeeMapAt(list.map((id) => ({ x: toks[id].x, y: toks[id].y }))); } catch (e) { seen = null; }
    if (!Array.isArray(seen)) return new Set(list);
    return new Set(list.filter((id, i) => seen[i]));
  }
  /** A report on what Atlas's windows look like to this plugin (views, store, canvas, viewport, the DOM
   *  around the canvas, floating cards) - copied to the clipboard, to paste to the developer. */
  async diagnose() {
    new Notice("Atlas diagnostics: open the player view and Ctrl+hover a token so its statblock shows. The report is made in 6 seconds.", 6000);
    await new Promise((res) => setTimeout(res, 6000));
    const L = [];
    const short = (x) => {
      try {
        if (x === null) return "null";
        const t = typeof x;
        if (t !== "object" && t !== "function") return `${t}:${String(x).slice(0, 40)}`;
        if (Array.isArray(x)) return `array(${x.length})`;
        return `${t}{${Object.keys(x).slice(0, 14).join(",")}}`;
      } catch (e) { return "?"; }
    };
    L.push(`Roll for Initiative ${this.plugin.manifest.version} - Atlas diagnostics`, `Atlas installed: ${!!this.installed}`);
    const docs = new Set();
    let n = 0;
    try {
      this.app.workspace.iterateAllLeaves((leaf) => {
        const v = leaf.view;
        if (!v) return;
        let vt = "";
        try { vt = v.getViewType(); } catch (e) { vt = ""; }
        const store = v.atlasStore;
        if (!store && !/atlas/i.test(vt)) return;
        n++;
        const doc = (v.containerEl && v.containerEl.ownerDocument) || document;
        docs.add(doc);
        const win = doc.defaultView || window;
        L.push("", `## leaf ${n}: viewType=${vt} popout=${doc !== document} title=${(v.getDisplayText && v.getDisplayText()) || ""}`);
        L.push(`view keys: ${Object.keys(v).slice(0, 40).join(",")}`);
        if (store && typeof store.getState === "function") {
          let st = {};
          try { st = store.getState(); } catch (e) { st = {}; }
          L.push(`remoteView: ${short(st.remoteView)}`);
          L.push(`state keys: ${Object.keys(st).slice(0, 60).map((k) => `${k}=${short(st[k])}`).join(" | ")}`);
          const toks = (st.objects && st.objects.tokens) || {};
          const ids = Object.keys(toks);
          L.push(`tokens: ${ids.length}${ids.length ? `; first token keys: ${Object.keys(toks[ids[0]]).join(",")}` : ""}`);
          try {
            const brief = (v) => {
              try {
                const t = typeof v;
                if (v === null || t === "undefined") return String(v);
                if (t === "object") return Array.isArray(v) ? `array(${v.length})` : `{${Object.keys(v).slice(0, 8).join(",")}}`;
                return String(v).slice(0, 40);
              } catch (e) { return "?"; }
            };
            L.push(`tokenSettings: ${JSON.stringify(st.tokenSettings || {}).slice(0, 300)}`);
            const union = new Set();
            const watch = /ring|colou?r|aura|glow|tint|border|team|faction|dispos|kind|difficulty|layer|status|condition/i;
            const vals = new Map();
            const perKind = new Map();
            for (const id of ids) {
              const tk = toks[id];
              for (const k of Object.keys(tk)) {
                union.add(k);
                if (watch.test(k)) {
                  const m = vals.get(k) || new Map();
                  const key = brief(tk[k]);
                  m.set(key, (m.get(key) || 0) + 1);
                  vals.set(k, m);
                }
              }
              const kind = String(tk.kind);
              if (!perKind.has(kind)) perKind.set(kind, tk);
            }
            L.push(`all token keys seen: ${[...union].join(",")}`);
            for (const [k, m] of vals) L.push(`  ${k}: ${[...m].slice(0, 10).map(([v, n]) => `${v} x${n}`).join("; ")}`);
            for (const [kind, tk] of perKind) L.push(`  sample token of kind ${kind}: ${Object.keys(tk).filter((k) => k !== "imagePath" && k !== "resources").map((k) => `${k}=${brief(tk[k])}`).join(" | ")}`);
            L.push(`updateToken source: ${String(st.updateToken).replace(/\s+/g, " ").slice(0, 700)}`);
            L.push(`addToken source: ${String(st.addToken).replace(/\s+/g, " ").slice(0, 500)}`);
            const init = st.initiative || {};
            L.push(`initiative: keys=${Object.keys(init).join(",")} isActive=${init.isActive} config=${brief(init.config)}${init.entries && init.entries[0] ? ` first entry keys=${Object.keys(init.entries[0]).join(",")}` : ""}`);
          } catch (e) { L.push(`token survey error: ${e && e.message ? e.message : e}`); }
        } else L.push("no atlasStore on this view");
        let canvas = null, vp = null;
        try { canvas = this.ringCanvas(v); } catch (e) { canvas = null; }
        try { vp = this.ringViewport(v); } catch (e) { vp = null; }
        L.push(`canvas found: ${!!canvas}${canvas ? ` ${canvas.clientWidth}x${canvas.clientHeight} offsetParent=${canvas.offsetParent ? `${canvas.offsetParent.tagName}.${String(canvas.offsetParent.className).slice(0, 50)}` : "none"}` : ""}`);
        L.push(`viewport found: ${!!vp}${vp ? ` keys=${Object.keys(vp).slice(0, 20).join(",")} toScreen=${typeof vp.toScreen} scale=${short(vp.scale)} screenWidth=${vp.screenWidth}` : ""}`);
        try {
          const svc = v.serviceManager;
          L.push(`serviceManager: ${svc ? Object.keys(svc).slice(0, 20).join(",") : "none"}`);
          L.push(`renderer service: ${svc && svc.getRendererService ? short(svc.getRendererService()) : "none"}`);
          const protoNames = (o) => {
            const out = new Set();
            let q = o, d = 0;
            while (q && q !== Object.prototype && d < 3) { for (const k of Object.getOwnPropertyNames(q)) out.add(k); q = Object.getPrototypeOf(q); d++; }
            return [...out];
          };
          const rx = /ring|aura|glow|tint|border|token|highlight|overlay/i;
          for (const key of ["rendererService", "layerGraph", "uiOverlay", "mapService"]) {
            let o = null;
            try { o = svc && svc[key]; } catch (e) { o = null; }
            if (o) L.push(`${key} members about tokens/rings: ${protoNames(o).filter((k) => rx.test(k)).slice(0, 40).join(",")}`);
          }
        } catch (e) { L.push("serviceManager error"); }
        if (canvas) {
          let el = canvas, depth = 0;
          while (el && el.parentElement && depth < 7) {
            const cs = win.getComputedStyle(el);
            L.push(`  ${"  ".repeat(depth)}${el.tagName}.${String(el.className).slice(0, 60)} pos=${cs.position} z=${cs.zIndex}`);
            const p = el.parentElement;
            for (const sib of [...p.children].slice(0, 12)) {
              if (sib === el) continue;
              const sc = win.getComputedStyle(sib);
              if (sc.position !== "static") {
                const b = sib.getBoundingClientRect();
                L.push(`  ${"  ".repeat(depth)}  sibling ${sib.tagName}.${String(sib.className).slice(0, 60)} pos=${sc.position} z=${sc.zIndex} ${Math.round(b.width)}x${Math.round(b.height)}`);
              }
            }
            el = p;
            depth++;
          }
        }
      });
      let w = 0;
      for (const doc of docs) {
        w++;
        const win = doc.defaultView || window;
        const seen = [];
        for (const el of doc.body.querySelectorAll("*")) {
          const cs = win.getComputedStyle(el);
          if ((cs.position === "absolute" || cs.position === "fixed") && cs.zIndex !== "auto" && Number(cs.zIndex) >= 1) {
            const b = el.getBoundingClientRect();
            if (b.width > 120 && b.height > 80 && b.width < 700) seen.push(`${el.tagName}.${String(el.className).slice(0, 70)} z=${cs.zIndex} ${Math.round(b.width)}x${Math.round(b.height)} @${Math.round(b.left)},${Math.round(b.top)} text="${(el.textContent || "").trim().slice(0, 30)}"`);
          }
          if (seen.length > 40) break;
        }
        L.push("", `## floating elements with a z-index, window ${w} (${seen.length})`, ...seen.map((x) => `  ${x}`));
      }
    } catch (e) { L.push(`diagnostics error: ${e && e.message ? e.message : e}`); }
    if (!n) L.push("No Atlas views found.");
    const text = L.join("\n");
    // Saved to a note in the vault root and opened, so it can be read and sent as a file; also copied.
    let saved = false;
    try {
      const path = "Atlas diagnostics.md";
      const body = "```\n" + text + "\n```\n";
      let f = this.app.vault.getAbstractFileByPath(path);
      if (f instanceof TFile) await this.app.vault.modify(f, body); else f = await this.app.vault.create(path, body);
      await this.app.workspace.getLeaf(true).openFile(f);
      saved = true;
    } catch (e) { /* fall back to the clipboard */ }
    let copied = false;
    try { await navigator.clipboard.writeText(text); copied = true; } catch (e) { /* no clipboard access */ }
    new Notice(saved ? `Atlas diagnostics saved to the note "Atlas diagnostics" (in the vault's top folder)${copied ? " and copied" : ""}.` : copied ? "Atlas diagnostics copied. Paste it into the chat." : "Couldn't save or copy the report; it's in the developer console.", 8000);
    console.log(text);
    return text;
  }
  /** Glow under each fighter (by who they are) on the GM's map; the turn ring on the players' window
   *  only when it's a hero's turn - never on enemies, allies or NPCs, so nothing is given away. */
  /** On the players' window only (never on the GM's map): a glow under each fighter by who they
   *  are, and the turn ring when it's a hero's turn. Only on tokens the players can see, so the
   *  marks never give away where a hidden or unseen creature is. */
  updateMarkLayers(view, session, enc, tokensOf, cur) {
    this.setLayer("glow", view, null); // (older versions drew it on the GM's map)
    const pvs = this.playerViews();
    let glowIds = null;
    const colors = new Map();
    if (this.plugin.settings.atlasFactionGlow) {
      glowIds = [];
      for (const c of enc.combatants) {
        if (c.off || c.hidden) continue;
        const col = FACTION_COLORS[session.disp(c)] || FACTION_COLORS.neutral;
        for (const id of tokensOf(c)) { colors.set(id, col); glowIds.push(id); }
      }
    }
    const heroTurn = !!cur && session.disp(cur) === "pc" && this.plugin.settings.atlasPlayerRing;
    for (const pv of pvs) {
      this.setLayer("pglow", pv, glowIds, { src: view, player: true, seenOnly: true, cls: "ri-faction-glow", boxCls: "ri-faction-glows", colors, mul: 1.4, pad: 0 });
      this.setLayer("player", pv, heroTurn ? tokensOf(cur) : null, { src: view, player: true, seenOnly: true });
    }
  }
  clearMarkLayers(view) {
    this.setLayer("glow", view, null);
    for (const pv of this.playerViews()) { this.setLayer("player", pv, null); this.setLayer("pglow", pv, null); }
  }
  ringCanvas(view) {
    try {
      const svc = view.serviceManager && view.serviceManager.getRendererService && view.serviceManager.getRendererService();
      const a = svc && svc.getApp && svc.getApp();
      const c = a && (a.canvas || a.view);
      if (c && c.isConnected !== false && c.getBoundingClientRect) return c;
    } catch (e) { /* fall back to looking for it */ }
    const host = view.containerEl || view.contentEl;
    if (!host || !host.querySelectorAll) return null;
    let best = null, area = 0;
    for (const c of host.querySelectorAll("canvas")) {
      const b = c.getBoundingClientRect();
      if (b.width * b.height > area) { area = b.width * b.height; best = c; }
    }
    return best;
  }
  ringViewport(view) {
    try {
      const svc = view.serviceManager && view.serviceManager.getRendererService && view.serviceManager.getRendererService();
      return (svc && svc.getViewport && svc.getViewport()) || (view.renderer && view.renderer.getViewportInstance && view.renderer.getViewportInstance()) || null;
    } catch (e) { return null; }
  }
  /** Keep the rings on their tokens while the map pans, zooms or the tokens move. */
  drawRings(view, r) {
    const o0 = r.opts || {};
    // the players' window: its own canvas, framed by the camera Atlas shows the players
    const pf = o0.player ? this.playerFrame(view) : null;
    const canvas = o0.player ? (pf && pf.canvas) : this.ringCanvas(view);
    const vp = o0.player ? (pf && pf.cam) : this.ringViewport(view);
    const doc = (canvas && canvas.ownerDocument) || null;
    const rect = canvas ? canvas.getBoundingClientRect() : null;
    const shown = !!(canvas && vp && rect && rect.width > 0 && rect.height > 0 && (o0.player || canvas.offsetParent !== null));
    if (!shown) { if (r.box) r.box.style.display = "none"; return; }
    if (!r.box) {
      r.box = doc.createElement("div");
      r.box.className = (r.opts && r.opts.boxCls) || "ri-turn-rings";
    }
    const box = r.box;
    // Sit in the map's own container, right after the canvas: Atlas's own cards (the Ctrl+hover
    // statblock, menus) come later and paint over the marks. If the canvas has no positioned
    // container, fall back to the window's body (fixed, over everything) as before.
    let host = null;
    try {
      const op = canvas.offsetParent;
      host = op && op !== doc.body && op !== doc.documentElement ? op : null;
    } catch (e) { host = null; }
    if (host) {
      // right after the canvas; the colour glows first and the turn ring after them, so the
      // ring is drawn on top of the glow (both stay under Atlas's own cards that follow)
      let anchor = canvas;
      while (anchor.parentElement && anchor.parentElement !== host) anchor = anchor.parentElement;
      let prev = anchor;
      if (!box.classList.contains("ri-faction-glows")) {
        while (prev.nextSibling && prev.nextSibling !== box && prev.nextSibling.classList && prev.nextSibling.classList.contains("ri-faction-glows")) prev = prev.nextSibling;
      }
      if (box.parentElement !== host || box.previousSibling !== prev) host.insertBefore(box, prev.nextSibling);
      const hr = host.getBoundingClientRect();
      box.style.position = "absolute";
      box.style.zIndex = "0";
      box.style.left = `${rect.left - hr.left - host.clientLeft + host.scrollLeft}px`;
      box.style.top = `${rect.top - hr.top - host.clientTop + host.scrollTop}px`;
    } else {
      if (box.parentElement !== doc.body) doc.body.appendChild(box);
      box.style.position = "fixed";
      box.style.zIndex = "";
      box.style.left = `${rect.left}px`; box.style.top = `${rect.top}px`;
    }
    box.style.display = "";
    box.style.width = `${rect.width}px`; box.style.height = `${rect.height}px`;
    // `o.src`: read the tokens from another view (the players' window mirrors the GM's map)
    const o = r.opts || {};
    const st = ((o.src || view).atlasStore || view.atlasStore).getState();
    const toks = (st.objects && st.objects.tokens) || {};
    const grid = (st.grid && st.grid.size) || 70;
    let scale, cw, toScreen;
    if (o.player) {
      // the camera's world area (width × height), fitted into the window and centred on it
      const camW = Number(vp.width) > 0 ? Number(vp.width) : rect.width / (vp.scale || 1);
      const camH = Number(vp.height) > 0 ? Number(vp.height) : rect.height / (vp.scale || 1);
      scale = Math.min(rect.width / camW, rect.height / camH);
      cw = 1;
      toScreen = (x, y) => ({ x: rect.width / 2 + (x - vp.centerX) * scale, y: rect.height / 2 + (y - vp.centerY) * scale });
    } else {
      scale = (vp.scale && vp.scale.x) || 1;
      cw = canvas.width && canvas.clientWidth ? canvas.clientWidth / (vp.screenWidth || canvas.clientWidth) : 1;
      toScreen = (x, y) => (vp.toScreen ? vp.toScreen(x, y) : { x: (x - vp.left) * scale, y: (y - vp.top) * scale });
    }
    // marks for the players: only on tokens they can see (checked a few times a second)
    if (o.seenOnly && o.src) {
      const now = Date.now();
      if (!r.seen || now - (r.seenAt || 0) > 250) { r.seen = this.tokensPlayersSee(o.src, r.ids); r.seenAt = now; }
    }
    const keep = new Set();
    for (const id of r.ids) {
      const t = toks[id];
      if (!t || !Number.isFinite(t.x) || !Number.isFinite(t.y) || t.offMap === true) continue;
      if (o.seenOnly && r.seen && !r.seen.has(id)) continue;
      const hp = ((t.resources || {}).hp || {}).current;
      if (hp !== undefined && hp <= 0) continue; // fallen: no ring
      const p = toScreen(t.x, t.y);
      const d = (Math.max(16, (Number(t.size) || 1) * grid * scale * cw) + (o.pad === undefined ? 10 : o.pad)) * (o.mul || 1);
      let m = r.marks.get(id);
      if (!m) { m = box.createDiv ? box.createDiv({ cls: o.cls || "ri-turn-ring" }) : box.appendChild(doc.createElement("div")); m.className = o.cls || "ri-turn-ring"; r.marks.set(id, m); }
      if (o.colors) m.style.setProperty("--ri-mark", o.colors.get(id) || "transparent");
      m.style.width = m.style.height = `${Math.round(d)}px`;
      m.style.left = `${Math.round(p.x * cw - d / 2)}px`;
      m.style.top = `${Math.round(p.y * cw - d / 2)}px`;
      keep.add(id);
    }
    for (const [id, m] of [...r.marks]) if (!keep.has(id)) { m.remove(); r.marks.delete(id); }
  }
  ringLoop(view, r) {
    const host = view.contentEl || view.containerEl;
    const win = (host && host.ownerDocument && host.ownerDocument.defaultView) || (typeof window !== "undefined" ? window : null);
    const raf = win && win.requestAnimationFrame ? (f) => win.requestAnimationFrame(f) : (f) => setTimeout(f, 50);
    const step = () => {
      if (r.stop) return;
      try { this.drawRings(view, r); } catch (e) { /* map closing */ }
      raf(step);
    };
    step();
  }

  attach(view) {
    const have = this.views.get(view);
    if (have && have.store === view.atlasStore) return;
    if (have) { try { have.unsub(); } catch (e) { /* old store */ } this.views.delete(view); }
    const entryIds = () => {
      try { return new Set((view.atlasStore.getState().initiative.entries || []).map((e) => e.tokenId)); } catch (e) { return new Set(); }
    };
    const rec = { viewId: view.viewId || Math.random().toString(36).slice(2), store: view.atlasStore, entries: entryIds(), added: [], addTimer: null };
    let lastSel = "";
    const selNow = () => { try { return (view.atlasStore.getState().selectedIds || []).join(","); } catch (e) { return ""; } };
    const logTop = () => { try { const l = view.atlasStore.getState().diceLog || []; return l.length ? l[0].id : null; } catch (e) { return null; } };
    let lastRoll = logTop();
    // Atlas saves a map's dice log and loads it back when the map opens (or another map is
    // loaded into the view). Those are old rolls, not new ones - so rolls are only looked at
    // while a map is fully loaded, and whatever a load brings in counts as already seen.
    const mapReady = () => { try { const st = view.atlasStore.getState(); return st.mapLoaded !== false && st.isMapLoading !== true; } catch (e) { return true; } };
    let ready = mapReady();
    // areas on the map (a spell's area from Combat+ for Atlas VTT, or one you draw): a new one
    // during a hero's turn asks who in it takes the spell's damage
    const areaIds = () => { try { return Object.keys(view.atlasStore.getState().objects.measures || {}); } catch (e) { return []; } };
    let knownAreas = new Set(areaIds());
    rec.unsub = view.atlasStore.subscribe(() => {
      if (ready) {
        const nowAreas = areaIds();
        if (nowAreas.length !== knownAreas.size || nowAreas.some((id) => !knownAreas.has(id))) {
          const fresh = nowAreas.filter((id) => !knownAreas.has(id));
          knownAreas = new Set(nowAreas);
          if (fresh.length && fresh.length <= 2) for (const id of fresh) this.onNewArea(view, id).catch((err) => console.warn("Roll for Initiative: area", err));
        }
      } else knownAreas = new Set(areaIds());
      // a roll in Atlas (its statblocks / character cards): ask who takes the damage
      if (!mapReady()) ready = false;
      else if (!ready) { ready = true; lastRoll = logTop(); }
      const top = ready ? logTop() : null;
      if (top && top !== lastRoll) {
        const log = view.atlasStore.getState().diceLog || [];
        const fresh = [];
        for (const e of log) { if (e.id === lastRoll) break; fresh.push(e); }
        const wasEmpty = lastRoll === null;
        lastRoll = top;
        // a real roll adds one entry at a time; a pile arriving at once is a log being loaded
        if (fresh.length > 3 || (wasEmpty && fresh.length > 1)) fresh.length = 0;
        for (const e of fresh.reverse()) this.onAtlasRoll(e).catch((err) => console.warn("Roll for Initiative: Atlas roll", err));
      }
      const sel = selNow();
      if (sel !== lastSel) {
        lastSel = sel;
        if (rec.selTimer) clearTimeout(rec.selTimer);
        rec.selTimer = setTimeout(() => this.drawSelBar(view), 60);
      }
      const now = entryIds();
      if (this.pushing) { rec.entries = now; return; }
      // Atlas's "Start fight" / "add to initiative" put new tokens into its
      // tracker: start (or join) the fight in Roll for Initiative too.
      const added = [...now].filter((id) => !rec.entries.has(id));
      rec.entries = now;
      if (added.length && this.plugin.settings.atlasStartsRoll) {
        rec.added.push(...added);
        if (rec.addTimer) clearTimeout(rec.addTimer);
        rec.addTimer = setTimeout(() => {
          const ids = rec.added.splice(0);
          rec.addTimer = null;
          this.onAtlasAdded(view, ids).catch((e) => console.warn("Roll for Initiative: couldn't start from Atlas", e));
        }, 500);
      }
      if (this.pullTimer) clearTimeout(this.pullTimer);
      this.pullTimer = setTimeout(() => this.pull(view), 200);
      if (rec.heroTimer) clearTimeout(rec.heroTimer);
      rec.heroTimer = setTimeout(() => this.syncHeroTokens(view).catch((err) => console.warn("Roll for Initiative: hero token HP", err)), 400);
    });
    this.views.set(view, rec);
  }

  /** The bar's / command's "Roll initiative": a new fight from the tokens
   *  selected on the map (Atlas's own tracker isn't used), or, while a fight
   *  runs, those tokens join it. */
  async fightFromSelection(view = this.selectionView()) {
    if (!view) { new Notice("Open an Atlas map first."); return false; }
    const st = view.atlasStore.getState();
    const tokens = st.objects.tokens || {};
    let ids = (st.selectedIds || []).filter((id) => tokens[id] && tokens[id].kind === "character");
    if (!ids.length) { new Notice("Select the tokens for the fight on the map first (Shift-click, or drag a box around them)."); return false; }
    // a marked group comes in whole, even when only part of it is selected
    for (const g of this.markedGroups(view)) if (g.tokens.some((id) => ids.includes(id))) for (const id of g.tokens) if (tokens[id] && !ids.includes(id)) ids.push(id);
    const toJson = (list) => list.map((id) => tokens[id]).filter(Boolean).map((t) => ({
      name: t.name, imagePath: t.imagePath, statblockPath: t.statblockPath,
      state: { name: t.name, imagePath: t.imagePath, statblockPath: t.statblockPath },
    }));
    const session = await this.plugin.syncSession();
    if (session && session.isRunning()) {
      const map = this.mapping(view, session);
      const mapped = new Set([...map.values(), ...[...map.groups.values()].flat()]);
      const fresh = ids.filter((id) => !mapped.has(id));
      if (!fresh.length) { new Notice("Those tokens are already in the fight."); return false; }
      const spec = this.specFromTokens(toJson(fresh), "");
      this.applyMarkedGroups(view, spec, fresh);
      this.autoGroupSpec(spec);
      const FT = this.plugin.settings.atlasFightTokens || (this.plugin.settings.atlasFightTokens = {});
      const fk = this.fightKey(session);
      if (Array.isArray(FT[fk])) { FT[fk] = [...new Set([...FT[fk], ...fresh])]; this.plugin.saveSettings(); }
      const lines = await this.plugin.planLines(await this.plugin.resolveEncounter(spec, session.sourcePath), session.sourcePath);
      for (const l of lines) await session.addFromText(l);
      new Notice(`${fresh.length} token${fresh.length === 1 ? "" : "s"} joined the fight`);
      this.drawSelBar(view);
      return true;
    }
    const mapName = String(st.mapPath || "").split("/").pop().replace(/\.[a-z0-9]+$/i, "");
    const spec = this.specFromTokens(toJson(ids), mapName ? `Fight - ${mapName}` : "Atlas fight");
    this.applyMarkedGroups(view, spec, ids);
    this.autoGroupSpec(spec);
    if (!spec.players.length && !spec.creatures.length) return false;
    this.pendingFight = { view, ids: ids.slice(), at: Date.now() };
    await this.plugin.startEncounter(spec, "");
    return true;
  }

  /** Tokens Atlas just added to its own initiative tracker. */
  async onAtlasAdded(view, tokenIds) {
    const st = view.atlasStore.getState();
    const tokens = st.objects.tokens || {};
    const toJson = (ids) => ids.map((id) => tokens[id]).filter(Boolean).map((t) => ({
      name: t.name, imagePath: t.imagePath, statblockPath: t.statblockPath,
      state: { name: t.name, imagePath: t.imagePath, statblockPath: t.statblockPath },
    }));
    const session = await this.plugin.syncSession();
    const running = session && session.isRunning();
    if (running) {
      const map = this.mapping(view, session);
      const mapped = new Set([...map.values(), ...[...map.groups.values()].flat()]);
      const fresh = tokenIds.filter((id) => !mapped.has(id));
      if (!fresh.length) return;
      if (fresh.length === 1) {
        // one token joins the running fight
        const spec = this.specFromTokens(toJson(fresh), "");
        const lines = await this.plugin.planLines(await this.plugin.resolveEncounter(spec, session.sourcePath), session.sourcePath);
        for (const l of lines) await session.addFromText(l);
        new Notice(`Added ${spec.players[0] ? spec.players[0].name : (spec.creatures[0] || {}).name || "a token"} from Atlas to the fight`);
        return;
      }
    }
    // a new fight: everyone in Atlas's tracker
    const all = (st.initiative.entries || []).map((e) => e.tokenId);
    const mapName = String(st.mapPath || "").split("/").pop().replace(/\.[a-z0-9]+$/i, "");
    const spec = this.specFromTokens(toJson(all), mapName ? `Fight - ${mapName}` : "Atlas fight");
    this.applyMarkedGroups(view, spec, all);
    if (!spec.players.length && !spec.creatures.length) return;
    await this.plugin.startEncounter(spec, "");
  }

  specFromTokens(tokens, name) {
    const spec = this.specFromEncounter({ json: { atlasRecord: { name }, tokens } });
    spec.name = name;
    return spec;
  }

  async loadConditionIds() {
    if (this.conditionIds) return this.conditionIds;
    const ids = new Map();
    const pre = this.plugin.sys.atlasPrefix;
    for (const n of this.plugin.sys.conditions) ids.set(n.toLowerCase(), `${pre}${n.toLowerCase().replace(/\s+/g, "-")}`);
    if (this.plugin.sys.id === "dnd5e") ids.set("exhaustion", "dnd5e-exhaustion");
    try {
      const adapter = this.app.vault.adapter;
      const base = `${this.root}/collections`;
      if (await adapter.exists(base)) {
        for (const col of (await adapter.list(base)).folders) {
          const f = `${col}/collection.json`;
          if (!(await adapter.exists(f))) continue;
          const json = JSON.parse(await adapter.read(f));
          for (const c of ((json.settings || {}).conditions || [])) if (c && c.name && c.id) ids.set(String(c.name).toLowerCase(), c.id);
        }
      }
    } catch (e) { /* defaults are fine */ }
    this.conditionIds = ids;
    return ids;
  }

  fightKey(session) {
    return `${session.sourcePath}#${session.enc.id}`;
  }

  /** Pan the map to this turn? The player window shows the GM's map, so a pan to a monster the
   *  players can't see would give its place away. "heroes": player characters' turns only;
   *  "seen": also creatures the players can see; "all": every turn. */
  followsTurnOf(view, session, cur, tokenIds) {
    const who = this.plugin.settings.atlasFollowWho || "heroes";
    if (who === "all") return true;
    if (cur && (cur.player || session.disp(cur) === "pc")) return true;
    if (who !== "seen") return false;
    try { return this.tokensPlayersSee(view, tokenIds).size > 0; } catch (e) { return false; }
  }

  /** Pan an open map to a token (keeps the zoom), the way Atlas's own
   *  "fit to token" moves the view. */
  centerOn(view, tokenId) {
    try {
      const all = view.atlasStore.getState().objects.tokens || {};
      const list = (Array.isArray(tokenId) ? tokenId : [tokenId]).map((id) => all[id]).filter((t) => t && Number.isFinite(t.x) && Number.isFinite(t.y));
      if (!list.length) return false;
      // one token: its centre; a group: the middle of its tokens
      const tok = { x: list.reduce((a, t) => a + t.x, 0) / list.length, y: list.reduce((a, t) => a + t.y, 0) / list.length };
      const svc = view.serviceManager && view.serviceManager.getRendererService && view.serviceManager.getRendererService();
      const vp = (svc && svc.getViewport && svc.getViewport()) || (view.renderer && view.renderer.getViewportInstance && view.renderer.getViewportInstance());
      if (!vp) return false;
      if (typeof vp.animate === "function") vp.animate({ position: { x: tok.x, y: tok.y }, time: 400, ease: "easeInOutCubic" });
      else if (typeof vp.moveCenter === "function") vp.moveCenter(tok.x, tok.y);
      else return false;
      return true;
    } catch (e) {
      return false;
    }
  }

  /** A roll made in Atlas (a statblock or character card on the map): a
   *  damage or healing roll opens "Who takes the damage?" like any other. */
  async onAtlasRoll(e) {
    const src = (e && e.source) || {};
    if (src.type !== "statblock" && !src.abilityName) return false;
    const formula = String(e.formula || "");
    if (!formula || /(^|[^\d])1?d20\b/i.test(formula)) return false; // attacks, checks, saves
    const total = Number(e.total);
    if (!Number.isFinite(total)) return false;
    let whoPath = null;
    if (src.statblockPath) {
      const f = this.app.vault.getAbstractFileByPath(obsidian.normalizePath ? obsidian.normalizePath(src.statblockPath) : src.statblockPath);
      if (f instanceof TFile) whoPath = ((this.plugin.bridge.sheetOfCompanion && this.plugin.bridge.sheetOfCompanion(f)) || f).path;
    }
    const action = src.abilityName || null;
    const kind = /\b(heal|healing|cure|léč)/i.test(action || "") ? "healing" : "damage";
    return this.plugin.onRolled({ total, kind, who: src.tokenName || null, whoPath, action, formula, crit: !!e.crit });
  }

  // ---- picking a creature by clicking its token ----

  /** The fighter (single or group) a token on this map belongs to. */
  combatantOfToken(view, session, tokenId) {
    const map = this.mapping(view, session);
    for (const [name, id] of map) if (id === tokenId) return session.enc.combatants.find((c) => c.name === name) || null;
    for (const [name, list] of map.groups) if (list.includes(tokenId)) return session.enc.combatants.find((c) => c.name === name) || null;
    return null;
  }
  /** Call `onPick(combatant)` whenever a fighter's token gets clicked
   *  (selected) on an open map. Returns the unsubscribe function. */
  watchSelection(session, onPick) {
    if (!this.plugin.settings.atlasSync || !this.installed || !session) return null;
    const subs = [];
    for (const view of this.mapViews()) {
      const store = view.atlasStore;
      let before = (store.getState().selectedIds || []).slice();
      subs.push(store.subscribe(() => {
        const now = store.getState().selectedIds || [];
        const was = before;
        before = now.slice();
        if (this.autoSelecting) return;
        if (now.length !== 1 || (was.length === 1 && was[0] === now[0])) return;
        const c = this.combatantOfToken(view, session, now[0]);
        if (c) onPick(c, now[0]);
      }));
    }
    if (!subs.length) return null;
    return () => { for (const u of subs) { try { u(); } catch (e) { /* map gone */ } } };
  }

  // ---- groups marked on the map ----

  mapPathOf(view) {
    try { return String(view.atlasStore.getState().mapPath || ""); } catch (e) { return ""; }
  }
  /** Token groups marked on this map, without tokens that are gone. */
  markedGroups(view) {
    const all = this.plugin.settings.atlasGroups || (this.plugin.settings.atlasGroups = {});
    const key = this.mapPathOf(view);
    const tokens = (view.atlasStore.getState().objects || {}).tokens || {};
    const list = (all[key] || []).map((g) => ({ ...g, tokens: g.tokens.filter((id) => tokens[id]) })).filter((g) => g.tokens.length > 1);
    return list;
  }
  saveMarkedGroups(view, list) {
    const all = this.plugin.settings.atlasGroups || (this.plugin.settings.atlasGroups = {});
    const key = this.mapPathOf(view);
    if (list.length) all[key] = list; else delete all[key];
    this.plugin.saveSettings();
  }
  /** The map whose selection a command works on: the focused one, else one with a selection. */
  selectionView() {
    const views = this.mapViews();
    const active = this.app.workspace.activeLeaf && this.app.workspace.activeLeaf.view;
    if (views.includes(active)) return active;
    return views.find((v) => ((v.atlasStore.getState().selectedIds) || []).length) || views[0] || null;
  }
  /** Command: the selected tokens become one group for Roll for Initiative. */
  groupSelected(view = this.selectionView()) {
    if (!view) { new Notice("Open an Atlas map first."); return false; }
    const st = view.atlasStore.getState();
    const ids = (st.selectedIds || []).filter((id) => st.objects.tokens[id] && st.objects.tokens[id].kind === "character");
    if (ids.length < 2) { new Notice("Select two or more tokens on the Atlas map first (Shift-click, or drag a box around them)."); return false; }
    const norm = (p) => String(p || "").trim().toLowerCase();
    const paths = new Set(ids.map((id) => norm(st.objects.tokens[id].statblockPath)));
    if (paths.size !== 1 || paths.has("")) { new Notice("A group is one kind of creature: select tokens that share one statblock."); return false; }
    const list = this.markedGroups(view).map((g) => ({ ...g, tokens: g.tokens.filter((id) => !ids.includes(id)) })).filter((g) => g.tokens.length > 1);
    list.push({ id: randomId(), tokens: ids });
    this.saveMarkedGroups(view, list);
    const name = String(st.objects.tokens[ids[0]].name || "creature");
    new Notice(`${ids.length}× ${name}: one group for Roll for Initiative. The next fight started from Atlas runs them as one row.`);
    this.drawSelBar(view);
    return true;
  }
  /** Command: the selected tokens leave their group. */
  ungroupSelected(view = this.selectionView()) {
    if (!view) { new Notice("Open an Atlas map first."); return false; }
    const ids = view.atlasStore.getState().selectedIds || [];
    const before = this.markedGroups(view);
    const list = before.map((g) => ({ ...g, tokens: g.tokens.filter((id) => !ids.includes(id)) })).filter((g) => g.tokens.length > 1);
    const changed = JSON.stringify(list) !== JSON.stringify(before);
    if (!changed) { new Notice("None of the selected tokens are in a group."); return false; }
    this.saveMarkedGroups(view, list);
    new Notice("Selected tokens removed from their group.");
    this.drawSelBar(view);
    return true;
  }
  /** Command: select every token of the group the selected token belongs to. */
  selectGroupOfSelected(view = this.selectionView()) {
    if (!view) return false;
    const st = view.atlasStore.getState();
    const id = (st.selectedIds || [])[0];
    const g = id && this.markedGroups(view).find((x) => x.tokens.includes(id));
    if (!g) { new Notice("That token isn't in a group."); return false; }
    if (typeof st.setSelection === "function") st.setSelection(g.tokens);
    return true;
  }
  /** What the floating bar should offer for the current selection. */
  selectionInfo(view) {
    const st = view.atlasStore.getState();
    const toks = (st.objects && st.objects.tokens) || {};
    const ids = (st.selectedIds || []).filter((id) => toks[id] && toks[id].kind === "character");
    if (!ids.length) return null;
    const marks = this.markedGroups(view);
    const groupOf = (id) => marks.find((g) => g.tokens.includes(id)) || null;
    const name = String(toks[ids[0]].name || "token").replace(/\s+\d+$/, "");
    const norm = (p) => String(p || "").trim().toLowerCase();
    const paths = new Set(ids.map((id) => norm(toks[id].statblockPath)));
    const same = paths.size === 1 && !paths.has("");
    const g = groupOf(ids[0]);
    const wholeGroup = !!g && ids.length === g.tokens.length && ids.every((id) => g.tokens.includes(id));
    const inGroups = ids.some(groupOf);
    if (ids.length === 1) return g ? { kind: "member", text: `${name}: in a group of ${g.tokens.length}`, group: g } : { kind: "one", text: String(toks[ids[0]].name || "token") };
    if (wholeGroup) return { kind: "group", text: `Group of ${g.tokens.length}× ${name}` };
    if (!same) return { kind: "mixed", text: `${ids.length} tokens selected`, inGroups };
    return { kind: "can", text: `${ids.length}× ${name} selected`, inGroups };
  }
  /** HP changed on a hero's token outside a fight (Atlas's − / + on the HP bar, its card…): write it
   *  to their character sheet, as Damage / Heal on our bar does. Otherwise the sheet keeps the old
   *  number, and the next time the sheet's numbers reach the map (a fight starting, the sheet's own
   *  Atlas sync) the token jumps back to it. Fighters of a running fight are left to the fight. */
  async syncHeroTokens(view) {
    if (!this.plugin.settings.atlasSync || !this.plugin.settings.syncPlayers || this.pushing) return;
    const toks = ((view.atlasStore.getState().objects || {}).tokens) || {};
    const seen = this.heroHp || (this.heroHp = new Map());
    let inFight = null;
    const session = this.liveFight && this.liveFight.get(view);
    if (session && session.isRunning && session.isRunning()) {
      try { const map = this.mapping(view, session); inFight = new Set([...map.values(), ...[...map.groups.values()].flat()]); } catch (e) { inFight = null; }
    }
    for (const [id, tok] of Object.entries(toks)) {
      if (!tok || tok.kind !== "character" || !tok.statblockPath) continue;
      const cur = (((tok.resources || {}).hp) || {}).current;
      if (!Number.isFinite(cur)) continue;
      const was = seen.get(id);
      seen.set(id, cur);
      if (was === undefined || was === cur) continue; // first look, or nothing changed
      if (inFight && inFight.has(id)) continue; // the fight takes it (pull)
      const sheet = this.sheetOfToken(tok);
      if (!sheet) continue;
      let r = null;
      try { r = this.plugin.bridge.read(sheet); } catch (e) { r = null; }
      if (!r || r.hp === cur) continue;
      await this.plugin.bridge.setHp(sheet, cur);
    }
  }
  /** The selected creature tokens (no fight needed). */
  selectedTokenIds(view) {
    const st = view.atlasStore.getState();
    const toks = (st.objects && st.objects.tokens) || {};
    return (st.selectedIds || []).filter((id) => toks[id] && toks[id].kind === "character");
  }
  /** The character sheet behind a token (a hero's), or null. */
  sheetOfToken(tok) {
    if (!tok || !tok.statblockPath || !this.plugin.settings.syncPlayers) return null;
    const p = String(tok.statblockPath).replace(/^\/+/, "");
    let f = this.app.vault.getAbstractFileByPath(p) || this.app.vault.getAbstractFileByPath(p.endsWith(".md") ? p : `${p}.md`);
    if (!(f instanceof TFile)) return null;
    const b = this.plugin.bridge;
    const main = typeof b.sheetOfCompanion === "function" ? b.sheetOfCompanion(f) : null;
    if (main instanceof TFile) return main;
    const fm = ((this.app.metadataCache.getFileCache(f) || {}).frontmatter);
    try { return b.isSheet(fm, f) ? f : null; } catch (e) { return null; }
  }
  /** Damage / Heal on the bar with no fight running: straight onto the selected tokens, and a hero's
   *  onto their character sheet too (temp HP first, the sheet's own rules), so a later fight starts
   *  from the right numbers. */
  async hpOnTokens(view, ids, amount, heal) {
    const n = Math.abs(Math.round(Number(amount) || 0));
    if (!n || !ids.length) return;
    const S = () => view.atlasStore.getState();
    const done = [];
    for (const id of ids) {
      const tok = S().objects.tokens[id];
      if (!tok) continue;
      const res = tok.resources || {};
      const hp = res.hp || {};
      const sheet = this.sheetOfToken(tok);
      let cur = Number.isFinite(hp.current) ? hp.current : undefined;
      let max = Number.isFinite(hp.max) ? hp.max : undefined;
      let temp = 0;
      if (sheet) {
        try {
          const r = this.plugin.bridge.read(sheet);
          if (Number.isFinite(r.hp)) cur = r.hp;
          if (Number.isFinite(r.maxHp) && r.maxHp > 0) max = r.maxHp;
          temp = Number(r.temp) || 0;
        } catch (e) { /* the token's numbers then */ }
      }
      if (cur === undefined) continue; // a token without HP
      const to = heal ? Math.min(max ?? Infinity, cur + n) : Math.max(0, cur - Math.max(0, n - temp));
      if (sheet) {
        try { if (heal) await this.plugin.bridge.heal(sheet, n); else await this.plugin.bridge.damage(sheet, n); }
        catch (e) { console.warn("Roll for Initiative: sheet HP", e); }
      }
      if (to !== hp.current || (max !== undefined && max !== hp.max)) S().updateToken(id, { resources: { ...res, hp: { ...hp, current: to, max: max ?? hp.max ?? to } } });
      (this.heroHp || (this.heroHp = new Map())).set(id, to); // already on the sheet
      done.push(`${tok.name || "token"} ${to}${max !== undefined ? `/${max}` : ""}`);
    }
    if (done.length) new Notice(`${heal ? "Healed" : "Damage"}: ${done.join(", ")}`);
  }
  selectedCount(view) {
    const st = view.atlasStore.getState();
    const toks = (st.objects && st.objects.tokens) || {};
    const ids = new Set((st.selectedIds || []).filter((id) => toks[id] && toks[id].kind === "character"));
    // a marked group comes into the fight whole
    for (const g of this.markedGroups(view)) if (g.tokens.some((id) => ids.has(id))) for (const id of g.tokens) if (toks[id]) ids.add(id);
    return ids.size;
  }
  selectedOutsideFight(view, session) {
    const st = view.atlasStore.getState();
    const toks = (st.objects && st.objects.tokens) || {};
    let n = 0;
    for (const id of st.selectedIds || []) {
      if (!toks[id] || toks[id].kind !== "character") continue;
      let c = null;
      try { c = this.combatantOfToken(view, session, id); } catch (e) { c = null; }
      if (!c) n++;
    }
    return n;
  }
  /** The fighters of the running fight behind the tokens selected on a map
   *  (a group counts once, however many of its tokens are selected). */
  selectedFighters(view, session = this.liveFight && this.liveFight.get(view)) {
    if (!session || !session.isRunning || !session.isRunning()) return [];
    const st = view.atlasStore.getState();
    const out = [];
    for (const id of st.selectedIds || []) {
      let c = null;
      try { c = this.combatantOfToken(view, session, id); } catch (e) { c = null; }
      if (c && !out.includes(c)) out.push(c);
    }
    return out;
  }
  /** Damage / heal typed on the bar (physical dice): applied to every
   *  selected fighter; a group token hits the group's pool. */
  async hpFromBar(view, amount, heal) {
    amount = Math.abs(Math.round(Number(amount)));
    if (!amount) return false;
    const cached = this.liveFight && this.liveFight.get(view);
    const names = this.selectedFighters(view).map((c) => c.name);
    if (!cached || !names.length) return false;
    const session = (await this.plugin.findSession({ sourcePath: cached.sourcePath, id: cached.enc.id || "" })) || cached;
    const targets = names.map((n) => session.enc.combatants.find((c) => c.name === n)).filter(Boolean);
    // which selected token belongs to which fighter (a group takes the hit on that token)
    // (only when one token of that fighter is selected: several tokens of a group take it from the pool)
    const tokenOf = new Map();
    const many = new Set();
    for (const id of view.atlasStore.getState().selectedIds || []) {
      let f = null;
      try { f = this.combatantOfToken(view, cached, id); } catch (e) { f = null; }
      if (!f) continue;
      if (tokenOf.has(f.name)) many.add(f.name); else tokenOf.set(f.name, id);
    }
    for (const n of many) tokenOf.delete(n);
    for (const c of targets) await session.changeHp(c, amount, heal ? "heal" : "damage", tokenOf.get(c.name));
    if (targets.length) new Notice(`${targets.map((c) => c.name).join(", ")}: ${heal ? "+" : "−"}${amount} HP`);
    return targets.length > 0;
  }
  /** Our own small bar over the map (not part of Atlas): group / ungroup the
   *  tokens selected there, without the command palette; in a fight also
   *  damage / heal for the selected fighters (physical dice). */
  drawSelBar(view) {
    const host = view.containerEl || view.contentEl;
    if (!host || !host.ownerDocument) return;
    let bar = this.selBars && this.selBars.get(view);
    let info = null;
    try { info = this.selectionInfo(view); } catch (e) { info = null; }
    let fighters = [];
    try { fighters = this.selectedFighters(view); } catch (e) { fighters = []; }
    try {
      const vr = this.mapRect(view, host);
      if (info && vr && (!vr.width || !vr.height)) info = null, fighters = []; // map tab not shown
    } catch (e) { /* keep */ }
    if (!info && !fighters.length) { if (bar) { bar.addClass("ri-hidden"); bar.riKey = ""; } return; }
    if (!info) info = { kind: "fight", text: fighters.map((c) => c.name).join(", ") };
    // don't rebuild (and lose a half-typed number) when nothing changed
    const lf = this.liveFight && this.liveFight.get(view);
    const key = `${info.kind}|${info.text}|${fighters.map((c) => c.name).join(",")}|${lf && lf.isRunning && lf.isRunning() ? `run:${this.selectedOutsideFight(view, lf)}` : "idle"}`;
    if (bar && bar.riKey === key && !bar.hasClass("ri-hidden")) { this.placeBar(view); return; }
    if (!bar) {
      // In the window's body, over everything (Atlas's own layers can't cover it),
      // placed over the bottom of the map.
      const body = host.ownerDocument.body;
      bar = body && body.createDiv ? body.createDiv({ cls: "ri-atlas-selbar" }) : host.createDiv({ cls: "ri-atlas-selbar" });
      if (!this.selBars) this.selBars = new Map();
      this.selBars.set(view, bar);
    }
    bar.removeClass("ri-hidden");
    bar.riKey = key;
    this.placeBar(view);
    bar.empty();
    const icon = bar.createSpan({ cls: "ri-atlas-selbar-icon" });
    setIcon(icon, info.kind === "fight" ? "swords" : "users");
    bar.createSpan({ cls: "ri-atlas-selbar-text", text: info.text });
    const btn = (label, ic, fn, cta) => {
      const b = bar.createEl("button", { cls: cta ? "mod-cta" : "" });
      setIcon(b.createSpan({ cls: "ri-atlas-selbar-bicon" }), ic);
      b.createSpan({ text: label });
      b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); fn(); };
      b.addEventListener("pointerdown", (e) => e.stopPropagation());
    };
    if (info.kind === "can") btn("Group for initiative", "users", () => this.groupSelected(view), true);
    // start a fight from these tokens (our tracker, not Atlas's), or add them to the running one
    const live = this.liveFight && this.liveFight.get(view);
    const running = !!(live && live.isRunning && live.isRunning());
    const outside = running ? this.selectedOutsideFight(view, live) : (info.kind === "fight" ? 0 : this.selectedCount(view));
    if (outside > 0) btn(running ? `Add to fight (${outside})` : `Roll initiative (${outside})`, running ? "user-plus" : "swords", () => {
      this.fightFromSelection(view).catch((e) => { console.warn("Roll for Initiative: fight from selection", e); new Notice("Couldn't start the fight: " + e.message); });
    }, !running);
    if (info.kind === "group" || (info.kind !== "member" && info.inGroups)) btn("Ungroup", "user-x", () => this.ungroupSelected(view));
    if (info.kind === "member") {
      btn("Select group", "scan", () => { this.selectGroupOfSelected(view); });
      btn("Remove from group", "user-x", () => this.ungroupSelected(view));
    }
    // no fight running: the selected tokens themselves (heroes' sheets too)
    const loose = !running && !fighters.length ? this.selectedTokenIds(view) : [];
    if (fighters.length || loose.length) {
      // physical dice: type what the table rolled
      const hp = bar.createDiv({ cls: "ri-atlas-selbar-hp" });
      if (info.kind !== "fight") hp.createSpan({ cls: "ri-atlas-selbar-sep" });
      const input = hp.createEl("input", { type: "number", cls: "ri-atlas-selbar-amt", attr: { min: "0", placeholder: "HP", "aria-label": "Amount" } });
      for (const ev of ["pointerdown", "keydown", "keyup", "wheel"]) input.addEventListener(ev, (e) => e.stopPropagation());
      const go = (heal) => {
        const v = Number(input.value);
        if (!Number.isFinite(v) || !v) { input.focus(); return; }
        input.value = "";
        if (fighters.length) this.hpFromBar(view, v, heal).catch((err) => console.warn("Roll for Initiative: bar HP", err));
        else this.hpOnTokens(view, loose, v, heal).catch((err) => console.warn("Roll for Initiative: token HP", err));
      };
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(e.shiftKey); } });
      const hbtn = (label, ic, cls, heal) => {
        const b = hp.createEl("button", { cls });
        setIcon(b.createSpan({ cls: "ri-atlas-selbar-bicon" }), ic);
        b.createSpan({ text: label });
        b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); go(heal); };
        b.addEventListener("pointerdown", (e) => e.stopPropagation());
      };
      hbtn("Damage", "sword", "ri-damage", false);
      hbtn("Heal", "heart", "ri-heal", true);
    }
  }
  /** Keep the bar centred over the bottom of its map (the map moves when
   *  sidebars open or close, or the window is resized). */
  placeBar(view) {
    const bar = this.selBars && this.selBars.get(view);
    const host = view.containerEl || view.contentEl;
    if (!bar || !host || !host.ownerDocument) return;
    try {
      const r = this.mapRect(view, host);
      const win = host.ownerDocument.defaultView;
      if (r && r.width && win) {
        bar.style.left = `${Math.round(r.left + r.width / 2)}px`;
        bar.style.bottom = `${Math.round(win.innerHeight - r.bottom + 72)}px`;
      }
    } catch (e) { /* keep the CSS default */ }
  }
  /** Where the map is on screen. Atlas draws into the view's container (its
   *  contentEl can be 0 × 0), so measure the container first. */
  mapRect(view, host) {
    let measured = false;
    for (const el of [view.containerEl, view.contentEl, host]) {
      if (!el || !el.getBoundingClientRect) continue;
      measured = true;
      const r = el.getBoundingClientRect();
      if (r && r.width > 0 && r.height > 0) return r;
    }
    return measured ? { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 } : null; // null: can't tell
  }
  removeSelBars() {
    if (!this.selBars) return;
    for (const [, bar] of this.selBars) bar.remove();
    this.selBars.clear();
  }
  /** A fight started from Atlas: marked groups become one group row each; the
   *  other tokens of those creatures stay one by one. */
  applyMarkedGroups(view, spec, tokenIds) {
    const marks = this.markedGroups(view);
    if (!marks.length) return spec;
    const tokens = view.atlasStore.getState().objects.tokens || {};
    const mc = this.app.metadataCache;
    for (const g of marks) {
      const ids = g.tokens.filter((id) => tokenIds.includes(id));
      if (ids.length < 2) continue;
      const sb = tokens[ids[0]].statblockPath;
      const f = sb && this.app.vault.getAbstractFileByPath(obsidian.normalizePath ? obsidian.normalizePath(sb) : sb);
      if (!(f instanceof TFile)) continue;
      const link = mc.fileToLinktext(f, "", true);
      const entry = spec.creatures.find((c) => c.link === link && !c.marked);
      if (!entry) continue;
      entry.count -= ids.length;
      entry.group = false; // the rest of this creature: one by one
      spec.creatures.push({ count: ids.length, name: f.basename, link, isLink: true, group: ids.length, marked: true });
    }
    spec.creatures = spec.creatures.filter((c) => c.count > 0);
    for (const c of spec.creatures) delete c.marked;
    return spec;
  }

  /** Combat+ for Atlas VTT, if it's on (read only: its settings and the spells it has cast). */
  combatPlus() {
    try {
      const cp = this.app.plugins && this.app.plugins.plugins && this.app.plugins.plugins["atlas-spell-effects"];
      return cp && cp.settings ? cp : null;
    } catch (e) { return null; }
  }
  /** A new area on the map. If it's a spell nobody rolls damage for (a hero's spell while Combat+
   *  rolls for NPCs only, or Combat+'s rolling is off / not installed), ask who in it takes the
   *  damage: Roll for Initiative's area damage window. */
  async onNewArea(view, areaId) {
    if (!this.plugin.settings.areaDamage) return false;
    const st0 = view.atlasStore.getState();
    const area = ((st0.objects || {}).measures || {})[areaId];
    if (!area || area.shape === "ruler" || area.type === "ruler") return false;
    const session = await this.plugin.syncSession();
    if (!session || !session.isRunning()) return false;
    const cur = session.enc.combatants.find((c) => c.current);
    if (!cur) return false;
    const heroTurn = session.disp(cur) === "pc";
    const cp = this.combatPlus();
    let name = "", lasting = false;
    if (cp) {
      const cs = cp.settings;
      // Combat+ rolls this one itself (its card has Apply damage): leave it to Combat+
      if (cs.rolling && (cs.rollWho !== "npcs" || !heroTurn)) return false;
      const rec = cs.areas && cs.areas[areaId];
      const ef = rec && Array.isArray(cp.effects) ? cp.effects.find((e) => e && e.id === rec.effect) : null;
      if (ef) { name = String(ef.name || ""); lasting = !!ef.lasting; }
    }
    if (lasting) return false; // a lasting spell (Spirit Guardians…): its damage comes turn by turn
    // which tokens Atlas counts in the area (it needs a moment to draw it)
    let ids = null;
    for (let i = 0; i < 8 && !ids; i++) {
      await new Promise((r) => setTimeout(r, 150));
      try {
        const svc = view.serviceManager && view.serviceManager.getRendererService && view.serviceManager.getRendererService();
        const rd = svc && svc.getRenderer ? svc.getRenderer() : null;
        const got = rd && typeof rd.tokensInMeasure === "function" ? rd.tokensInMeasure(areaId) : null;
        if (Array.isArray(got)) ids = got.filter((x) => typeof x === "string");
      } catch (e) { ids = null; }
    }
    if (!ids || !ids.length) return false;
    const byName = new Map();
    for (const tid of ids) {
      let c = null;
      try { c = this.combatantOfToken(view, session, tid); } catch (e) { c = null; }
      if (!c) continue;
      if (!byName.has(c.name)) byName.set(c.name, { name: c.name, tokens: [] });
      byName.get(c.name).tokens.push(tid);
    }
    if (!byName.size) return false;
    const action = await this.actionOf(view, session, cur, name);
    return this.damageFor(session, cur, { spell: name, caster: cur.name, casterIsPc: heroTurn, action, hits: [...byName.values()] }, view);
  }

  /** New spells / attacks Combat+ cast at creatures (a bolt like Fire Bolt, or on a creature like
   *  Shocking Grasp, or an animated weapon attack). When Combat+ doesn't roll them (a hero's, with its
   *  rolling for NPCs only or off), they're gathered for a moment and the damage window opens. */
  watchCombatPlus() {
    const cp = this.combatPlus();
    if (!cp || !Array.isArray(cp.effects)) return;
    if (!this.cpSeen) { this.cpSeen = new WeakSet(); for (const e of cp.effects) if (e && typeof e === "object") this.cpSeen.add(e); return; }
    for (const e of cp.effects) {
      if (!e || typeof e !== "object" || this.cpSeen.has(e)) continue;
      this.cpSeen.add(e);
      if (!this.plugin.settings.areaDamage) continue;
      // only looks, not hits: Combat+ 1.15's flourish at the caster's feet (an "on a creature" effect
      // on the caster, named after the spell), condition auras, aiming previews and outlines
      if (e.flourish || e.condition || e.outline || String(e.id || "").startsWith("preview")) continue;
      if (!(e.bolt || e.on) || (e.lasting && !e.on)) continue; // areas come through Atlas's own areas
      if (Number.isFinite(e.started) && Date.now() - e.started > 5000) continue;
      (this.cpPending || (this.cpPending = [])).push(e);
      if (this.cpTimer) clearTimeout(this.cpTimer);
      this.cpTimer = setTimeout(() => { this.cpTimer = null; this.flushCombatPlus().catch((err) => console.warn("Roll for Initiative: Combat+ cast", err)); }, 100);
    }
  }
  /** A click on a statblock's action / spell button: remember whose statblock it was (Combat+ reads the same). */
  noteCaster(e) {
    if (e.button !== 0) return;
    const cp = this.combatPlus();
    if (!cp || typeof cp.tokenOfStatblock !== "function") return;
    const t = e.target;
    if (!t || typeof t.closest !== "function") return;
    const sb = t.closest('.atlas-statblock, .atlas-sb-sheet, .atlas-statblock-preview-window, [class*="statblock"]');
    if (!sb) return;
    const hit = cp.tokenOfStatblock(sb);
    if (hit && hit.id) this.cpCaster = { id: hit.id, at: Date.now() };
  }
  /** The fighter who cast these Combat+ effects: the token whose statblock was clicked, else the token
   *  a bolt starts from, else whoever's turn it is. */
  casterOf(view, session, effects, cur) {
    const toks = ((view && view.atlasStore.getState().objects) || {}).tokens || {};
    const by = (tid) => { try { return tid && toks[tid] ? this.combatantOfToken(view, session, tid) : null; } catch (e) { return null; } };
    // Combat+ 1.15+ names the caster on some effects
    for (const e of effects) {
      const tid = e && (e.caster || e.rollBy);
      if (typeof tid === "string") { const c = by(tid); if (c) return { c, tid }; }
    }
    const first = Math.min(...effects.map((e) => (Number.isFinite(e.started) ? e.started : Date.now())));
    const n = this.cpCaster;
    if (n && first - n.at < 120000 && first >= n.at - 1000) { const c = by(n.id); if (c) return { c, tid: n.id }; }
    for (const e of effects) {
      if (!e.bolt || !e.at) continue;
      let best = null, bd = Infinity;
      for (const [id, t] of Object.entries(toks)) {
        if (!t || t.offMap === true || !Number.isFinite(t.x)) continue;
        const d = Math.hypot(t.x - e.at.x, t.y - e.at.y);
        if (d < bd) { bd = d; best = id; }
      }
      if (best && bd < 40) { const c = by(best); if (c) return { c, tid: best }; }
    }
    return { c: cur, tid: null };
  }
  /** What the caster's action / spell does (from its token's statblock note and the spell note). */
  async actionOf(view, session, caster, name, knownTid) {
    try {
      const map = this.mapping(view, session);
      const tid = knownTid || map.get(caster.name) || ((map.groups && map.groups.get(caster.name)) || [])[0];
      const tok = tid && ((view.atlasStore.getState().objects || {}).tokens || {})[tid];
      const byPath = (p) => {
        if (!p) return null;
        const q = String(p).replace(/^\/+/, "");
        const a = this.app.vault.getAbstractFileByPath(q) || this.app.vault.getAbstractFileByPath(q.endsWith(".md") ? q : `${q}.md`);
        return a instanceof TFile ? a : this.app.metadataCache.getFirstLinkpathDest(q.replace(/\.md$/, ""), session.sourcePath);
      };
      let f = tok ? byPath(tok.statblockPath) : null;
      if (!(f instanceof TFile)) f = this.plugin.atlasCardOf ? this.plugin.atlasCardOf(session, caster) : null;
      if (!(f instanceof TFile) && caster.link) f = byPath(String(caster.link).replace(/^\[\[|\]\]$/g, "").replace(/\|.*$/, ""));
      if (!(f instanceof TFile)) { const r = session.r ? session.r(caster) : null; if (r && r.file instanceof TFile) f = r.file; }
      // last: a monster note named like the row ("Goblin Warrior A", "Bandit 2" -> Goblin Warrior, Bandit)
      if (!(f instanceof TFile)) f = byPath(String(caster.name).replace(/\s+(?:[A-Z]|\d+)$/, ""));
      return await actionInfo(this.app, f, name);
    } catch (e) { return {}; }
  }
  /** Damage from a cast / attack that landed. The window only where the table's dice matter:
   *  - a hero's attack or spell on monsters (the player's damage roll is typed in), or a heal;
   *  - a monster's spell / ability with a save that catches a hero (the player says their save).
   *  Anything else (a monster's plain hit, or a save only monsters make) is applied straight away:
   *  its damage rolled from the statblock, monsters' saves rolled. If something's missing (no
   *  damage dice, no DC) the window opens anyway. */
  async damageFor(session, cur, info, view) {
    const side = (c) => { const d = session.colour(c); return d === "pc" || d === "ally" ? "party" : d; };
    const mine = side(cur);
    const targets = info.hits.map((h) => session.enc.combatants.find((x) => x.name === h.name)).filter(Boolean);
    if (!targets.length) return false;
    const act = info.action || {};
    const hasSave = !!act.ability && !info.heal;
    const heroHit = targets.some((c) => session.disp(c) === "pc");
    let ask;
    if (info.heal) ask = true;
    else if (info.casterIsPc) ask = targets.some((c) => side(c) !== mine); // a hero hitting monsters (not friends)
    else ask = hasSave && heroHit; // a monster: only when a hero has a save to roll
    if (!ask && info.casterIsPc) return false; // a hero hitting only their own side: nothing to ask
    const m = new AreaDamageModal(this.plugin, view, session, info);
    // a monster's / NPC's weapon or spell attack (no save): its attack roll decides who's hit
    const attack = !info.casterIsPc && !hasSave && !info.heal && this.plugin.settings.rollNpcAttacks;
    if (!ask && !info.casterIsPc) console.info("Roll for Initiative: window opened for", info.caster, info.spell, !act.formula ? "- no damage dice found in its statblock" : "- no save DC found", act);
    if (ask || !act.formula || (hasSave && !act.dc)) { if (attack && !ask) await m.rollAttacks(session); m.open(); return true; }
    // straight away: the monster's damage rolled, monsters' saves rolled, applied
    if (attack) await m.rollAttacks(session);
    if (attack && m.rows.every((r) => r.tokens.every((t) => t.outcome === "none"))) {
      new Notice(`${info.caster}: ${info.spell || "attack"} missed ${[...new Set(m.missed)].join(", ")}`);
      return true;
    }
    await m.rollDamage();
    if (hasSave) await m.rollSaves();
    m.amountEl = { value: String(m.amount || 0) };
    m.close = () => {};
    await m.apply();
    return true;
  }
  /** End Combat+'s "click a target" mode (what its Esc / right-click does). */
  endCombatPlusTargeting(cp = this.combatPlus()) {
    try {
      const pl = cp && cp.placing;
      if (pl && typeof pl.stop === "function") { pl.stop(); return true; }
    } catch (e) { /* Combat+ changed: leave it */ }
    return false;
  }
  /** Is this a damage spell, a healing one, or neither (a buff)? From its spell note, else its name. */
  async spellKind(name) {
    const n = String(name || "").replace(/^.*?:\s*/, "").trim();
    const files = n ? notesNamed(this.app, n) : [];
    const spells = files.filter((f) => this.isSpellNote(f));
    if (spells.length) {
      // (several notes can share the name: your spell library's, Combat+'s SRD copy…) the one that says
      for (const f of spells) {
        const fm = (this.app.metadataCache.getFileCache(f) || {}).frontmatter || {};
        const eff = fm["Damage / Effect"] ?? fm["Damage/Effect"] ?? fm.damage_effect;
        if (eff) {
          // "1d8 Lightning", "Fire": damage; "Healing": healing; "Buff", "Warding", "Control": nothing
          const e = String(eff);
          if (/heal|léč/i.test(e)) return "healing";
          if (/\d+d\d+|\b(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)\b/i.test(e)) return "damage";
          return null;
        }
      }
      for (const f of spells) {
        let t = "";
        try { t = await this.app.vault.cachedRead(f); } catch (e) { t = ""; }
        t = t.replace(/^---[\s\S]*?\n---/, "");
        // dice and damage together ("takes 1d10 Fire damage"); a mention ("no damage from…") doesn't count
        if (/\bregains?\b[^.]*\bhit points\b[^.]*\b\d+d\d+|\b\d+d\d+\b[^.]*\bhit points\b[^.]*\bregain/i.test(t)) return "healing";
        if (/\b\d+d\d+\b[^.]{0,60}\bdamage\b/i.test(t)) return "damage";
      }
      return null; // a spell with no damage or healing (Shield, Bless): nothing to apply
    }
    // a weapon / item note (Rapier, Dagger), or no note at all: an attack, so damage
    if (files.length) return "damage";
    return /heal|cure|regenerat|restor|léč/i.test(n) ? "healing" : "damage";
  }
  /** A spell's note (not an item / weapon note): in the character sheet's spell library, or with
   *  a spell's properties (level, school, casting time, Damage / Effect). */
  isSpellNote(f) {
    const fm = (this.app.metadataCache.getFileCache(f) || {}).frontmatter || {};
    const keys = Object.keys(fm).map((k) => k.toLowerCase());
    if (keys.some((k) => /^(damage ?\/ ?effect|damage_effect|school|casting[ _]?time|spell[ _]?level)$/.test(k))) return true;
    if (keys.includes("level") && (keys.includes("components") || keys.includes("duration"))) return true;
    let lib = "";
    try { lib = String((this.plugin.bridge && this.plugin.bridge.sheetPlugin && this.plugin.bridge.sheetPlugin.settings && this.plugin.bridge.sheetPlugin.settings.spellLibraryFolder) || ""); } catch (e) { lib = ""; }
    return !!lib && f.path.startsWith(lib.replace(/\/+$/, "") + "/");
  }
  async flushCombatPlus() {
    const list = (this.cpPending || []).splice(0);
    if (!list.length) return false;
    const cp = this.combatPlus();
    const session = await this.plugin.syncSession();
    if (!cp || !session || !session.isRunning()) return false;
    const cur = session.enc.combatants.find((c) => c.current);
    if (!cur) return false;
    const cs = cp.settings;
    // Combat+ stays in "click more targets" until a right-click or Esc, and while it does it eats
    // the clicks over the map, so our window couldn't be used: end it, the same as pressing Esc
    // (several quick clicks, a Magic Missile's darts, all land first: we wait until they stop)
    this.endCombatPlusTargeting(cp);
    const byName = new Map();
    for (const e of list) (byName.get(e.name) || byName.set(e.name, []).get(e.name)).push(e);
    for (const [name, effects] of byName) {
      const kind = await this.spellKind(name);
      if (!kind) continue;
      const hits = new Map();
      let view = null;
      for (const e of effects) {
        const v = this.mapViews().find((x) => { try { return x.atlasStore.getState().mapPath === e.map; } catch (err) { return false; } }) || this.mapViews()[0];
        if (!v) continue;
        view = v;
        const toks = (v.atlasStore.getState().objects || {}).tokens || {};
        let tid = e.on && e.token ? e.token : null;
        if (!tid && e.bolt && e.at && Number.isFinite(e.dir)) {
          // a bolt: from the caster, this many feet that way; the token at its end is the target
          const st = v.atlasStore.getState();
          const cell = (st.grid && st.grid.size) || 70;
          const ppf = cell / 5;
          const end = { x: e.at.x + Math.cos(e.dir) * e.size * ppf, y: e.at.y + Math.sin(e.dir) * e.size * ppf };
          let best = null, bd = Infinity;
          for (const [id, t] of Object.entries(toks)) {
            if (!t || t.offMap === true || !Number.isFinite(t.x)) continue;
            const d = Math.hypot(t.x - end.x, t.y - end.y);
            if (d < bd && d <= cell * Math.max(1, Number(t.size) || 1)) { bd = d; best = id; }
          }
          tid = best;
        }
        if (!tid) continue;
        let c = null;
        try { c = this.combatantOfToken(v, session, tid); } catch (err) { c = null; }
        if (!c) continue;
        if (!hits.has(c.name)) hits.set(c.name, { name: c.name, tokens: [] });
        if (!hits.get(c.name).tokens.includes(tid)) hits.get(c.name).tokens.push(tid);
      }
      if (!hits.size) continue;
      const who = this.casterOf(view, session, effects, cur);
      const caster = who.c;
      const heroCast = session.disp(caster) === "pc";
      if (cs.rolling && (cs.rollWho !== "npcs" || !heroCast)) continue; // Combat+ rolls these itself
      const action = await this.actionOf(view, session, caster, name, who.tid);
      await this.damageFor(session, caster, { spell: name, caster: caster.name, casterIsPc: heroCast, action, hits: [...hits.values()], heal: kind === "healing", noSave: !action.ability }, view);
    }
    return true;
  }

  /** A token's current HP on any open map (undefined: not found / no HP). */
  tokenHpOf(id) {
    for (const v of this.mapViews()) {
      try {
        const t = ((v.atlasStore.getState().objects || {}).tokens || {})[id];
        const hp = t && ((t.resources || {}).hp || {}).current;
        if (Number.isFinite(hp)) return hp;
      } catch (e) { /* closing */ }
    }
    return undefined;
  }

  /** A fight from tokens picked on the map: every creature with two or more tokens that aren't in a
   *  marked group fights as one group (one row), so a whole map makes the shortest tracker. Player
   *  characters are never grouped; marked groups stay as they were marked. */
  autoGroupSpec(spec) {
    if (!this.plugin.settings.atlasAutoGroup) return spec;
    for (const c of spec.creatures) {
      const marked = typeof c.group === "number" && c.group > 1;
      // (a token with no statblock note has no HP to share: those stay one by one)
      if (!marked && (c.count || 1) >= 2 && c.isLink !== false) c.group = c.count;
    }
    return spec;
  }

  /** Pair combatants with tokens on this map (kept stable once paired). */
  mapping(view, session) {
    const rec = this.views.get(view);
    const key = `${rec ? rec.viewId : "v"}|${this.fightKey(session)}`;
    if (!this.maps.has(key)) this.maps.set(key, new Map());
    const map = this.maps.get(key);
    const tokens = view.atlasStore.getState().objects.tokens || {};
    const live = (id) => tokens[id] && tokens[id].offMap !== true;
    const names = new Set(session.enc.combatants.map((c) => c.name));
    for (const [n, id] of [...map]) if (!names.has(n) || !live(id)) map.delete(n);
    if (!this.groupMaps.has(key)) this.groupMaps.set(key, new Map());
    const gmap = this.groupMaps.get(key);
    const groupNames = new Set(session.enc.combatants.filter((c) => session.isGroup(c)).map((c) => c.name));
    for (const [n, list] of [...gmap]) {
      if (!groupNames.has(n)) { gmap.delete(n); continue; }
      gmap.set(n, list.filter(live));
    }
    map.groups = gmap;
    const used = new Set([...map.values(), ...[...gmap.values()].flat()]);
    // a fight started from tokens picked on the map links to those tokens only
    const fk = this.fightKey(session);
    const FT = this.plugin.settings.atlasFightTokens || (this.plugin.settings.atlasFightTokens = {});
    if (!FT[fk] && this.pendingFight && this.pendingFight.view === view && Date.now() - this.pendingFight.at < 60000) {
      FT[fk] = this.pendingFight.ids.slice();
      this.pendingFight = null;
      const keys = Object.keys(FT);
      while (keys.length > 10) delete FT[keys.shift()];
      this.plugin.saveSettings();
    }
    const allowed = Array.isArray(FT[fk]) ? new Set(FT[fk]) : null;
    const free = Object.values(tokens).filter((t) => t && t.offMap !== true && t.kind === "character" && !used.has(t.id) && (!allowed || allowed.has(t.id)));
    const take = (t) => { used.add(t.id); free.splice(free.indexOf(t), 1); return t.id; };
    const norm = (s) => String(s || "").trim().toLowerCase();
    const samePath = (a, b) => !!a && !!b && norm(decodeURIComponent(a)) === norm(decodeURIComponent(b));
    const sheets = this.plugin.combatantIndex().filter((x) => x.pc);
    // A group row takes as many tokens of its creature as it has members:
    // a group marked on the map first, else any free tokens of that creature.
    const marks = this.markedGroups(view);
    const marked = new Set(marks.flatMap((g) => g.tokens));
    const liveFights = new Set([this.fightKey(session), ...this.plugin.linkState().fights.filter((r) => r && r.path).map((r) => `${r.path}#${r.id || ""}`)]);
    let pairsChanged = false;
    for (const c of session.enc.combatants) {
      if (!session.isGroup(c) || (gmap.get(c.name) || []).length) continue;
      const r = session.r(c);
      if (!r.path) continue;
      const pairKey = `${this.fightKey(session)}|${c.name}`;
      const fits = (g) => g.tokens.every((id) => free.some((t) => t.id === id)) && samePath(tokens[g.tokens[0]].statblockPath, r.path);
      // A mark paired with a fight that's over (each new fight gets a new id)
      // is free again; one that had this row's name / size is preferred.
      const rowOf = (x) => String(x.pair || "").slice(String(x.pair || "").lastIndexOf("|") + 1);
      const open = (x) => !x.pair || !liveFights.has(String(x.pair).slice(0, String(x.pair).lastIndexOf("|")));
      const g = marks.find((x) => x.pair === pairKey && fits(x))
        || marks.find((x) => open(x) && fits(x) && rowOf(x) === c.name && x.tokens.length === c.group)
        || marks.find((x) => open(x) && fits(x) && x.tokens.length === c.group)
        || marks.find((x) => open(x) && fits(x));
      if (!g) continue;
      gmap.set(c.name, g.tokens.slice(0, c.group).map((id) => take(free.find((t) => t.id === id))));
      if (g.pair !== pairKey) {
        const all = this.plugin.settings.atlasGroups[this.mapPathOf(view)] || [];
        const saved = all.find((x) => x.id === g.id);
        if (saved) { saved.pair = pairKey; pairsChanged = true; }
      }
    }
    if (pairsChanged) this.plugin.saveSettings();
    for (const c of session.enc.combatants) {
      if (!session.isGroup(c)) continue;
      const r = session.r(c);
      if (!r.path) continue;
      const list = gmap.get(c.name) || [];
      const base = norm(c.name.replace(/\s+\d+$/, ""));
      if (list.length && marks.some((g) => g.tokens.includes(list[0]))) continue; // a marked group stays as marked
      const cands = free.filter((t) => samePath(t.statblockPath, r.path) && !marked.has(t.id))
        .sort((a, b) => (norm(a.name).startsWith(base) ? 0 : 1) - (norm(b.name).startsWith(base) ? 0 : 1) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true }) || String(a.id).localeCompare(String(b.id)));
      while (list.length < c.group && cands.length) list.push(take(cands.shift()));
      gmap.set(c.name, list);
    }
    for (const c of session.enc.combatants) {
      if (map.has(c.name)) continue;
      if (c.group) continue; // groups are paired above
      const r = session.r(c);
      let tok = null;
      if (r.kind === "creature" && r.path) {
        const cands = free.filter((t) => samePath(t.statblockPath, r.path) && !marked.has(t.id));
        tok = cands.find((t) => norm(t.name) === norm(c.name)) || cands[0] || null;
      } else if (r.kind === "sheet") {
        // the token's statblock is this character's Atlas.md (sheet 1.8+), else match by name / image
        tok = free.find((t) => {
          if (!t.statblockPath) return false;
          const f = this.app.vault.getAbstractFileByPath(obsidian.normalizePath ? obsidian.normalizePath(t.statblockPath) : t.statblockPath);
          const main = f instanceof TFile && this.plugin.bridge.sheetOfCompanion ? this.plugin.bridge.sheetOfCompanion(f) : null;
          return !!main && main.path === r.path;
        }) || free.find((t) => {
          const m = matchSheet(sheets.filter((s) => s.file.path === r.path), [t.name, imageBaseName(t.imagePath)]);
          return !!m;
        }) || null;
      } else {
        tok = free.find((t) => norm(t.name) === norm(c.name)) || free.find((t) => norm(t.name) === norm(c.name.replace(/\s+\d+$/, ""))) || null;
      }
      if (tok) map.set(c.name, take(tok));
    }
    return map;
  }

  async tick() {
    if (this.busy) return;
    if (!this.plugin.settings.atlasSync || !this.installed) return;
    const views = this.mapViews();
    for (const v of [...this.views.keys()]) if (!views.includes(v)) {
      try { this.views.get(v).unsub(); } catch (e) { /* */ }
      this.views.delete(v);
      const bar = this.selBars && this.selBars.get(v);
      if (bar) { bar.remove(); this.selBars.delete(v); }
      this.setTurnRing(v, null);
    }
    if (!views.length) return;
    // Watch every open map even when no fight is running, so Atlas's own
    // "Start fight" can start one here.
    for (const v of views) this.attach(v);
    this.busy = true;
    try {
      const session = await this.plugin.syncSession();
      if (!session) { if (this.liveFight) this.liveFight.clear(); this.clearTurnRings(); for (const v of views) this.drawSelBar(v); return; }
      const ids = await this.loadConditionIds();
      for (const v of views) { this.push(v, session, ids); this.drawSelBar(v); }
    } catch (e) {
      console.warn("Roll for Initiative: Atlas sync failed", e);
    } finally {
      this.busy = false;
    }
  }

  /** At a token's first contact with the fight: keep the HP it already has instead of the fight's? */
  adoptsTokenHp(session, c, s, hp) {
    if (!this.plugin.settings.atlasKeepTokenHp && this.plugin.settings.atlasKeepTokenHp !== undefined) return false;
    if (!Number.isFinite(hp.current) || s.hp === undefined || hp.current >= s.hp) return false;
    if (session.isLive && session.isLive(c)) return true; // the sheet says more: the token was hurt before the fight
    return Number.isFinite(hp.max) && hp.current < hp.max; // a monster's token that's hurt
  }
  /** Read the kept token HP into the fight (once the push that found it is done). */
  adoptSoon(view) {
    if (this.adoptTimer) return;
    this.adoptTimer = setTimeout(async () => {
      this.adoptTimer = null;
      try { await this.pull(view); } catch (e) { console.warn("Roll for Initiative: token HP", e); }
      this.adopting = null;
    }, 50);
  }

  push(view, session, ids) {
    const store = view.atlasStore;
    (this.liveFight || (this.liveFight = new Map())).set(view, session);
    const map = this.mapping(view, session);
    if (!map.size && ![...map.groups.values()].some((l) => l.length)) return;
    this.pushing = true;
    // what was pushed in an earlier fight doesn't count: a new fight meets its tokens afresh
    const fk = this.fightKey(session);
    const mine = (id) => { const r = this.pushed.get(id); return r && r.fight === fk ? r : undefined; };
    try {
      const S = () => store.getState();
      // HP + conditions
      for (const c of session.enc.combatants) {
        const id = map.get(c.name);
        if (!id) continue;
        const tok = S().objects.tokens[id];
        if (!tok) continue;
        const s = session.stat(c);
        const res = tok.resources || {};
        const hp = res.hp || {};
        // HP the GM just changed on the map and the plugin hasn't read yet: leave it be (it gets
        // taken over a moment later) - writing the tracker's number over it would undo the edit
        let seenHp = mine(id);
        // first time this token meets the fight: damage it took before the fight stays. A hurt
        // monster token keeps its HP; a hero's token lower than the sheet writes that to the sheet.
        if (!seenHp && this.adoptsTokenHp(session, c, s, hp)) {
          seenHp = { hp: s.hp, max: hp.max, fight: fk };
          this.pushed.set(id, seenHp);
          (this.adopting || (this.adopting = new Set())).add(id);
          this.adoptSoon(view);
        }
        const mapEdited = !!seenHp && hp.current !== undefined && hp.current !== seenHp.hp;
        // HP just typed on the token of a hero whose sheet hasn't been read back yet: the token is right
        const hold = this.mapHold && this.mapHold.get(id);
        let held = false;
        if (hold) {
          if (Date.now() > hold.until || s.hp === hold.hp || s.hp !== hold.from) this.mapHold.delete(id);
          else held = true;
        }
        if (mapEdited) this.editPending = true;
        else if (held) { /* wait for the sheet */ }
        else if (s.hp !== undefined && (hp.current !== s.hp || (s.maxHp !== undefined && hp.max !== s.maxHp))) {
          if (Number.isFinite(hp.current) && s.hp > hp.current) console.info(`Roll for Initiative: ${c.name}'s token ${hp.current} → ${s.hp} (from the ${this.plugin.settings.syncPlayers && session.isLive && session.isLive(c) ? "character sheet" : "fight"})`);
          S().updateToken(id, { resources: { ...res, hp: { ...hp, current: s.hp, max: s.maxHp ?? hp.max ?? s.hp } } });
        }
        const want = new Set();
        for (const cond of s.conditions || []) {
          const cid = ids.get(String(cond.name).toLowerCase());
          if (cid) want.add(cid);
        }
        const exhId = ids.get("exhaustion");
        const have = new Set(tok.conditions || []);
        for (const cid of want) if (!have.has(cid) && typeof S().setTokensCondition === "function") S().setTokensCondition([id], cid, true);
        for (const cid of have) {
          if (cid === exhId) continue;
          const known = [...ids.values()].includes(cid);
          if (known && !want.has(cid) && typeof S().setTokensCondition === "function") S().setTokensCondition([id], cid, false);
        }
        if (exhId && typeof S().setTokensConditionValue === "function") {
          const lvl = s.exhaustion || 0;
          const on = (S().objects.tokens[id].conditions || []).includes(exhId);
          if (lvl > 0 && (!on || ((S().objects.tokens[id].conditionValues || {})[exhId] !== lvl))) S().setTokensConditionValue([id], exhId, lvl);
          else if (!lvl && on && typeof S().setTokensCondition === "function") S().setTokensCondition([id], exhId, false);
        }
        const after = S().objects.tokens[id];
        this.pushed.set(id, {
          fight: fk,
          hp: mapEdited ? seenHp.hp : ((after.resources || {}).hp || {}).current,
          max: mapEdited ? seenHp.max : ((after.resources || {}).hp || {}).max,
          conds: new Set(after.conditions || []),
        });
      }
      // groups: the pool spread over the group's tokens, conditions on each
      for (const c of session.enc.combatants) {
        const list = map.groups.get(c.name);
        if (!list || !list.length) continue;
        const s = session.stat(c);
        const each = s.each;
        if (!each || s.hp === undefined) continue;
        const toks = list.map((id) => S().objects.tokens[id]);
        if (toks.some((t) => !t)) continue;
        // first time these tokens meet the fight: tokens hurt before it take that off the pool
        if (list.every((id) => !mine(id)) && toks.some((t) => { const h = (t.resources || {}).hp || {}; return Number.isFinite(h.current) && Number.isFinite(h.max) && h.current < h.max; })) {
          list.forEach((id) => { this.pushed.set(id, { hp: each, max: each, group: c.name, fight: fk }); (this.adopting || (this.adopting = new Set())).add(id); });
          this.adoptSoon(view);
          this.editPending = true;
          continue;
        }
        // fewer tokens than members: the members off the map fall first, so
        // the tokens are the last ones standing
        const visible = Math.max(0, Math.min(each * list.length, s.hp));
        // a token of this group edited on the map and not read yet: don't spread the pool over it
        const mapEdited = list.some((tid, i) => { const seen = mine(tid); const cur = (((toks[i].resources || {}).hp || {}).current); return !!seen && cur !== undefined && cur !== seen.hp; });
        if (mapEdited) this.editPending = true;
        // the token the GM just hit (if any) is the one that takes the damage
        const focus = this.plugin.hitFocus && this.plugin.hitFocus.get(c.name);
        const fresh = focus && Date.now() - focus.at < 5000;
        const pref = fresh && focus.id ? list.indexOf(focus.id) : -1;
        // several tokens hit at once (an area): each loses what it took, then the pool settles the rest
        let curHp = toks.map((t) => (((t.resources || {}).hp || {}).current));
        const perHit = fresh && focus.per ? list.some((id) => focus.per.has(id)) : false;
        if (perHit) curHp = curHp.map((h, i) => (focus.per.has(list[i]) ? Math.max(0, Math.min(each, Number.isFinite(h) ? h : each) - focus.per.get(list[i])) : h));
        const want = mapEdited ? null : spreadGroupHp(curHp, visible, each, pref);
        if (!mapEdited && focus && (pref >= 0 || perHit || Date.now() - focus.at >= 5000)) this.plugin.hitFocus.delete(c.name);
        const wantConds = new Set();
        for (const cond of s.conditions || []) { const cid = ids.get(String(cond.name).toLowerCase()); if (cid) wantConds.add(cid); }
        list.forEach((id, i) => {
          const tok = S().objects.tokens[id];
          const res = tok.resources || {};
          const hp = res.hp || {};
          if (want && Number.isFinite(hp.current) && want[i] > hp.current) console.info(`Roll for Initiative: ${c.name} (group) token ${i + 1}: ${hp.current} → ${want[i]} (pool ${s.hp}, ${list.length} tokens of ${each} HP)`);
          if (want && (hp.current !== want[i] || hp.max !== each)) S().updateToken(id, { resources: { ...res, hp: { ...hp, current: want[i], max: each } } });
          const have = new Set(tok.conditions || []);
          if (typeof S().setTokensCondition === "function") {
            for (const cid of wantConds) if (!have.has(cid)) S().setTokensCondition([id], cid, true);
            for (const cid of have) if ([...ids.values()].includes(cid) && !wantConds.has(cid)) S().setTokensCondition([id], cid, false);
          }
          const after = S().objects.tokens[id];
          this.pushed.set(id, { hp: want ? ((after.resources || {}).hp || {}).current : (mine(id) || {}).hp, max: each, conds: new Set(after.conditions || []), group: c.name, fight: fk });
        });
      }
      // initiative order / turn / round
      const enc = session.enc;
      const ini = S().initiative;
      if (!ini || !Array.isArray(ini.entries)) return;
      if (!session.isRunning()) { this.setTurnRing(view, null); this.clearMarkLayers(view); }
      if (session.isRunning()) {
        const tokensOf = (c) => (map.has(c.name) ? [map.get(c.name)] : (map.groups.get(c.name) || []));
        const ordered = enc.combatants.filter((c) => tokensOf(c).length && !c.off);
        const slots = []; // [combatant, tokenId] in our order
        for (const c of ordered) for (const id of tokensOf(c)) slots.push([c, id]);
        // Atlas's own initiative tracker is only filled when asked for
        // (Settings → Atlas VTT); otherwise the fight runs in ours alone
        const useTracker = !!this.plugin.settings.atlasTracker;
        for (const [c, id] of useTracker ? slots : []) {
          const entry = S().initiative.entries.find((e) => e.tokenId === id);
          const s = session.stat(c);
          if (!entry) {
            const tok = S().objects.tokens[id];
            S().addToInitiative({
              tokenId: id,
              name: map.has(c.name) ? c.name : (tok && tok.name) || c.name,
              initiative: c.init ?? 0,
              awaitingInitiative: c.init === undefined,
              initiativeModifier: s.mod ?? 0,
              imagePath: tok && tok.imagePath,
              isNPC: !c.player,
              ...(tok && tok.statblockPath ? { statblockPath: tok.statblockPath } : {}),
            });
          } else if (c.init !== undefined && entry.initiative !== c.init) {
            S().updateInitiativeEntry(entry.id, { initiative: c.init, awaitingInitiative: false });
          }
        }
        // same order as ours
        if (useTracker) slots.forEach(([, id], i) => {
          const entries = S().initiative.entries;
          const from = entries.findIndex((e) => e.tokenId === id);
          if (from >= 0 && from !== i && typeof S().reorderInitiative === "function") S().reorderInitiative(from, i);
        });
        const cur = enc.combatants.find((c) => c.current);
        if (!cur) this.setTurnRing(view, null);
        this.updateMarkLayers(view, session, enc, tokensOf, cur);
        // a group's turn: its first token still standing (else its first token)
        let curTok = null;
        if (cur) {
          const list = tokensOf(cur);
          curTok = list.find((id) => ((((S().objects.tokens[id] || {}).resources || {}).hp || {}).current ?? 1) > 0) || list[0] || null;
        }
        const curIdx = curTok ? S().initiative.entries.findIndex((e) => e.tokenId === curTok) : -1;
        // the turn moved on: bring that token into view
        const turnKey = `${this.fightKey(session)}|${enc.round}|${cur ? cur.name : ""}`;
        // whose turn it is: a ring around its token, or around every token of a
        // group, that stays for the whole turn (the tokens stay free to use)
        if (curTok && this.plugin.settings.atlasTurnRing) this.setTurnRing(view, tokensOf(cur));
        else this.setTurnRing(view, null);
        if (curTok && this.plugin.settings.atlasFollowTurn && (this.lastTurn || (this.lastTurn = new Map())).get(view) !== turnKey) {
          this.lastTurn.set(view, turnKey);
          const all = tokensOf(cur);
          const standing = all.filter((id) => S().objects.tokens[id] && ((((S().objects.tokens[id] || {}).resources || {}).hp || {}).current ?? 1) > 0);
          const targets = standing.length ? standing : [curTok];
          if (this.followsTurnOf(view, session, cur, targets)) this.centerOn(view, targets);
        }
        const i2 = S().initiative;
        if (useTracker && (!i2.isActive || i2.round !== enc.round || i2.currentIndex !== curIdx)) {
          try {
            store.setState((d) => {
              d.initiative.isActive = true;
              d.initiative.round = enc.round;
              d.initiative.currentIndex = curIdx;
              d.initiative.entries.forEach((e, j) => { e.isActive = j === curIdx; });
            });
          } catch (e) {
            // Fallback without setState: flag the active entry only.
            for (const e2 of S().initiative.entries) S().updateInitiativeEntry(e2.id, { isActive: e2.tokenId === curTok });
          }
        }
      } else if (this.plugin.settings.atlasTracker && ini.isActive && typeof S().endCombat === "function") {
        S().endCombat();
      }
    } finally {
      this.pushing = false;
      if (this.editPending) {
        this.editPending = false;
        if (this.pullTimer) clearTimeout(this.pullTimer);
        this.pullTimer = setTimeout(() => this.pull(view), 120);
      }
    }
  }

  /** Something changed on the map: bring HP / conditions the GM changed
   *  there back into the fight (and onto character sheets). */
  async pull(view) {
    if (!this.plugin.settings.atlasSync) return;
    const session = await this.plugin.syncSession();
    if (!session || !this.views.has(view)) return;
    const ids = await this.loadConditionIds();
    const byId = new Map([...ids].map(([n, id]) => [id, n]));
    const map = this.mapping(view, session);
    const tokens = view.atlasStore.getState().objects.tokens;
    // fighters who lost HP on the map in this one go (Combat+'s "Apply damage" on a spell's area,
    // for example): if that hits the caster's own side, the GM is asked whether it should
    const hits = [];
    // a group: HP taken (or healed) on any of its tokens moves the pool by that much
    for (const c of session.enc.combatants) {
      const list = map.groups.get(c.name);
      if (!list || !list.length) continue;
      let delta = 0;
      const eachHp = session.stat(c).each;
      // a token can't hold less than 0 or more than its max, so an overkill (or an over-heal) moves
      // the pool by what the token actually lost or gained - not by the full number typed in
      const held = (v) => Math.max(0, Math.min(eachHp ?? Infinity, v));
      for (const id of list) {
        const tok = tokens[id];
        const last = this.pushed.get(id);
        if (!tok || !last) continue;
        const now = ((tok.resources || {}).hp || {}).current;
        if (now === undefined || now === last.hp) continue;
        delta += held(now) - held(last.hp);
        last.hp = now;
      }
      const pool = session.stat(c).hp;
      if (delta && pool !== undefined) {
        const to = Math.max(0, Math.min(c.maxHp ?? Infinity, pool + delta));
        const kept = this.adopting && list.some((id) => this.adopting.has(id)); // HP from before the fight, not a hit
        if (to < pool && !kept) hits.push({ name: c.name, lost: pool - to });
        await session.setHpFromMap(c, to);
      }
    }
    for (const c of session.enc.combatants) {
      const id = map.get(c.name);
      const tok = id && tokens[id];
      const last = id && this.pushed.get(id);
      if (!tok || !last) continue;
      const hp = (tok.resources || {}).hp || {};
      if (hp.current !== undefined && hp.current !== last.hp) {
        const was = session.stat(c).hp;
        if (was !== undefined && hp.current < was && !(this.adopting && this.adopting.has(id))) hits.push({ name: c.name, lost: was - Math.max(0, hp.current) });
        last.hp = hp.current;
        // a hero's sheet is written now but read back a moment later: till then the tracker still
        // shows the old number, and that mustn't be written back over the token
        if (session.isLive && session.isLive(c)) (this.mapHold || (this.mapHold = new Map())).set(id, { hp: hp.current, from: was, until: Date.now() + 5000 });
        await session.setHpFromMap(c, hp.current, hp.max !== last.max ? hp.max : undefined);
        last.max = hp.max;
      }
      const now = new Set(tok.conditions || []);
      const added = [...now].filter((x) => !last.conds.has(x));
      const removed = [...last.conds].filter((x) => !now.has(x));
      last.conds = now;
      for (const cid of added) { const n = byId.get(cid); if (n && n !== "exhaustion") await session.addCondition(c, capitalize(n)); }
      for (const cid of removed) { const n = byId.get(cid); if (n && n !== "exhaustion") await session.removeCondition(c, capitalize(n)); }
    }
    if (hits.length >= 2) this.askFriendlyFire(session, hits);
  }

  /** Several fighters lost HP on the map at once (an area spell applied by Combat+ for Atlas VTT,
   *  or any other tool that changes token HP): when some of them are on the caster's side (the
   *  fighter whose turn it is) or neutral NPCs, ask whether they really take it. */
  askFriendlyFire(session, hits) {
    if (!this.plugin.settings.askFriendlyFire || !session.isRunning()) return false;
    const cur = session.enc.combatants.find((c) => c.current);
    if (!cur) return false;
    const side = (c) => { const d = session.colour(c); return d === "pc" || d === "ally" ? "party" : d; };
    const mine = side(cur);
    const rows = hits.map((h) => ({ ...h, c: session.enc.combatants.find((x) => x.name === h.name) })).filter((h) => h.c);
    const own = rows.filter((h) => side(h.c) === mine || side(h.c) === "neutral");
    if (!own.length) return false;
    new FriendlyFireModal(this.plugin, session, cur, rows, own).open();
    return true;
  }
}

/** Every note with this name (a spell can be in your library and in Combat+'s SRD folder): the
 *  one Obsidian links to first, then the rest. */
function notesNamed(app, name) {
  const out = [];
  const first = app.metadataCache.getFirstLinkpathDest(name, "");
  if (first instanceof TFile) out.push(first);
  try {
    const low = String(name).toLowerCase();
    for (const f of app.vault.getMarkdownFiles()) if (f !== first && String(f.basename).toLowerCase() === low) out.push(f);
  } catch (e) { /* no vault list (tests) */ }
  return out;
}

/** What a creature's action or spell does, read from its statblock note (the monster's note, or a
 *  hero's Atlas card note) and the spell's own note: the damage dice, the save (ability + DC) and
 *  whether a save halves it. Anything not found is left out. */
async function actionInfo(app, statblockFile, name) {
  const out = {};
  const clean = String(name || "").replace(/^.*?:\s*/, "").replace(/\s*\(.*?\)\s*$/, "").trim();
  if (!clean) return out;
  const norm = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const want = norm(clean);
  let obj = null;
  if (statblockFile instanceof TFile) {
    try {
      const text = await app.vault.cachedRead(statblockFile);
      const body = extractStatblock(text);
      if (body !== null) { try { obj = parseYaml(body); } catch (e) { obj = null; } if (!obj || typeof obj !== "object") obj = looseYaml(body); }
    } catch (e) { obj = null; }
    if (!obj) obj = (app.metadataCache.getFileCache(statblockFile) || {}).frontmatter || null;
  }
  const ABS = { str: "str", strength: "str", dex: "dex", dexterity: "dex", con: "con", constitution: "con", int: "int", intelligence: "int", wis: "wis", wisdom: "wis", cha: "cha", charisma: "cha" };
  const readText = (t) => {
    t = String(t || "");
    const sv = /\bDC\s*(\d+)\s+(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma|Str|Dex|Con|Int|Wis|Cha)\b/i.exec(t)
      || /\b(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma)\s+Saving Throw:?\s*DC\s*(\d+)/i.exec(t);
    if (sv) {
      const a = /^\d+$/.test(sv[1]) ? sv[2] : sv[1];
      const dc = /^\d+$/.test(sv[1]) ? sv[1] : sv[2];
      out.ability = out.ability || ABS[a.toLowerCase()];
      out.dc = out.dc || Number(dc);
    } else {
      const ab = /\b(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma)\s+saving throw/i.exec(t);
      if (ab && !out.ability) out.ability = ABS[ab[1].toLowerCase()];
    }
    if (/half as much|half damage|half the damage|Success:\s*Half/i.test(t)) out.half = true;
    if (out.bonus === undefined) {
      const ab = /Attack(?: Roll)?:?[_*\s]*([+-−]\s*\d+)/i.exec(t) || /([+-−]\s*\d+)\s*to hit/i.exec(t);
      if (ab) out.bonus = Number(ab[1].replace("−", "-").replace(/\s+/g, ""));
    }
    if (!out.formula) {
      const hit = /Hit:\s*(?:\d+\s*)?\(?\s*(\d+d\d+(?:\s*[+-]\s*\d+)?)\s*\)?\s*([A-Za-z]+)?/i.exec(t) || /(\d+d\d+(?:\s*[+-]\s*\d+)?)\s*\)?\s*([A-Za-z]+)?\s+damage/i.exec(t);
      if (hit) { out.formula = hit[1].replace(/\s+/g, ""); if (hit[2] && !/^(damage|plus)$/i.test(hit[2])) out.type = out.type || hit[2]; }
    }
  };
  if (obj && typeof obj === "object") {
    const lists = ["actions", "bonus_actions", "reactions", "legendary_actions", "traits", "spells", "mythic_actions", "lair_actions"];
    for (const key of lists) {
      const list = Array.isArray(obj[key]) ? obj[key] : [];
      for (const e of list) {
        if (!e || typeof e !== "object" || norm(e.name) !== want) continue;
        if (e.damage && !out.formula) { const f = String(e.damage).replace(/\s+/g, ""); if (/\d/.test(f)) out.formula = f; }
        if (e.attack !== undefined && out.bonus === undefined) { const b = toInt(String(e.attack).replace("−", "-")); if (b !== undefined) out.bonus = b; }
        if (e.type && !out.type) out.type = String(e.type);
        readText(e.desc ?? e.description ?? e.text ?? (Array.isArray(e.entries) ? e.entries.join(" ") : ""));
      }
    }
    // a spellcaster's DC for its spells
    if (!out.dc) {
      const dc = toInt(obj.spell_save_dc) ?? (() => { const m = /spell save DC\s*(\d+)/i.exec(JSON.stringify(obj)); return m ? Number(m[1]) : undefined; })();
      if (dc) out.casterDc = dc;
    }
  }
  // the spell's own notes: their damage and their save (all notes of that name, the first that has it wins)
  for (const sf of notesNamed(app, clean)) {
    const fm = (app.metadataCache.getFileCache(sf) || {}).frontmatter || {};
    const eff = fm["Damage / Effect"] ?? fm["Damage/Effect"] ?? fm.damage_effect;
    if (eff && !out.formula) { const m = /(\d+d\d+(?:\s*[+-]\s*\d+)?)\s*([A-Za-z]+)?/.exec(String(eff)); if (m) { out.formula = m[1].replace(/\s+/g, ""); if (m[2] && !/heal/i.test(m[2])) out.type = out.type || m[2]; } }
    const saveProp = fm.Save ?? fm.save ?? fm["Saving Throw"];
    if (saveProp && !out.ability) { const a = /(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma|STR|DEX|CON|INT|WIS|CHA)/i.exec(String(saveProp)); if (a) out.ability = ABS[a[1].toLowerCase()]; }
    try { readText(await app.vault.cachedRead(sf)); } catch (e) { /* unreadable */ }
  }
  if (!out.dc && out.ability && out.casterDc) out.dc = out.casterDc;
  return out;
}

/** A spell's area on the map: everyone in it, the damage the player rolled, saves (monsters'
 *  rolled here, players say theirs), Full / Half / None per creature, then Apply. */
/** Put a damage window in the top right corner of the Atlas map's own pane (not over the sidebar);
 *  kept there when the window resizes. No map open: the top right of the screen. */
function placeOverMap(modal, plugin, view) {
  const place = () => {
    try {
      const atlas = plugin.atlas;
      const v = view && view.containerEl ? view : atlas && atlas.mapViews ? atlas.mapViews().find((x) => x.containerEl && x.containerEl.isShown && x.containerEl.isShown()) || atlas.mapViews()[0] : null;
      const r = v && v.containerEl && v.containerEl.getBoundingClientRect();
      if (!r || !r.width) return;
      const header = v.containerEl.querySelector && v.containerEl.querySelector(".view-header");
      const top = r.top + (header ? header.getBoundingClientRect().height : 0) + 12;
      const right = Math.max(8, window.innerWidth - r.right + 16);
      modal.modalEl.style.margin = `${Math.round(top)}px ${Math.round(right)}px 0 0`;
      modal.modalEl.style.maxHeight = `${Math.max(200, Math.round(r.bottom - top - 16))}px`;
      modal.modalEl.style.width = `min(440px, ${Math.max(260, Math.round(r.width - 32))}px)`;
    } catch (e) { /* stays in the corner of the screen */ }
  };
  place();
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("resize", place);
    const close = modal.onClose;
    modal.onClose = function () { window.removeEventListener("resize", place); if (close) close.call(this); };
  }
}

class AreaDamageModal extends Modal {
  constructor(plugin, view, session, info) {
    super(plugin.app);
    this.plugin = plugin;
    this.view = view;
    this.ref = { sourcePath: session.sourcePath, id: session.enc.id || "" };
    this.info = info;
    const act = info.action || {};
    this.ability = info.heal ? "none" : act.ability || (info.noSave ? "none" : "dex");
    this.dc = act.dc || undefined;
    this.halfOnSave = act.half !== undefined ? !!act.half : !info.noSave;
    this.heal = !!info.heal;
    this.formula = act.formula || "";
    this.damageType = act.type || "";
    // one row per fighter; a group's row has one entry per token caught in the area
    this.rows = info.hits.map((h) => {
      const c = session.enc.combatants.find((x) => x.name === h.name);
      const player = !!(c && session.disp(c) === "pc");
      const group = !!(c && session.isGroup(c));
      const st = c ? session.stat(c) : {};
      return { name: h.name, player, group, side: c ? session.colour(c) : "enemy", saves: st.saves || {},
        tokens: h.tokens.map((id) => ({ id, outcome: "full", roll: null })) };
    });
  }
  onOpen() {
    this.modalEl.addClass("ri-area-modal");
    this.containerEl.addClass("ri-corner-modal"); // top right of the map, no dimming: the map stays in view
    placeOverMap(this, this.plugin, this.view);
    this.draw();
    // a monster's (or NPC's) damage: rolled straight away from its dice; a hero's: the player rolls
    if (this.formula && !this.info.casterIsPc) this.rollDamage();
  }
  async rollDamage() {
    if (!this.formula) return;
    const [v] = await this.plugin.rollMany([{ kind: this.heal ? "heal" : "damage", formula: this.formula, label: `${this.info.spell || "Damage"}${this.damageType ? ` (${this.damageType})` : ""}` }]);
    if (Number.isFinite(v)) { this.amount = v; if (this.amountEl) this.amountEl.value = String(v); }
  }
  /** A monster's / NPC's attack: d20 + bonus against each target token's AC. Natural 20 = critical. */
  async rollAttacks(session) {
    const bonus = Number((this.info.action || {}).bonus);
    if (!Number.isFinite(bonus)) return false;
    const reqs = [];
    const slots = [];
    for (const row of this.rows) {
      const c = session ? session.enc.combatants.find((x) => x.name === row.name) : null;
      const ac = c ? Number(session.stat(c).ac) : NaN;
      for (const t of row.tokens) {
        reqs.push({ kind: "attack", formula: `1d20${bonus ? signed(bonus) : ""}`, mod: bonus, label: `${this.info.caster}: ${this.info.spell || "attack"} vs ${row.name}${Number.isFinite(ac) ? ` (AC ${ac})` : ""}` });
        slots.push({ t, ac, row });
      }
    }
    if (!reqs.length) return false;
    const vals = await this.plugin.rollMany(reqs);
    let crit = false;
    this.missed = [];
    slots.forEach(({ t, ac, row }, i) => {
      const total = Number(vals[i]);
      const nat = total - bonus;
      const hit = nat >= 20 || (nat > 1 && (!Number.isFinite(ac) || total >= ac));
      t.roll = { total, attack: true, hit, crit: nat >= 20 };
      t.outcome = !hit ? "none" : nat >= 20 ? "crit" : "full";
      if (nat >= 20) crit = true;
      if (!hit) this.missed.push(row.name);
    });
    if (crit) {
      // the damage dice once more (not the bonus)
      const dice = (this.formula.match(/\d*d\d+/gi) || []).join("+");
      if (dice) { const [v] = await this.plugin.rollMany([{ kind: "damage", formula: dice, label: `${this.info.spell || "Attack"}: critical dice` }]); this.critExtra = Number.isFinite(v) ? v : 0; }
    }
    return true;
  }
  /** A player's own save roll typed in: saved or not, against the DC. */
  setPlayerSave(row, value) {
    const v = Number(value);
    for (const t of row.tokens) {
      if (!Number.isFinite(v) || value === "") { t.roll = null; continue; }
      const dc = Number(this.dc);
      const saved = dc ? v >= dc : false;
      t.roll = { total: v, saved, typed: true };
      if (dc) t.outcome = saved ? (this.halfOnSave ? "half" : "none") : "full";
    }
  }
  draw() {
    const { contentEl } = this;
    contentEl.empty();
    const { spell, caster } = this.info;
    const n = this.rows.reduce((a, r) => a + r.tokens.length, 0);
    contentEl.createEl("h3", { text: `${spell || "Spell area"}: ${this.heal ? "who gets the healing?" : "who takes the damage?"}` });
    contentEl.createEl("p", { cls: "ri-area-sub", text: `${caster}'s turn · ${this.info.noSave ? `${n} target${n === 1 ? "" : "s"}` : `${n} in the area`}` });
    const top = contentEl.createDiv({ cls: "ri-area-top" });
    const mode = top.createEl("button", { cls: "ri-area-mode", text: this.heal ? "Healing" : "Damage", attr: { "aria-label": "Switch damage / healing" } });
    mode.onclick = () => { this.heal = !this.heal; if (this.heal) this.ability = "none"; this.draw(); };
    this.amountEl = top.createEl("input", { type: "number", cls: "ri-area-amount", attr: { min: "0", placeholder: "rolled" } });
    if (this.amount !== undefined) this.amountEl.value = String(this.amount);
    this.amountEl.oninput = () => { this.amount = Number(this.amountEl.value); };
    if (this.formula) {
      const rb = top.createEl("button", { cls: "ri-area-dice", text: `${this.info.casterIsPc ? "or roll" : "Reroll"} ${this.formula}${this.damageType ? ` ${this.damageType}` : ""}` });
      rb.onclick = () => this.rollDamage();
    }
    const sv = top.createEl("select", { cls: "dropdown ri-area-ability" });
    for (const ab of ["none", ...ABILITIES]) { const o = sv.createEl("option", { text: ab === "none" ? "No save" : `${ab.toUpperCase()} save` }); o.value = ab; }
    sv.value = this.ability;
    sv.onchange = () => { this.ability = sv.value; this.draw(); };
    if (this.heal) sv.addClass("ri-hidden");
    if (this.ability !== "none" && !this.heal) {
      top.createSpan({ text: "DC" });
      const dc = top.createEl("input", { type: "number", cls: "ri-area-dc", attr: { min: "1", placeholder: "DC" } });
      if (this.dc) dc.value = String(this.dc);
      dc.oninput = () => { this.dc = Number(dc.value); };
      dc.onchange = () => { for (const row of this.rows) if (row.player && row.tokens[0].roll && row.tokens[0].roll.typed) this.setPlayerSave(row, row.tokens[0].roll.total); this.draw(); };
      const half = top.createEl("label", { cls: "ri-area-half" });
      const hb = half.createEl("input", { type: "checkbox" });
      hb.checked = this.halfOnSave;
      hb.onchange = () => { this.halfOnSave = hb.checked; };
      half.createSpan({ text: "Half on a save" });
      const roll = top.createEl("button", { text: "Roll monsters' saves" });
      roll.onclick = () => this.rollSaves();
    }
    const list = contentEl.createDiv({ cls: "ri-area-list" });
    for (const row of this.rows) {
      const el = list.createDiv({ cls: `ri-area-row ri-side-${row.side}` });
      const left = el.createDiv({ cls: "ri-area-who" });
      left.createSpan({ cls: "ri-area-name", text: row.name });
      if (row.group) left.createSpan({ cls: "ri-area-count", text: `${row.tokens.length} in the area` });
      const rolls = row.tokens.filter((t) => t.roll);
      if (row.player && this.ability !== "none" && !this.heal) {
        // the player rolls their save at the table and says the total
        const inp = left.createEl("input", { type: "number", cls: "ri-area-save", attr: { placeholder: `${this.ability.toUpperCase()} save`, "aria-label": `${row.name}'s save roll` } });
        const typed = row.tokens[0].roll && row.tokens[0].roll.typed ? row.tokens[0].roll.total : "";
        inp.value = typed === "" ? "" : String(typed);
        inp.onchange = () => { this.setPlayerSave(row, inp.value); this.draw(); };
        if (rolls.length) left.createSpan({ cls: "ri-area-rolls", text: rolls[0].roll.saved ? "saved" : this.dc ? "failed" : "" });
      } else if (rolls.length) left.createSpan({ cls: "ri-area-rolls", text: rolls.map((t) => (t.roll.attack ? `${t.roll.total} ${t.roll.crit ? "crit" : t.roll.hit ? "hit" : "miss"}` : `${t.roll.total}${t.roll.saved ? " ✓" : " ✗"}`)).join(" · ") });
      const seg = el.createDiv({ cls: "ri-area-seg" });
      const all = (o) => row.tokens.every((t) => t.outcome === o);
      const opts = this.heal ? [["full", "Heal"], ["none", "Not"]] : this.info.noSave && this.ability === "none" ? [["full", "Hit"], ["half", "Half"], ["none", "Miss"]] : [["full", "Full"], ["half", "Half"], ["none", "None"]];
      for (const [o, label] of opts) {
        const b = seg.createEl("button", { text: label, cls: all(o) || (o === "full" && row.tokens.every((t) => t.outcome === "crit")) ? "is-active" : "" });
        b.onclick = () => { for (const t of row.tokens) t.outcome = o; this.draw(); };
      }
    }
    const btns = contentEl.createDiv({ cls: "modal-button-container" });
    const ok = btns.createEl("button", { cls: "mod-cta", text: "Apply" });
    ok.onclick = () => this.apply();
    const no = btns.createEl("button", { text: "Nobody" });
    no.onclick = () => this.close();
    setTimeout(() => { try { this.amountEl.focus(); } catch (e) { /* closed */ } }, 30);
  }
  /** Each monster token in the area rolls its own save (players say theirs: Full / Half). */
  async rollSaves() {
    const dc = Number(this.dc);
    if (!dc) { new Notice("Type the spell's save DC first."); return; }
    const ab = this.ability;
    const reqs = [];
    const slots = [];
    for (const row of this.rows) {
      if (row.player) continue;
      const mod = row.saves[ab] ?? 0;
      for (const t of row.tokens) { reqs.push({ kind: "save", formula: `1d20${mod ? signed(mod) : ""}`, mod, label: `${row.name}: ${ab.toUpperCase()} save` }); slots.push(t); }
    }
    if (!reqs.length) return;
    const vals = await this.plugin.rollMany(reqs);
    slots.forEach((t, i) => {
      const total = vals[i];
      const saved = total >= dc;
      t.roll = { total, saved };
      t.outcome = saved ? (this.halfOnSave ? "half" : "none") : "full";
    });
    this.draw();
  }
  async apply() {
    const amount = Math.max(0, Math.round(Number(this.amountEl && this.amountEl.value)));
    if (!amount) { new Notice(this.heal ? "Type the healing that was rolled." : "Type the damage that was rolled."); return; }
    this.close();
    const session = await this.plugin.findSession(this.ref);
    if (!session) return;
    const atlas = this.plugin.atlas;
    const of = (o) => (o === "crit" ? amount + (this.critExtra || 0) : o === "full" ? amount : o === "half" ? Math.floor(amount / 2) : 0);
    const done = [];
    for (const row of this.rows) {
      const c = session.enc.combatants.find((x) => x.name === row.name);
      if (!c) continue;
      if (this.heal) {
        const amt = row.tokens.some((t) => t.outcome !== "none") ? amount : 0;
        if (!amt) continue;
        await session.changeHp(c, amt, "heal");
        done.push(`${row.name} +${amt}`);
        continue;
      }
      if (row.group) {
        // each goblin in the area loses its own share, never more than it has left
        const per = new Map();
        let total = 0;
        for (const t of row.tokens) {
          const left = atlas ? atlas.tokenHpOf(t.id) : undefined;
          const lose = Math.min(of(t.outcome), left === undefined ? Infinity : Math.max(0, left));
          if (lose > 0) { per.set(t.id, lose); total += lose; }
        }
        if (!total) continue;
        (this.plugin.hitFocus || (this.plugin.hitFocus = new Map())).set(c.name, { per, at: Date.now() });
        await session.changeHp(c, total, "damage");
        done.push(`${row.name} −${total}`);
      } else {
        const amt = of(row.tokens[0].outcome);
        if (!amt) continue;
        await session.changeHp(c, amt, "damage");
        done.push(`${row.name} −${amt}`);
      }
    }
    const missed = [...new Set(this.missed || [])].map((n) => `${n} missed`);
    if (done.length || missed.length) new Notice(`${this.info.spell || "Area"}: ${[...done, ...missed].join(", ")}`);
  }
  onClose() { this.contentEl.empty(); }
}

/** "Area damage hit your own side": the fighters on the caster's side (and neutral NPCs) that a
 *  multi-creature hit on the map just damaged; the ones unticked get their HP back. */
class FriendlyFireModal extends Modal {
  constructor(plugin, session, caster, rows, own) {
    super(plugin.app);
    this.plugin = plugin;
    this.ref = { sourcePath: session.sourcePath, id: session.enc.id || "" };
    this.caster = caster.name;
    this.rows = rows;
    this.own = own;
    this.keep = new Map(own.map((h) => [h.name, true]));
  }
  onOpen() {
    const { contentEl } = this;
    this.modalEl.addClass("ri-ff-modal");
    this.containerEl.addClass("ri-corner-modal"); // top right of the map, no dimming: the map stays in view
    placeOverMap(this, this.plugin, this.view);
    contentEl.empty();
    contentEl.createEl("h3", { text: "Area damage hit your own side" });
    const total = this.rows.length;
    contentEl.createEl("p", { cls: "ri-ff-intro", text: `${total} creatures lost HP at once on the map. These are on ${this.caster}'s side or neutral. Who really takes the damage?` });
    const list = contentEl.createDiv({ cls: "ri-ff-list" });
    for (const h of this.own) {
      const row = list.createEl("label", { cls: "ri-ff-row" });
      const cb = row.createEl("input", { type: "checkbox" });
      cb.checked = true;
      cb.onchange = () => this.keep.set(h.name, cb.checked);
      row.createSpan({ cls: "ri-ff-name", text: h.name });
      row.createSpan({ cls: "ri-ff-lost", text: `−${h.lost} HP` });
    }
    const others = this.rows.filter((h) => !this.own.includes(h));
    if (others.length) contentEl.createEl("p", { cls: "ri-ff-others", text: `Also hit: ${others.map((h) => `${h.name} −${h.lost}`).join(", ")}` });
    const btns = contentEl.createDiv({ cls: "modal-button-container" });
    const ok = btns.createEl("button", { cls: "mod-cta", text: "Apply" });
    ok.onclick = () => this.finish(false);
    const none = btns.createEl("button", { text: "None of them" });
    none.onclick = () => this.finish(true);
  }
  /** Unticked (or all, with `undoAll`) get back what they lost. */
  async finish(undoAll) {
    this.close();
    const back = this.own.filter((h) => undoAll || !this.keep.get(h.name));
    if (!back.length) return;
    const session = (await this.plugin.findSession(this.ref)) || null;
    if (!session) return;
    for (const h of back) {
      const c = session.enc.combatants.find((x) => x.name === h.name);
      if (c) await session.changeHp(c, h.lost, "heal");
    }
    new Notice(`Damage taken back: ${back.map((h) => h.name).join(", ")}`);
  }
  onClose() { this.contentEl.empty(); }
}

class AtlasEncounterModal extends SuggestModal {
  constructor(app, list, onPick) {
    super(app);
    this.list = list;
    this.onPick = onPick;
    this.setPlaceholder("Atlas encounter…");
  }
  getSuggestions(q) {
    const s = q.toLowerCase();
    return this.list.filter((e) => `${e.name} ${e.collection}`.toLowerCase().includes(s));
  }
  renderSuggestion(e, el) {
    el.addClass("ri-suggest");
    el.createSpan({ cls: "ri-suggest-name", text: e.name });
    el.createSpan({ cls: "ri-suggest-kind", text: `${e.collection} · ${e.count} token${e.count === 1 ? "" : "s"}` });
  }
  onChooseSuggestion(e) {
    this.onPick(e);
  }
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

class InitiativeSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  /** Settings → Other system: a ready-made preset, or your own rules. */
  genericSettings(containerEl) {
    const p = this.plugin;
    const gp = genericProfile(p.settings.generic);
    const save = async (patch, redraw) => {
      p.settings.generic = { ...genericProfile(p.settings.generic), ...patch };
      p.resetCaches();
      await p.saveSettings();
      if (redraw) this.display();
    };
    new Setting(containerEl).setName("Other system").setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "Pick a preset to start from, then change anything to fit your table. Monsters and NPCs are read from their ```statblock``` or note properties; player characters are notes with type: player (or in the players folder) and their HP is written back to the note.",
    });
    new Setting(containerEl).setName("Preset").setDesc("Loads that system's initiative, names, properties and conditions (your changes below are replaced).").addDropdown((d) => {
      for (const [id, pr] of Object.entries(GENERIC_PRESETS)) d.addOption(id, pr.name);
      d.setValue(gp.preset in GENERIC_PRESETS ? gp.preset : "custom").onChange(async (v) => {
        if (v === "custom") return save({ preset: "custom" }, true);
        p.settings.generic = genericPreset(v);
        p.resetCaches();
        await p.saveSettings();
        this.display();
      });
    });
    const text = (name, desc, key, ph) => new Setting(containerEl).setName(name).setDesc(desc).addText((t) =>
      t.setPlaceholder(ph || "").setValue(gp[key] ?? "").onChange(async (v) => save({ [key]: v.trim(), preset: "custom" })));
    text("System name", "Shown in the settings and the tracker.", "label", "Other system");

    new Setting(containerEl).setName("Initiative").setHeading();
    new Setting(containerEl).setName("How turns are ordered").addDropdown((d) => {
      d.addOption("roll", "Everyone rolls (formula + modifier)");
      d.addOption("fixed", "Fixed: highest stat first, no roll (Call of Cthulhu: DEX)");
      d.addOption("side", "Side initiative: one roll for the party, one for the enemies (OSR)");
      d.addOption("cards", "Action cards: a card each, high card first (Savage Worlds)");
      d.addOption("spotlight", "Spotlight: no order, you pick who acts (Daggerheart)");
      d.setValue(gp.init).onChange(async (v) => save({ init: v, preset: "custom" }, true));
    });
    if (gp.init === "roll" || gp.init === "side") text("Roll", gp.init === "side" ? "The die each side rolls (1d6)." : "\"mod\" is the creature's modifier: 1d20+mod, 2d6+mod, 1d10+mod.", "formula", gp.init === "side" ? "1d6" : "1d20+mod");
    if (gp.init === "roll" || gp.init === "fixed") {
      text("Initiative property", gp.init === "fixed" ? "The stat that sets the order (dex)." : "Where the modifier is: a statblock or note property (initiative, perception, dex).", "initProp", "initiative");
      if (gp.init === "roll") new Setting(containerEl).setName("That property is").addDropdown((d) => {
        d.addOption("no", "A modifier (+2)");
        d.addOption("yes", "An ability score (14 → +2)");
        d.addOption("auto", "Either (over 5 counts as a score)");
        d.setValue(gp.scoreToMod).onChange(async (v) => save({ scoreToMod: v, preset: "custom" }));
      });
    }
    if (gp.init === "side" || gp.init === "cards") new Setting(containerEl).setName("New roll every round").setDesc(gp.init === "cards" ? "Deal new cards at the top of every round." : "Both sides roll again at the top of every round.").addToggle((t) =>
      t.setValue(!!gp.everyRound).onChange(async (v) => save({ everyRound: v, preset: "custom" })));

    new Setting(containerEl).setName("Health and armour").setHeading();
    text("Health is called", "HP, Wounds, Stress…", "hpLabel", "HP");
    text("Health property", "Maximum health in a statblock or note (hp).", "hpProp", "hp");
    text("Current health property", "Players' current health in their note (hp_current).", "hpCurrentProp", "hp_current");
    text("Armour is called", "AC, Defense, Toughness, Evasion…", "armorLabel", "AC");
    text("Armour property", "ac, defense, toughness, armor…", "armorProp", "ac");
    new Setting(containerEl).setName("Armour soaks damage").setDesc("On: the armour value comes off each hit (Call of Cthulhu armour). Off: armour is only shown.").addToggle((t) =>
      t.setValue(!!gp.soak).onChange(async (v) => save({ soak: v, preset: "custom" })));
    text("At 0 health", "Condition added at 0 and removed when health comes back (Down, Dying, Incapacitated). Empty: none.", "zero", "Down");

    new Setting(containerEl).setName("Conditions").setDesc("Comma separated. The first five are the quick buttons.").addTextArea((t) => {
      t.inputEl.rows = 4;
      t.inputEl.addClass("ri-setting-wide");
      t.setValue(gp.conditions).onChange(async (v) => save({ conditions: v, preset: "custom" }));
    });

    new Setting(containerEl).setName("Player characters").setHeading();
    const provs = (p.sheetProviders || []).map((x) => x.name || x.id);
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: provs.length
        ? `Connected character sheet plugins: ${provs.join(", ")}. Their characters are read (and changed) through the plugin.`
        : "No character sheet plugin has connected. Sheet plugins can share their characters through Roll for Initiative's API (registerSheetProvider); until then, player characters are read from their notes as set below.",
    });
    new Setting(containerEl).setName("Sheet source").setDesc("Where player characters keep their numbers in their notes.").addDropdown((d) => {
      for (const [id, src] of Object.entries(SHEET_SOURCES)) d.addOption(id, src.name);
      d.addOption("block", "Another code block (name below)");
      const cur = Object.entries(SHEET_SOURCES).find(([, src]) => src.sheetBlock === (gp.sheetBlock || ""));
      d.setValue(cur ? cur[0] : "block").onChange(async (v) => {
        if (v === "block") return save({ sheetBlock: gp.sheetBlock || "character" }, true);
        const src = { ...SHEET_SOURCES[v] };
        delete src.name;
        if (v === "properties") Object.assign(src, { hpProp: GENERIC_DEFAULT.hpProp, hpCurrentProp: GENERIC_DEFAULT.hpCurrentProp, conditionsProp: "conditions" });
        await save(src, true);
      });
    });
    if (gp.sheetBlock) text("Code block", "The name after the ``` of the block that holds the character's numbers (YAML). Property names above can be paths into it: hp.value, stats.ac. A value like 24/30 is read as current / maximum.", "sheetBlock", "character");
    text("Conditions property", gp.sheetBlock ? "Where the conditions list is in the block (conditions, conditions.value)." : "The note property with the conditions list.", "conditionsProp", "conditions");
    const folder = (name, desc, key, ph) => new Setting(containerEl).setName(name).setDesc(desc).addText((t) =>
      t.setPlaceholder(ph).setValue(p.settings[key] || "").onChange(async (v) => { p.settings[key] = v.trim(); p.resetCaches(); await p.saveSettings(); }));
    folder("Players folder", "Notes here are player characters (live-synced). Notes with type: player work anywhere.", "playersFolder", "Players");
    folder("NPC folder", "Notes here start out neutral (yellow). Notes with type: npc work anywhere.", "npcFolder", "NPC");
    new Setting(containerEl).setName("Live-sync player characters").setDesc("Read and write health and conditions on player notes.").addToggle((t) =>
      t.setValue(!!p.settings.syncPlayers).onChange(async (v) => { p.settings.syncPlayers = v; await p.saveSettings(); }));
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    const p = this.plugin;
    const toggle = (name, desc, key) =>
      new Setting(containerEl).setName(name).setDesc(desc).addToggle((t) =>
        t.setValue(!!p.settings[key]).onChange(async (v) => { p.settings[key] = v; await p.saveSettings(); }));

    new Setting(containerEl)
      .setName("Game system")
      .setDesc("Which rules the tracker uses in this vault: initiative die, armor, conditions, wounds, death saves and difficulty.")
      .addDropdown((d) => {
        for (const sys of Object.values(SYSTEMS)) d.addOption(sys.id, sys.name);
        d.addOption("generic", "Other system (Pathfinder, Shadowdark, Call of Cthulhu, Savage Worlds, Daggerheart…)");
        d.setValue(p.sys.id).onChange(async (v) => {
          p.settings.system = v;
          p.resetCaches();
          await p.saveSettings();
          this.display();
        });
      });

    if (p.sys.id === "generic") this.genericSettings(containerEl);
    else if (p.sys.id === "cpred") {
      new Setting(containerEl).setName("Cyberpunk RED notes").setHeading();
      containerEl.createEl("p", {
        cls: "setting-item-description",
        text: "Initiative 1d10 + REF · armor as SP head / body (ablates on penetrating hits, head hits ×2) · Seriously / Mortally Wounded applied from HP · Death Saves under BODY. Players and NPCs keep their stats in note properties: hp, ref, body, dex, sp_head, sp_body (players also hp_current, role, rank).",
      });
      const folder = (name, desc, key, ph) => new Setting(containerEl).setName(name).setDesc(desc).addText((t) =>
        t.setPlaceholder(ph).setValue(p.settings[key] || "").onChange(async (v) => { p.settings[key] = v.trim(); p.resetCaches(); await p.saveSettings(); }));
      folder("Players folder", "Notes here are player characters: live-synced (HP, SP, conditions, death saves are written back). Notes with type: player work anywhere.", "playersFolder", "Players");
      folder("NPC folder", "Notes here start out neutral (yellow). Notes with type: npc work anywhere.", "npcFolder", "4. NPC");
      toggle("Live-sync player characters", "Read and write HP, SP, conditions and death saves on player notes.", "syncPlayers");
    } else {
      new Setting(containerEl).setName("Character sheet").setHeading();
      const sheet = p.bridge.sheetPlugin;
      containerEl.createEl("p", {
        cls: "setting-item-description",
        text: sheet
          ? `Connected to One DnD Character Sheet. Party groups and the monster library come from its settings (data folder: ${p.bridge.dataFolder}).`
          : "One DnD Character Sheet isn't enabled - player characters will be tracked inside the block instead of live.",
      });
      toggle("Live-sync player characters", "HP, temp HP, AC, conditions and death saves are read from and written to the character sheet.", "syncPlayers");
    }

    new Setting(containerEl).setName("Combat").setHeading();
    if (p.sys.id === "dnd5e") toggle("Roll monster HP", "Roll hit points from the statblock's hit dice instead of using the average.", "rollHp");
    toggle("Group initiative", "Creatures added together (2x [[Goblin]]) share one initiative roll.", "groupInitiative");
    toggle("Ask players for initiative", "Roll opens a window to type each player's roll. Off: players keep the initiative already in the block, anyone without one is rolled (like Quick Initiative).", "askPlayerInitiative");
    toggle("Always reroll players", "Roll ignores players' existing initiative and rolls for them too.", "autoRollPlayers");
    toggle("Skip monsters at 0 HP", "Next turn skips monsters that are down. Players are never skipped (death saves).", "skipDown");
    if (p.sys.id === "dnd5e") toggle("Concentration at a glance", "Creatures with the Concentrating condition get a purple badge and are listed at the top of the tracker. When one takes damage, a card shows the Constitution save DC with a \"Roll CON save\" button (the bonus comes from the character sheet or the statblock) and tells you whether they keep concentration. At 0 HP concentration ends by itself.", "concentrationReminder");
    if (p.sys.id === "dnd5e") toggle("Show encounter difficulty", "2024 XP budget from party levels and monster CR.", "showDifficulty");
    toggle("Open sidebar when combat starts", "Rolling initiative in a note also shows it in the sidebar.", "openSidebarOnStart");
    toggle("End combat when all enemies are down", "Marks the initiative as ended as soon as every enemy (red) is at 0 HP. Off: end it yourself with the ■ button.", "autoEnd");

    new Setting(containerEl).setName("Armies & minions (groups)").setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "A group is one initiative row for many identical creatures with a shared HP pool (HP each × how many). Make one with the 👥 button on an encounter card (creatures with a count above 1), by typing \"40 gob group\" in the add box, or by right-clicking creatures in a fight → Fight as one group. Damage comes off the pool; Area hits several members at once.",
    });
    const numSetting = (name, desc, key, ph) => new Setting(containerEl).setName(name).setDesc(desc).addText((t) => {
      t.inputEl.type = "number";
      t.setPlaceholder(ph).setValue(p.settings[key] ? String(p.settings[key]) : "").onChange(async (v) => {
        const n = parseInt(v, 10);
        p.settings[key] = Number.isFinite(n) && n > 1 ? n : 0;
        await p.saveSettings();
      });
    });
    numSetting("Group size", "When a creature is run as a group, split it into groups of this many (50 goblins with 10 = 5 groups of 10). Empty = everyone in one group. Each card can still pick its own size from the 👥 button.", "defaultGroupSize", "everyone");
    numSetting("Group automatically from", "Creatures with at least this count start as a group on encounter cards (e.g. 8). Empty = never; turn it on per creature with the 👥 button.", "autoGroupFrom", "off");
    toggle("Show casualties", "Float a −1 / −3 over a group's HP bar when members go down (and +N when they get back up).", "showCasualties");

    new Setting(containerEl).setName("Rolled damage and healing").setHeading();
    toggle("Ask who takes rolled damage / healing", "During a fight, a damage or healing roll opens \"Who takes the damage?\" - click a creature (or tick several) and the HP is taken off or added. Works with the Game Master Interactive Screen's dice tray, character sheet roll buttons and Fantasy Statblocks (through Dice Roller).", "askDamageTarget");

    new Setting(containerEl).setName("Player screen").setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: p.screenPlugin
        ? "TTRPG Tools - Player Screen is enabled. Use the monitor button in the tracker (or the \"Show initiative on player screen\" command): your players see the order, turns, conditions and groups live - never HP numbers or AC, and nothing you've hidden."
        : "Install and enable \"TTRPG Tools - Player Screen\" to show the initiative to your players on a second screen.",
    });
    toggle("Show monsters' concentration on the player screen", "Off (default): players only see their own characters' Concentrating badge - concentration is silent in the fiction, they only see the spell's effect.", "playerScreenMonsterConc");
    new Setting(containerEl)
      .setName("Health bars on the player screen")
      .setDesc("The coloured bar under each name (it shows how hurt someone is, never the numbers).")
      .addDropdown((d) => {
        d.addOption("all", "Everyone");
        d.addOption("players", "Player characters only");
        d.addOption("none", "Nobody");
        d.setValue(p.settings.playerScreenBars || "all").onChange(async (v) => { p.settings.playerScreenBars = v; await p.saveSettings(); });
      });

    new Setting(containerEl).setName("Encounters").setHeading();
    new Setting(containerEl)
      .setName("Encounters folder")
      .setDesc("Where new combat encounter notes go (the swords icon in the left ribbon, or the \"New encounter note\" command). Empty = the vault root.")
      .addText((t) => t.setPlaceholder("Encounters").setValue(p.settings.encounterFolder || "").onChange(async (v) => {
        p.settings.encounterFolder = v.trim();
        await p.saveSettings();
      }))
      .addButton((b) => b.setButtonText("New combat").onClick(() => new CombatWizardModal(p).open()));

    new Setting(containerEl).setName("Atlas VTT").setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: p.atlas && p.atlas.installed
        ? "Atlas VTT is installed. Encounter cards can import Atlas encounters, and a running fight can mirror onto open Atlas maps."
        : "Atlas VTT isn't enabled - these options do nothing until it is.",
    });
    toggle("Live-sync with open Atlas maps", "While a fight runs: initiative order, current turn, round, HP and conditions go onto the matching map tokens, and HP / conditions changed on the map come back (to character sheets too). Uses Atlas internals - if an Atlas update changes them, turn this off.", "atlasSync");
    toggle("Use Atlas's initiative tracker too", "Off (default): the fight runs in Roll for Initiative only, and Atlas's own tracker is left alone; HP and conditions still sync to the tokens. Start a fight by selecting tokens on the map and pressing Roll initiative on the bar. On: the order, turn and round are also written into Atlas's tracker.", "atlasTracker");
    toggle("Group the same creatures automatically", "Roll initiative from tokens selected on the map: every creature with two or more tokens fights as one group (one row with a shared HP pool), so even a whole map makes a short tracker. Groups you marked on the map stay as marked; player characters are never grouped. Off: unmarked tokens fight one by one.", "atlasAutoGroup");
    toggle("Damage from spell areas on the map", "When a spell's area lands on the Atlas map during a hero's turn and nothing rolls its damage (Combat+ for Atlas VTT rolling for NPCs only, or not rolling, or an area you draw yourself), a window lists everyone inside it: type the damage the player rolled, roll the monsters' saves, set Full / Half / None, Apply. Lasting spells (Spirit Guardians…) don't ask.", "areaDamage");
    toggle("Roll monsters' and NPCs' attacks", "When a monster or NPC attacks a creature through Combat+ for Atlas VTT, roll its attack (d20 + its to-hit bonus) against each target's AC: a hit takes the rolled damage, a natural 20 adds the damage dice again, a miss takes nothing. Off: every attack hits. Heroes' attacks are never rolled here: the player rolls at the table and types the damage.", "rollNpcAttacks");
    toggle("Ask when area damage hits your own side", "When several fighters lose HP on the map at once (for example a Fireball applied by Combat+ for Atlas VTT) and some of them are on the side of whoever's turn it is, or neutral NPCs, a window asks which of them really take it. The ones you untick get their HP back.", "askFriendlyFire");
    toggle("Mark whose turn it is", "A glowing ring around the token whose turn it is on the open Atlas map; on a group's turn, around every standing token of the group. It stays for the whole turn, and the tokens can still be selected and moved one by one.", "atlasTurnRing");
    toggle("Glow around the tokens on the players' window (experimental)", "While a fight runs, Atlas's player window shows a thin soft band of colour around every fighter's token: heroes blue, enemies red, allies green, NPCs yellow. Only on tokens the players can see (not hidden, not in fog or darkness); never on your own map.", "atlasFactionGlow");
    toggle("Turn ring on the players' window (experimental)", "When it's a hero's turn, the glowing ring shows around that hero's token on Atlas's player window too. It never shows on enemies, allies or NPCs, and only where the players can see the token.", "atlasPlayerRing");
    toggle("Keep the tokens' HP when a fight starts", "Tokens hurt before the fight start it hurt: a monster's token keeps its HP, and a hero's token lower than the character sheet writes that to the sheet. Off: everyone starts with the HP from their statblock or sheet.", "atlasKeepTokenHp");
    new Setting(containerEl)
      .setName("Center the map on whose turn it is")
      .setDesc("When the turn moves on, the open Atlas map pans to that creature's token, or to the middle of a group's tokens (the zoom stays as it is). The player window shows your map, so panning to a monster the players can't see would show them where it is: by default only heroes' turns move the map.")
      .addDropdown((d) => {
        d.addOption("off", "Never");
        d.addOption("heroes", "Heroes' turns only");
        d.addOption("seen", "Heroes, and creatures the players can see");
        d.addOption("all", "Every turn (shows hidden creatures' places to the players)");
        d.setValue(p.settings.atlasFollowTurn ? p.settings.atlasFollowWho || "heroes" : "off").onChange(async (v) => {
          p.settings.atlasFollowTurn = v !== "off";
          if (v !== "off") p.settings.atlasFollowWho = v;
          await p.saveSettings();
        });
      });
    toggle("Atlas \"Start fight\" starts Roll for Initiative", "When Atlas adds an encounter to its initiative tracker (Start fight / Add to initiative), the same fight starts here: rolled, in the sidebar and the Roll Initiative note. A single token added mid-fight joins the running fight.", "atlasStartsRoll");
    new Setting(containerEl)
      .setName("Atlas folder")
      .setDesc("Where Atlas keeps its library in this vault.")
      .addText((t) => t.setPlaceholder("atlas-vtt").setValue(p.settings.atlasFolder).onChange(async (v) => {
        p.settings.atlasFolder = v.trim() || "atlas-vtt";
        p.atlas.conditionIds = null;
        await p.saveSettings();
      }));

    new Setting(containerEl).setName("Roll Initiative note").setHeading();
    toggle("Open the Roll Initiative note", "On: Roll Initiative on an encounter opens the combat note (with the tracker in it) next to the sidebar. Off: only the sidebar opens - the note is still kept in the background.", "openCombatNote");
    new Setting(containerEl)
      .setName("Note path")
      .setDesc("The single note every encounter's Roll Initiative writes the combat into.")
      .addText((t) => t.setPlaceholder("Roll Initiative.md").setValue(p.settings.combatNote).onChange(async (v) => {
        p.settings.combatNote = v.trim() || "Roll Initiative.md";
        await p.saveSettings();
      }));

    new Setting(containerEl)
      .setName("Monster folder")
      .setDesc("Used by the Browse button. Empty = the character sheet's monster library folder.")
      .addText((t) => t.setPlaceholder(p.bridge.monsterFolder() || "Bestiary").setValue(p.settings.monsterFolder).onChange(async (v) => {
        p.settings.monsterFolder = v.trim();
        await p.saveSettings();
      }));

    new Setting(containerEl)
      .setName("Fallback party")
      .setDesc("Used by a bare 'party' line when the character sheet has no party groups. One per line: [[Dexar]] or 'Aria player hp 31 ac 16 init +3'.")
      .addTextArea((t) => {
        t.setValue(p.settings.party).onChange(async (v) => { p.settings.party = v; await p.saveSettings(); });
        t.inputEl.rows = 5;
      });
  }
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

const API_VERSION = "1.11.4";
const TEMPLATE = "```" + BLOCK + "\nname New encounter\nparty\n2x [[Goblin Warrior]]\n```\n";
const ENCOUNTER_TEMPLATE = "```" + ENCOUNTER_BLOCK + "\n```\n";

class RollInitiativePlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.resolver = new CreatureResolver(this);
    this.atlas = new AtlasLink(this);
    this.app.workspace.onLayoutReady(() => this.atlas.start());

    this.registerView(VIEW_TYPE, (leaf) => new InitiativeView(leaf, this));
    this.registerView(STATBLOCK_VIEW, (leaf) => new StatblockView(leaf, this));
    this.registerHoverLinkSource(VIEW_TYPE, { display: "Roll Initiative", defaultMod: true });
    // Statblock pane behaves like reading view: plain hover shows the popover.
    this.registerHoverLinkSource(STATBLOCK_VIEW, { display: "Roll Initiative statblock pane", defaultMod: false });

    this.registerMarkdownCodeBlockProcessor(BLOCK, (source, el, ctx) => {
      ctx.addChild(new BlockChild(this, el, ctx, source));
    });
    this.registerMarkdownCodeBlockProcessor(ENCOUNTER_BLOCK, (source, el, ctx) => {
      ctx.addChild(new EncounterCard(this, el, ctx, source));
    });
    this.registerMarkdownCodeBlockProcessor(PLAYER_BLOCK, (_source, el, ctx) => {
      ctx.addChild(new PlayerScreenChild(this, el));
    });

    this.addRibbonIcon("swords", "New combat: encounter or initiative", () => new CombatWizardModal(this).open());

    this.addCommand({ id: "insert-combat-block", name: "Insert combat block", editorCallback: (editor) => editor.replaceSelection(TEMPLATE) });
    this.addCommand({ id: "insert-encounter-block", name: "Insert encounter block", editorCallback: (editor) => editor.replaceSelection(ENCOUNTER_TEMPLATE) });
    this.addCommand({ id: "new-combat", name: "New combat (encounter or initiative)", callback: () => new CombatWizardModal(this).open() });
    this.addCommand({ id: "show-on-player-screen", name: "Show initiative on player screen", callback: () => this.showOnPlayerScreen() });
    this.addCommand({ id: "new-encounter-note", name: "New encounter note", callback: () => new CombatWizardModal(this, "encounter").open() });
    this.addCommand({ id: "new-initiative-text", name: "New initiative (text to paste)", callback: () => new CombatWizardModal(this, "initiative").open() });
    this.addCommand({
      id: "open-combat-note",
      name: "Open Roll Initiative note",
      callback: async () => {
        const f = this.app.vault.getAbstractFileByPath(this.combatNotePath());
        if (f instanceof TFile) await this.openNote(f);
        else new Notice("No combat yet - press Roll Initiative on an encounter.");
      },
    });
    this.addCommand({ id: "open-sidebar", name: "Open initiative sidebar", callback: () => this.revealView() });
    this.addCommand({
      id: "run-current-note",
      name: "Run combat from current note in sidebar",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        if (checking) return true;
        this.runFirstBlockOf(file);
        return true;
      },
    });
    this.addCommand({
      id: "atlas-group-selected",
      name: "Atlas: group the selected tokens (one initiative row)",
      callback: () => this.atlas.groupSelected(),
    });
    this.addCommand({
      id: "atlas-ungroup-selected",
      name: "Atlas: remove the selected tokens from their group",
      callback: () => this.atlas.ungroupSelected(),
    });
    this.addCommand({
      id: "atlas-diagnostics",
      name: "Atlas: diagnostics (saves a report note to send to the developer)",
      callback: () => this.atlas.diagnose(),
    });
    this.addCommand({
      id: "atlas-fight-selected",
      name: "Atlas: roll initiative for the selected tokens",
      callback: () => this.atlas.fightFromSelection().catch((e) => new Notice("Couldn't start the fight: " + e.message)),
    });
    this.addCommand({
      id: "atlas-select-group",
      name: "Atlas: select the whole group of the selected token",
      callback: () => this.atlas.selectGroupOfSelected(),
    });
    this.addCommand({
      id: "start-atlas-encounter",
      name: "Roll initiative for an Atlas encounter",
      callback: () => this.atlas.pickEncounter((enc) => this.startEncounter(this.atlas.specFromEncounter(enc), "")),
    });
    this.addCommand({
      id: "atlas-status",
      name: "Atlas VTT connection status",
      callback: () => {
        const views = this.atlas.mapViews();
        const lines = [
          `Atlas VTT: ${this.atlas.installed ? "installed" : "not found"}`,
          `Live sync: ${this.settings.atlasSync ? "on" : "off"} · Start fight → Roll: ${this.settings.atlasStartsRoll ? "on" : "off"}`,
          `Open Atlas maps: ${views.length} (watching ${this.atlas.views.size})`,
          ...views.map((v) => {
            const st = v.atlasStore.getState();
            const sel = st.selectedIds || [];
            const toks = st.objects.tokens || {};
            const info = (() => { try { return this.atlas.selectionInfo(v); } catch (e) { return { text: `error: ${e.message}` }; } })();
            return `· ${String(st.mapPath || "map").split("/").pop()}: ${Object.keys(toks).length} tokens, ${(st.initiative.entries || []).length} in Atlas initiative, ${sel.length} selected (${sel.map((id) => (toks[id] || {}).kind || "?").join(", ")}), ${this.atlas.markedGroups(v).length} marked groups. Group bar: ${info ? info.text : "nothing to show"}`;
          }),
        ];
        new Notice(lines.join("\n"), 12000);
      },
    });
    this.addCommand({ id: "next-turn", name: "Next turn", callback: () => this.withActive((s) => s.step(1)) });
    this.addCommand({ id: "previous-turn", name: "Previous turn", callback: () => this.withActive((s) => s.step(-1)) });
    this.addCommand({ id: "end-combat", name: "End combat", callback: () => this.withActive((s) => s.endCombat()) });
    this.addCommand({ id: "reset-combat", name: "Stop and go back to setup (before rolling)", callback: () => this.withActive((s) => s.resetToSetup()) });

    // Cache invalidation when notes change.
    this.registerEvent(this.app.metadataCache.on("changed", (file) => { this.resolver.cache.delete(file.path); this._index = null; }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      this._index = null;
      const L = this.linkState();
      let changed = false;
      for (const r of [...L.fights, L.turn]) if (r && r.path === oldPath) { r.path = file.path; changed = true; }
      if (changed) this.saveSettings();
    }));
    this.registerEvent(this.app.vault.on("delete", () => { this._index = null; }));

    this.addSettingTab(new InitiativeSettingTab(this.app, this));

    this.api = this.buildApi();

    // Rolled damage / healing -> "Who takes the damage?"
    this.registerEvent(this.app.workspace.on("game-master-screen:rolled", (r) => { this.onRolled(r).catch((e) => console.error(e)); }));
    this.registerDomEvent(document, "click", (e) => {
      const el = e.target && e.target.closest && e.target.closest(".dice-roller");
      if (el) this.lastDiceClick = { t: Date.now(), ctx: diceRollContext(el, (x) => this.noteOfElement(x)) };
    }, true);
    this.registerEvent(this.app.workspace.on("dice-roller:new-result", (roller) => { this.onDiceRollerResult(roller).catch((e) => console.error(e)); }));
  }

  /** Public API for other plugins / scripts (see README "API for other plugins"). */
  buildApi() {
    const target = (t) => (t && t.sourcePath ? { sourcePath: t.sourcePath, id: t.id } : null);
    return {
      version: (this.manifest && this.manifest.version) || API_VERSION,
      getActive: () => this.settings.active,
      next: () => this.withActive((s) => s.step(1)),
      previous: () => this.withActive((s) => s.step(-1)),
      getState: async (sourcePath, id) => {
        const s = await this.findSession(sourcePath ? { sourcePath, id } : null);
        return s ? this.stateOf(s) : null;
      },
      newCombat: (options = {}) => this.newCombat(options),
      addCombatant: async (line, t) => {
        const s = await this.findSession(target(t));
        if (!s || !String(line || "").trim()) return false;
        return (await s.addFromText(String(line))) > 0;
      },
      setRoller: (roller) => this.setRoller(roller),
      /** A character sheet plugin (any system but D&D / Cyberpunk RED) shares its characters:
       *  { id, name, matches(file, frontmatter), read(file) => { hp, maxHp, ac?, mod?, conditions?, name?, image?, level?, watch? },
       *    setHp?(file, value, max?), damage?(file, n), heal?(file, n), addCondition?(file, name), removeCondition?(file, name) }.
       *  Returns a function that unregisters it. */
      registerSheetProvider: (provider) => this.registerSheetProvider(provider),
      rollInitiative: async (t) => {
        const s = await this.findSession(target(t));
        if (!s) return false;
        await this.startRoll(s);
        return true;
      },
      showOnPlayerScreen: () => this.showOnPlayerScreen(),
      /** Ask "Who takes the damage/heal?" for a roll: { total, kind: "damage" | "healing", damageType?, who?, whoPath?, action?, target? } */
      applyRoll: (roll) => this.onRolled(roll, true),
      endCombat: async (t) => {
        const s = await this.findSession(target(t));
        if (!s) return false;
        await s.endCombat();
        return true;
      },
    };
  }

  registerSheetProvider(provider) {
    if (!provider || typeof provider.matches !== "function" || typeof provider.read !== "function") throw new Error("Roll for Initiative: a sheet provider needs matches() and read()");
    const pr = provider;
    const id = String(pr.id || pr.name || "sheet");
    if (!pr.id) { try { pr.id = id; } catch (e) { /* frozen: fine */ } }
    this.sheetProviders = (this.sheetProviders || []).filter((x) => String(x.id || x.name || "sheet") !== id).concat(pr);
    this.app.workspace.trigger("roll-initiative:providers-changed");
    return () => {
      this.sheetProviders = (this.sheetProviders || []).filter((x) => x !== pr);
      this.app.workspace.trigger("roll-initiative:providers-changed");
    };
  }

  onunload() {}

  /** The selected game system (Settings → Game system). */
  get sys() {
    const id = (this.settings && this.settings.system) || "dnd5e";
    if (id === "generic") {
      const key = JSON.stringify(this.settings.generic || {});
      if (!this._generic || this._genericKey !== key) { this._generic = genericSystem(this.settings.generic); this._genericKey = key; }
      return this._generic;
    }
    return SYSTEMS[id] || SYSTEMS.dnd5e;
  }
  /** The generic system's profile (null for D&D / Cyberpunk RED). */
  get gp() { return this.sys.id === "generic" ? this.sys.profile : null; }
  /** How the initiative value shows: a number, or a card (Savage Worlds). */
  initLabel(v) {
    if (v === undefined || v === null) return "–";
    const gp = this.gp;
    if (gp && gp.init === "cards") return cardLabel(v);
    return String(v);
  }
  get bridge() {
    if (this._bridgeOverride) return this._bridgeOverride;
    if (this.sys.id === "cpred") return this._cyber || (this._cyber = new CyberBridge(this));
    if (this.sys.id === "generic") return this._genericBridge || (this._genericBridge = new GenericBridge(this));
    return this._sheet || (this._sheet = new SheetBridge(this));
  }
  set bridge(b) {
    this._bridgeOverride = b;
  }
  initRoll() {
    return Math.floor(Math.random() * this.sys.initDie) + 1;
  }

  // ---- dice hook (api.setRoller): other plugins can make our rolls ----

  /** roller: { rollMany(requests) => Promise<number[]> } or null. */
  setRoller(roller) {
    this.roller = roller && typeof roller.rollMany === "function" ? roller : null;
  }

  /** "1d20+3" for an initiative roll with modifier `mod`. */
  initFormula(mod) {
    const gp = this.gp;
    if (gp) return gp.init === "side" ? genericFormula(gp.formula || "1d6", 0) : genericFormula(gp.formula, mod);
    return `1d${this.sys.initDie}${mod ? signed(mod) : ""}`;
  }

  initRequest(name, mod, session) {
    return { formula: this.initFormula(mod), label: name, kind: "initiative", sourcePath: session ? session.sourcePath : "", id: session ? session.enc.id || "" : "", mod: mod || 0 };
  }

  /** Roll a batch of dice: through the external roller when one is set
   *  (one call for the whole batch), else - or if it fails, returns junk or
   *  takes longer than 15 s - with the internal dice exactly as before. */
  async rollMany(requests) {
    if (!requests || !requests.length) return [];
    const internal = () => requests.map((r) => (r.kind === "initiative" ? (this.gp ? rollDice(r.formula) ?? 0 : this.initRoll() + (r.mod || 0)) : r.kind === "save" ? Math.floor(Math.random() * 20) + 1 + (r.mod || 0) : rollDice(r.formula) ?? 0));
    const roller = this.roller;
    if (!roller) return internal();
    const pub = requests.map((r) => ({ formula: r.formula, label: r.label, kind: r.kind, sourcePath: r.sourcePath, id: r.id }));
    let timer = null;
    try {
      const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("roller timed out")), this.rollerTimeout || 15000); });
      const out = await Promise.race([Promise.resolve().then(() => roller.rollMany(pub)), timeout]);
      if (!Array.isArray(out) || out.length !== requests.length || !out.every((n) => typeof n === "number" && Number.isFinite(n))) {
        console.warn("Roll for Initiative: external roller returned unusable values - rolling internally", out);
        return internal();
      }
      return out.map((n) => Math.round(n));
    } catch (e) {
      console.warn("Roll for Initiative: external roller failed - rolling internally", e);
      return internal();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** One initiative roll (single "Roll +X" buttons). */
  async rollInitFor(name, mod, session) {
    return (await this.rollMany([this.initRequest(name, mod, session)]))[0];
  }

  /** Roll counts (2d4 goblins) and per-creature HP (Roll for HP) for an
   *  encounter plan before its block lines are written - HP as one batch. */
  async prepareRolls(plan, sourcePath = "") {
    const reqs = [];
    const slots = [];
    for (const c of plan.creatures) {
      c._n = c.countDice ? rollDice(c.countDice) || 1 : c.count;
      c._hp = null;
      const hd = c.stats && c.stats.hitDice;
      if (plan.rollHP && hd && c._n && !this.groupingOf(c, c._n) && rollDice(hd) !== undefined) {
        c._hp = [];
        for (let i = 1; i <= c._n; i++) {
          slots.push([c, i - 1]);
          reqs.push({ formula: String(hd).replace(/\s+/g, ""), label: c._n > 1 ? `${c.name} ${i}` : c.name, kind: "hp", sourcePath, id: "" });
        }
      }
    }
    const vals = await this.rollMany(reqs);
    slots.forEach(([c, i], k) => { c._hp[i] = vals[k]; });
    return plan;
  }

  /** Block lines for a plan, with its dice rolled first. */
  async planLines(plan, sourcePath = "") {
    await this.prepareRolls(plan, sourcePath);
    return this.encounterLines(plan);
  }
  isNpc(file) {
    const folder = folderPath(this.settings.npcFolder);
    return isNpcNote(this.app, file) || !!(folder && file.path.startsWith(folder + "/"));
  }
  /** Settings changed in a way that changes how notes are read. */
  resetCaches() {
    this._index = null;
    if (this.resolver) this.resolver.cache.clear();
    if (this.atlas) this.atlas.conditionIds = null;
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) || {});
  }
  async saveSettings() {
    await this.saveData(this.settings);
  }

  /** Replace the body of a roll-initiative block. */
  async writeBlock(path, locator, body) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return false;
    let ok = false;
    await this.app.vault.process(file, (data) => {
      const lines = data.split("\n");
      const loc = { id: locator.id };
      if (locator.getSection) {
        const info = locator.getSection();
        if (info) loc.lineStart = info.lineStart;
      }
      const block = findBlock(lines, loc);
      if (!block) return data;
      const newLines = body.split("\n").filter((l) => l.length).map((l) => block.prefix + l);
      lines.splice(block.start + 1, block.end - block.start - 1, ...newLines);
      ok = true;
      return lines.join("\n");
    });
    return ok;
  }

  announce(session) {
    this.lastSession = session;
    this.app.workspace.trigger("roll-initiative:change", this.stateOf(session));
  }

  /** Public state of a fight (api.getState and the roll-initiative:change event). */
  stateOf(session) {
    const enc = session.enc;
    const cur = enc.combatants.find((c) => c.current);
    const nextC = this.nextActor(session);
    return {
      sourcePath: session.sourcePath,
      id: enc.id || null,
      name: enc.name || "",
      round: enc.round || 0,
      running: session.isRunning(),
      waiting: this.isWaiting(session),
      initiatives: this.isLinked(session) ? this.linkState().fights.length : 1,
      ended: !!enc.ended,
      current: cur ? cur.name : null,
      next: nextC ? nextC.name : null,
      combatants: enc.combatants.map((c) => {
        const st = session.stat(c);
        const r = session.r(c);
        const d = session.disp(c);
        return {
          name: c.name,
          link: r.path || (r.file && r.file.path) || c.link || null,
          init: c.init ?? null,
          hp: st.hp ?? null,
          maxHp: st.maxHp ?? null,
          temp: st.temp || 0,
          ac: st.ac ?? null,
          player: !!c.player,
          live: !!st.live,
          conditions: (st.conditions || []).map((x) => x.name),
          disp: d === "pc" ? "ally" : d,
          hidden: !!c.hidden,
          off: !!c.off,
          current: !!c.current,
          group: st.group ? { size: st.group, alive: st.alive, each: st.each ?? null } : null,
          concentrating: !!concentrationCond(st.conditions),
          conSave: st.conSave ?? null,
        };
      }),
    };
  }

  /** Who acts after the current combatant (skips those who can't act). */
  nextActor(session) {
    if (!session.isRunning()) return null;
    const list = session.enc.combatants;
    if (!list.length) return null;
    const i = list.findIndex((c) => c.current);
    for (let k = 1; k <= list.length; k++) {
      const c = list[((i < 0 ? -1 : i) + k + list.length) % list.length];
      if (c !== list[i] && session.canAct(c)) return c;
    }
    return null;
  }

  /** The active fight, or the one at { sourcePath, id }. */
  async findSession(target) {
    if (!target || !target.sourcePath) return this.playerScreenSession();
    const { sourcePath, id } = target;
    const match = (x) => x && x.sourcePath === sourcePath && (!id || x.enc.id === id);
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view instanceof InitiativeView && match(leaf.view.session)) return leaf.view.session;
    }
    if (match(this.lastSession)) return this.lastSession;
    const s = new Session(this, sourcePath, id ? { id } : { first: true });
    return (await s.loadFromFile()) ? s : null;
  }

  /** Cyberpunk RED: vault notes with `type: condition` (1. Pravidla/Stavy). */
  cpredConditionNotes() {
    const out = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = (this.app.metadataCache.getFileCache(f) || {}).frontmatter;
      if (fm && String(fm.type || "").toLowerCase() === "condition") out.push({ file: f, fm });
    }
    return out;
  }
  /** Is this condition a Critical Injury note (quality "Critical Injury (Head/Body)")? */
  criticalInjuryInfo(name) {
    if (this.sys.id !== "cpred") return null;
    const want = String(name || "").toLowerCase();
    const hit = this.cpredConditionNotes().find((n) => n.file.basename.toLowerCase() === want);
    if (!hit || !/^critical injury\b.+/i.test(String(hit.fm.quality || ""))) return null;
    return { name: hit.file.basename, base: toInt(hit.fm.death_save_penalty_base) || 0 };
  }
  conditionNames() {
    const names = new Set(this.sys.conditions);
    if (this.sys.id === "cpred") {
      for (const n of this.cpredConditionNotes()) names.add(n.file.basename);
      return [...names].sort();
    }
    if (this.sys.id !== "dnd5e") return [...names];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const cache = this.app.metadataCache.getFileCache(f);
      if (!cache) continue;
      const tags = (obsidian.getAllTags && obsidian.getAllTags(cache)) || [];
      if (tags.includes("#Condition") && f.basename !== "Exhaustion" && f.basename !== "Stavy (Conditions)") names.add(f.basename);
    }
    return [...names].sort();
  }

  partyGroupNames() {
    const names = this.bridge.partyGroups().map((g) => g.name);
    if (!names.length && this.settings.party.trim()) names.push("Party");
    return names;
  }

  /** Combatants for a `party` line / Party button. */
  partyMembers(group, sourcePath) {
    const groups = this.bridge.partyGroups();
    let g = null;
    if (group) g = groups.find((x) => x.name.toLowerCase() === group.toLowerCase());
    else g = groups[0] || null;
    if (g) return g.members.map((m) => ({ name: m.split("/").pop(), link: m, player: true, hidden: false, off: false, conditions: [], current: false }));
    return this.settings.party.split("\n").flatMap((l) => parseCombatantLine(l)).map((c) => ({ ...c, player: true, current: false }));
  }

  async startRoll(session) {
    const pcs = session.enc.combatants.filter((c) => c.player);
    const go = async (values) => {
      await session.rollInitiative(values);
      if (this.settings.openSidebarOnStart && !this.isActive(session)) await this.openInSidebar(session, false);
    };
    if (pcs.length && this.settings.askPlayerInitiative && !this.settings.autoRollPlayers && (!this.gp || this.gp.init === "roll" || this.gp.init === "fixed")) new PlayerInitModal(this, session, go).open();
    else await go(null);
  }

  isActive(session) {
    const a = this.settings.active;
    return !!a && a.path === session.sourcePath && a.id === session.enc.id;
  }

  async setActive(ref) {
    this.settings.active = ref;
    await this.saveSettings();
    this.app.workspace.trigger("roll-initiative:active-changed", ref);
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view instanceof InitiativeView) await leaf.view.load();
    }
    // tell listeners which fight is active now
    try {
      const session = ref ? await this.findSession({ sourcePath: ref.path, id: ref.id }) : null;
      if (session) this.announce(session);
      else this.app.workspace.trigger("roll-initiative:change", EMPTY_STATE());
    } catch (e) { /* listeners must never break the switch */ }
  }

  async openInSidebar(session, focus = true) {
    if (!session.enc.id || session.dirty) await session.commit();
    if (!session.saved) {
      new Notice("Open the note itself so the combat block can be saved first.");
      return;
    }
    await this.setActive({ path: session.sourcePath, id: session.enc.id });
    await this.revealView(focus);
  }

  async revealView(focus = true) {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false);
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    if (focus) this.app.workspace.revealLeaf(leaf);
    return leaf;
  }

  async runFirstBlockOf(file) {
    const text = await this.app.vault.read(file);
    const block = findBlock(text.split("\n"), { first: true });
    if (!block) {
      new Notice("This note has no roll-initiative block.");
      return;
    }
    const session = new Session(this, file.path, { lineStart: block.start, getSection: () => ({ lineStart: block.start }) });
    await session.loadSource(block.body.join("\n"));
    await this.openInSidebar(session);
  }

  combatNotePath() {
    let p = (this.settings.combatNote || "Roll Initiative.md").trim();
    if (!p.toLowerCase().endsWith(".md")) p += ".md";
    return obsidian.normalizePath ? obsidian.normalizePath(p) : p;
  }

  /** Everything the add box can suggest: sheets, monster library, NPCs. */
  combatantIndex() {
    if (this._index) return this._index;
    const folder = folderPath(this.settings.monsterFolder || this.bridge.monsterFolder());
    const out = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = (this.app.metadataCache.getFileCache(f) || {}).frontmatter || {};
      if (this.bridge.isSheet(fm, f)) {
        const sub = this.sys.id === "cpred" ? [fm.role, fm.rank].filter(Boolean).join(" ") : fm.level ? `Lv ${fm.level}` : "";
        out.push({ file: f, name: fm.character_name || fm.name || f.basename, pc: true, kind: "PC", label: `PC${sub ? ` · ${sub}` : ""}` });
      } else if (folder && f.path.startsWith(folder + "/") && !/^\d+\.\s/.test(f.basename)) {
        const cr = normalizeCr(fm.CR ?? fm.cr);
        const label = this.sys.id === "cpred" ? (fm.threat ? String(fm.threat) : "Enemy") : cr !== undefined ? `CR ${cr}` : "Monster";
        out.push({ file: f, name: f.basename, pc: false, kind: "Monster", label });
      } else if (this.isNpc(f)) {
        out.push({ file: f, name: f.basename, pc: false, kind: "NPC", label: "NPC" });
      }
    }
    this._index = out;
    return out;
  }

  async showStatblockFor(spec) {
    const ws = this.app.workspace;
    let leaf = ws.getLeavesOfType(STATBLOCK_VIEW)[0];
    if (!leaf) {
      const tracker = ws.getLeavesOfType(VIEW_TYPE)[0];
      leaf = tracker && ws.createLeafBySplit ? ws.createLeafBySplit(tracker, "horizontal") : ws.getRightLeaf(false);
      await leaf.setViewState({ type: STATBLOCK_VIEW, active: false });
    }
    await ws.revealLeaf(leaf);
    if (leaf.loadIfDeferred) await leaf.loadIfDeferred();
    if (leaf.view instanceof StatblockView) await leaf.view.show(spec);
  }

  /** A sheet character's own compact card (One DnD Character Sheet 1.10.0+,
   *  ```onednd-compact```) - used when Atlas VTT isn't there to draw its card,
   *  so characters keep the same look without Atlas (and on mobile). */
  compactCardOf(session, c) {
    const r = session.r(c);
    if (r.kind !== "sheet" || !(r.file instanceof TFile) || this.sys.id !== "dnd5e") return null;
    const plugins = this.app.plugins;
    if (!plugins || !plugins.enabledPlugins || !plugins.enabledPlugins.has(SHEET_ID)) return null;
    const p = plugins.plugins && plugins.plugins[SHEET_ID];
    const v = String((p && p.manifest && p.manifest.version) || "0").split(".").map((n) => parseInt(n, 10) || 0);
    return v[0] > 1 || (v[0] === 1 && (v[1] || 0) >= 10) ? r.file : null;
  }

  /** A sheet character's Atlas VTT card note, when Atlas is on to draw it. */
  atlasCardOf(session, c) {
    const r = session.r(c);
    if (r.kind !== "sheet" || !this.app.plugins || !this.app.plugins.plugins[ATLAS_ID]) return null;
    return typeof this.bridge.atlasNoteOf === "function" ? this.bridge.atlasNoteOf(r.file) : null;
  }
  showStatblock(session, c) {
    const r = session.r(c);
    const atlasNote = this.atlasCardOf(session, c);
    if (atlasNote) return this.showStatblockFor({ atlasNote, name: c.name, sourcePath: session.sourcePath });
    const compactNote = this.compactCardOf(session, c);
    if (compactNote) return this.showStatblockFor({ compactNote, name: c.name, sourcePath: session.sourcePath });
    return this.showStatblockFor({
      file: r.kind === "creature" ? r.file : null,
      bestiaryName: r.kind === "bestiary" ? c.name.replace(/\s+\d+$/, "") : null,
      name: c.name,
      sourcePath: session.sourcePath,
    });
  }

  /** Resolve a roll-encounter spec against the vault (players, creature
   *  stats, difficulty) - used by the card and by Roll Initiative. */
  async resolveEncounter(spec, sourcePath) {
    const mc = this.app.metadataCache;
    const plan = { party: "", players: [], creatures: [], difficulty: null, rollHP: !!spec.rollHP };
    let members = [];
    if (spec.playersMode === "party") { members = this.partyMembers(spec.party, sourcePath); plan.party = spec.party; }
    else if (spec.playersMode === "default") {
      members = this.partyMembers("", sourcePath);
      const g = this.bridge.partyGroups()[0];
      plan.party = g ? g.name : "";
    } else if (spec.playersMode === "list") members = spec.players.map((p) => ({ name: p.name, link: p.isLink ? p.link : p.name, player: true }));
    for (const m of members) {
      const file = m.link ? mc.getFirstLinkpathDest(m.link.split("#")[0], sourcePath) : null;
      const fm = file ? (mc.getFileCache(file) || {}).frontmatter : null;
      if (file && this.bridge.isSheet(fm, file)) {
        const r = this.bridge.read(file);
        plan.players.push({ name: r.name, link: mc.fileToLinktext(file, sourcePath, true), file, level: r.level, cls: r.cls, image: r.image, hp: r.hp, maxHp: r.maxHp, ac: r.ac, sp: r.sp });
      } else plan.players.push({ name: m.name, link: file ? mc.fileToLinktext(file, sourcePath, true) : null, file, level: m.level });
    }
    for (const c of spec.creatures) {
      let file = null;
      if (c.link) file = mc.getFirstLinkpathDest(c.link.split("#")[0], sourcePath);
      else {
        const f = mc.getFirstLinkpathDest(c.name, sourcePath);
        if (f instanceof TFile) file = f;
      }
      let stats = {};
      if (file instanceof TFile) stats = await this.resolver.fromFile(file);
      else stats = this.resolver.fromBestiary(c.name) || {};
      const disp = c.disp || (file instanceof TFile && isNpcNote(this.app, file) ? "neutral" : "enemy");
      plan.creatures.push({ ...c, file: file instanceof TFile ? file : null, link: file instanceof TFile ? mc.fileToLinktext(file, sourcePath, true) : null, stats, disp });
    }
    const xp = [];
    for (const c of plan.creatures) {
      const each = c.xp ?? c.stats.xp;
      if (c.disp === "enemy" && each) for (let i = 0; i < (c.count || 1); i++) xp.push(each);
    }
    if (xp.length && this.sys.difficulty) plan.difficulty = difficulty(plan.players.map((p) => p.level).filter(Boolean), xp);
    return plan;
  }

  /** Is the Game Master Interactive Screen forwarding Dice Roller rolls? Then
   *  we take them from its event and don't listen to Dice Roller ourselves. */
  gmsCatchesDiceRoller() {
    const g = this.app.plugins && this.app.plugins.plugins && this.app.plugins.plugins[GMS_ID];
    return !!(g && g.settings && g.settings.dice && g.settings.dice.catchDiceRoller);
  }

  /** A Dice Roller result the user clicked (character sheet / statblock) - used when the GM screen isn't catching them. */
  async onDiceRollerResult(roller) {
    if (this.gmsCatchesDiceRoller()) return;
    const c = this.lastDiceClick;
    if (!c || Date.now() - c.t > 12000) return;
    this.lastDiceClick = null;
    const total = Number(roller && roller.result);
    if (!Number.isFinite(total)) return;
    await this.onRolled({ ...c.ctx, total, label: c.ctx.action, formula: String((roller && roller.original) || "").replace(/^dice:\s*/i, "").trim() });
  }

  /** The note a clicked element sits in: { name, path }. */
  noteOfElement(el) {
    let file = null;
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (leaf.view && leaf.view.containerEl && leaf.view.containerEl.contains(el)) { file = leaf.view.file; break; }
    }
    if (!(file instanceof TFile)) return null;
    const fm = (this.app.metadataCache.getFileCache(file) || {}).frontmatter || {};
    const name = (typeof fm.character_name === "string" && fm.character_name.trim()) || (typeof fm.name === "string" && fm.name.trim()) || file.basename;
    return { name, path: file.path };
  }

  /** The "Damage / Effect" of a spell note named `action` (One DnD Character
   *  Sheet spell rows only show the dice, e.g. "2d8", since sheet 1.7): tells
   *  healing from damage and gives the damage type. */
  spellEffect(action, sourcePath = "") {
    const name = String(action || "").replace(/\s*↑$/, "").trim();
    if (!name) return null;
    const f = this.app.metadataCache.getFirstLinkpathDest(name, sourcePath);
    if (!(f instanceof TFile)) return null;
    const fm = (this.app.metadataCache.getFileCache(f) || {}).frontmatter || {};
    const eff = fm["Damage / Effect"] ?? fm["Damage/Effect"] ?? fm.damage_effect;
    if (eff === undefined || eff === null || eff === "") return null;
    const rest = String(eff).replace(/^\s*(?:\d+d\d+)(?:\s*[+-]\s*(?:\d+d\d+|\d+|[a-z_]+))*\s*/i, "").trim();
    if (/heal|léč/i.test(String(eff))) return { kind: "healing", damageType: null };
    return { kind: "damage", damageType: rest && rest.length < 30 ? rest : null };
  }

  /** A damage / healing roll: ask who takes it (running fights only, unless forced by the API). */
  async onRolled(r, force = false) {
    if (!r) return false;
    if (!force && !this.settings.askDamageTarget) return false;
    // A sheet spell roll comes without its damage type: read it from the spell note
    const k0 = String(r.kind || "").toLowerCase();
    if ((k0 === "damage" || k0 === "healing" || k0 === "heal") && !r.damageType && r.action) {
      const sp = this.spellEffect(r.action, r.whoPath || "");
      if (sp) r = { ...r, kind: sp.kind, damageType: sp.damageType };
    }
    const kind = String(r.kind || "").toLowerCase();
    const heal = kind === "healing" || kind === "heal";
    if (!heal && kind !== "damage") return false;
    const amount = Math.max(0, Math.round(Number(r.total)));
    if (!Number.isFinite(amount)) return false;
    const session = r.target && r.target.sourcePath ? await this.findSession(r.target) : (await this.fightWith(r.whoPath)) || (await this.findSession(null));
    if (!session || (!force && !session.isRunning())) return false;
    this.damageQueue = this.damageQueue || [];
    this.damageQueue.push({ session, amount, heal, damageType: r.damageType || null, who: r.who || null, whoPath: r.whoPath || null, action: r.action || r.label || null, formula: r.formula || null, crit: !!r.crit });
    if (!this.damagePrompt) this.nextDamagePrompt();
    return true;
  }

  nextDamagePrompt() {
    const req = (this.damageQueue || []).shift();
    if (!req) { this.damagePrompt = null; return; }
    this.damagePrompt = new DamageTargetModal(this, req, () => this.nextDamagePrompt());
    this.damagePrompt.open();
  }

  // ---- concentration at a glance ----
  concentrationOn() {
    return !!(this.sys.concentration && this.settings.concentrationReminder);
  }
  concKey(session) { return `${session.sourcePath}|${session.enc.id || ""}`; }
  concentrationChecksFor(session) {
    return (this.concChecks && this.concChecks.get(this.concKey(session))) || [];
  }
  addConcentrationCheck(session, check) {
    this.concChecks = this.concChecks || new Map();
    const k = this.concKey(session);
    const list = (this.concChecks.get(k) || []).filter((x) => !(x.result && x.name === check.name)); // drop that creature's old finished cards
    check.key = randomId();
    list.push(check);
    this.concChecks.set(k, list.slice(-6));
    this.redrawFight(session);
  }
  dismissConcentrationCheck(session, key) {
    const k = this.concKey(session);
    this.concChecks && this.concChecks.set(k, this.concentrationChecksFor(session).filter((x) => x.key !== key));
    this.redrawFight(session);
  }
  redrawFight(session) {
    session.emit();
    this.app.workspace.trigger("roll-initiative:change", this.stateOf(session));
  }
  /** Roll the CON save for a check card (through the dice hook) and apply the result. */
  async rollConcentrationSave(session, check) {
    if (check.result || check.rolling) return;
    check.rolling = true;
    this.redrawFight(session);
    const [total] = await this.rollMany([{ formula: `1d20${check.bonus ? signed(check.bonus) : ""}`, label: `${check.name}: Concentration (DC ${check.dc})`, kind: "save", sourcePath: session.sourcePath, id: session.enc.id || "", mod: check.bonus || 0 }]);
    check.rolling = false;
    const kept = total >= check.dc;
    check.result = { total, kept };
    if (!kept) {
      const c = session.enc.combatants.find((x) => x.name === check.name);
      const cond = c && concentrationCond(session.stat(c).conditions);
      if (c && cond) await session.removeCondition(c, cond.name);
    }
    new Notice(`${check.name}: ${total} vs DC ${check.dc} - ${kept ? "keeps concentration" : "loses concentration"}`);
    this.redrawFight(session);
    return check.result;
  }

  /** api.newCombat: open the New combat window; resolves with what was made, or null. */
  newCombat(options = {}) {
    return new Promise((resolve) => {
      const kind = options.kind === "encounter" || options.kind === "initiative" ? options.kind : null;
      new CombatWizardModal(this, kind, { players: options.players, returnText: true, onDone: resolve }).open();
    });
  }

  /** The fight the player screen shows: the active one (the GM's live copy if open). */
  async playerScreenSession() {
    const a = this.playerScreenRef();
    const last = this.lastSession;
    if (last && (!a || (last.sourcePath === a.path && last.enc.id === a.id))) return last;
    return this.syncSession(a);
  }
  /** With several initiatives running, players see the one whose turn it is. */
  playerScreenRef() {
    const L = this.linkState();
    const a = this.settings.active;
    if (L.fights.length > 1 && L.turn && L.fights.some((r) => this.sameRef(r, a))) return L.turn;
    return a;
  }

  get screenPlugin() {
    return (this.app.plugins && this.app.plugins.plugins && this.app.plugins.plugins[SCREEN_PLUGIN_ID]) || null;
  }

  /** Send the live player view to TTRPG Tools - Player Screen. */
  async showOnPlayerScreen(session) {
    const sp = this.screenPlugin;
    const send = sp && (typeof sp.sendMarkdown === "function" ? sp.sendMarkdown.bind(sp) : sp.api && typeof sp.api.sendMarkdown === "function" ? sp.api.sendMarkdown.bind(sp.api) : null);
    if (!send) {
      new Notice("Install and enable \"TTRPG Tools - Player Screen\" to show the initiative to your players.", 6000);
      return false;
    }
    if (session) this.lastSession = session;
    const s = session || (await this.playerScreenSession());
    await send("```" + PLAYER_BLOCK + "\n```", s ? s.sourcePath : "");
    return true;
  }

  /** Remember a "-2" / "+1" to float over a group's HP bar for a moment. */
  flashCasualties(session, c, delta) {
    if (!this.settings.showCasualties || !delta) return;
    this.casualties = this.casualties || new Map();
    this.casualties.set(`${session.sourcePath}|${c.name}`, { delta, until: Date.now() + 2600 });
  }
  casualtyFor(session, c) {
    const k = `${session.sourcePath}|${c.name}`;
    const f = this.casualties && this.casualties.get(k);
    if (!f) return null;
    if (f.until < Date.now()) { this.casualties.delete(k); return null; }
    return f;
  }

  /** Is this card creature run as group(s)? Returns the group size
   *  (n = everyone in one group), or 0 for one row per creature. */
  groupingOf(c, n = c.count || 1) {
    if (n < 2) return 0;
    let g = c.group;
    if (g === undefined) g = this.settings.autoGroupFrom > 1 && n >= this.settings.autoGroupFrom;
    if (!g) return 0;
    if (typeof g === "number") return Math.min(g, n);
    const def = Number(this.settings.defaultGroupSize) || 0;
    return def > 1 ? Math.min(def, n) : n;
  }

  /** Full combat note text: the whole fight as a roll-initiative tracker
   *  (every player and creature on its own row, ready to roll). */
  async encounterNoteBody(spec, sourcePath = "", id = "") {
    const plan = await this.resolveEncounter(spec, sourcePath);
    const lines = [];
    if (spec.name) lines.push(`name ${spec.name}`);
    if (id) lines.push(`id ${id}`);
    lines.push(...(await this.planLines(plan, sourcePath)));
    return "```" + BLOCK + "\n" + lines.join("\n") + "\n```\n";
  }

  /** Compact prepared card (roll-encounter) to paste into any note. */
  initiativeCardText(spec) {
    const yaml = serializeEncounterSpec(spec);
    return "```" + ENCOUNTER_BLOCK + "\n" + (yaml ? yaml + "\n" : "") + "```\n";
  }

  /** New note in the encounters folder. `body` defaults to an empty encounter card. */
  async newEncounterNote(name, body) {
    const raw = folderPath(this.settings.encounterFolder);
    const norm = (x) => (obsidian.normalizePath ? obsidian.normalizePath(x) : x);
    const folder = raw ? norm(raw) : "";
    const clean = String(name || "").replace(/[\\/:*?"<>|#^[\]]/g, "").trim() || `Encounter ${new Date().toISOString().slice(0, 10)}`;
    if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
      try { await this.app.vault.createFolder(folder); } catch (e) { /* exists */ }
    }
    let path = norm(`${folder ? folder + "/" : ""}${clean}.md`);
    for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++) path = norm(`${folder ? folder + "/" : ""}${clean} ${i}.md`);
    const file = await this.app.vault.create(path, `# ${clean}\n\n${body || `\`\`\`${ENCOUNTER_BLOCK}\nname: ${yamlStr(clean)}\n\`\`\`\n`}`);
    await this.app.workspace.getLeaf("tab").openFile(file, { active: true });
    return file;
  }

  /** Block lines (without header) for a resolved encounter. */
  encounterLines(plan) {
    const lines = [];
    for (const p of plan.players) lines.push(p.link ? `[[${p.link}]] player` : `${p.name} player`);
    // The same creature grouped in more than one entry (groups marked on an
    // Atlas map): letter the group rows, so each row has its own name.
    const groupEntries = new Map();
    for (const c of plan.creatures) {
      const n = c._n !== undefined ? c._n : c.count;
      if (n && this.groupingOf(c, n)) groupEntries.set(c.name, (groupEntries.get(c.name) || 0) + 1);
    }
    // ...and a group next to single creatures of its kind gets a letter too
    for (const c of plan.creatures) {
      const n = c._n !== undefined ? c._n : c.count;
      if (n && !this.groupingOf(c, n) && groupEntries.has(c.name)) groupEntries.set(c.name, groupEntries.get(c.name) + 1);
    }
    const letters = new Map();
    const letter = (name) => { const k = letters.get(name) || 0; letters.set(name, k + 1); return String.fromCharCode(65 + (k % 26)) + (k >= 26 ? Math.floor(k / 26) + 1 : ""); };
    for (const c of plan.creatures) {
      const n = c._n !== undefined ? c._n : c.countDice ? rollDice(c.countDice) || 1 : c.count;
      if (!n) continue;
      const base = c.link ? linkBasename(c.link) : "";
      const grouping = this.groupingOf(c, n);
      if (grouping) {
        // groups with a shared HP pool: one row each (50 goblins in groups of 10 = 5 rows)
        const chunks = groupChunks(n, grouping);
        const sb = c.stats || {};
        chunks.forEach((size, idx) => {
          const name = groupEntries.get(c.name) > 1 ? `${c.name} ${letter(c.name)}` : chunks.length > 1 ? `${c.name} ${idx + 1}` : c.name;
          const parts = [];
          if (!c.link || name !== base) parts.push(name);
          if (c.link) parts.push(`[[${c.link}]]`);
          if (size > 1) parts.push(`group ${size}`);
          if (c.hp !== undefined && sb.hp === undefined) parts.push(size > 1 ? `each ${c.hp}` : `hp ${c.hp}`);
          if (c.ac !== undefined && sb.ac === undefined) parts.push(`ac ${c.ac}`);
          if (c.mod !== undefined && sb.mod === undefined) parts.push(`mod ${signed(c.mod)}`);
          if (c.xp !== undefined) parts.push(`xp ${c.xp}`);
          if (c.hidden) parts.push("hidden");
          if (c.disp && c.disp !== "enemy") parts.push(c.disp);
          lines.push(parts.join(" "));
        });
        continue;
      }
      const hd = c.stats && c.stats.hitDice;
      if (plan.rollHP && hd && rollDice(hd) !== undefined) {
        // one line per creature, each with its own rolled HP
        for (let i = 1; i <= n; i++) {
          const name = n > 1 ? `${c.name} ${i}` : c.name;
          const parts = [];
          if (!c.link || name !== base) parts.push(name);
          if (c.link) parts.push(`[[${c.link}]]`);
          parts.push(`hp ${c._hp && c._hp[i - 1] !== undefined ? c._hp[i - 1] : rollDice(hd)}`);
          if (c.xp !== undefined) parts.push(`xp ${c.xp}`);
          if (c.hidden) parts.push("hidden");
          if (c.disp && c.disp !== "enemy") parts.push(c.disp);
          lines.push(parts.join(" "));
        }
        continue;
      }
      const parts = [];
      if (n > 1) parts.push(`${n}x`);
      if (!c.link || c.name !== base) parts.push(c.name);
      if (c.link) parts.push(`[[${c.link}]]`);
      // A statblock's own numbers always win; typed hp/ac/mod are only for
      // creatures without one.
      const sb = c.stats || {};
      if (c.hp !== undefined && sb.hp === undefined) parts.push(`hp ${c.hp}`);
      if (c.ac !== undefined && sb.ac === undefined) parts.push(`ac ${c.ac}`);
      if (c.mod !== undefined && sb.mod === undefined) parts.push(`mod ${signed(c.mod)}`);
      if (c.xp !== undefined) parts.push(`xp ${c.xp}`);
      if (c.hidden) parts.push("hidden");
      if (c.disp && c.disp !== "enemy") parts.push(c.disp);
      lines.push(parts.join(" "));
    }
    return lines;
  }

  async openNote(file) {
    const ws = this.app.workspace;
    const open = ws.getLeavesOfType("markdown").find((l) => l.view && l.view.file && l.view.file.path === file.path);
    if (open) { ws.setActiveLeaf(open, { focus: true }); return; }
    await ws.getLeaf("tab").openFile(file, { active: true });
  }

  /** Roll Initiative from an encounter card: writes the single Roll
   *  Initiative note, asks before replacing a running combat, rolls, and
   *  opens the sidebar (+ the note, if enabled). */
  /** Is any initiative running (the sidebar's, or ones running together)? */
  async anyRunning() {
    const refs = [...this.linkState().fights];
    const a = this.settings.active;
    if (a && !refs.some((r) => this.sameRef(r, a))) refs.push(a);
    for (const ref of refs) {
      const s = await this.findSession({ sourcePath: ref.path, id: ref.id });
      if (s && s.isRunning() && s.enc.combatants.length) return true;
    }
    return false;
  }

  /** Could another initiative be running? (cheap check for drawing a button) */
  othersMayRun(session) {
    const me = this.refOf(session);
    const a = this.settings.active;
    return this.linkState().fights.some((r) => !this.sameRef(r, me)) || (!!a && !this.sameRef(a, me));
  }
  /** Roll a fight from its own note and join it to the running initiative(s). */
  async runAlongside(session) {
    const L = this.linkState();
    const me = () => this.refOf(session);
    const running = (await this.loadLinked(session)).filter((s) => s !== session && s.isRunning() && !this.sameRef(this.refOf(s), me()));
    const a = this.settings.active;
    if (a && !this.sameRef(a, me()) && !running.some((s) => this.sameRef(this.refOf(s), a))) {
      const s = await this.findSession({ sourcePath: a.path, id: a.id });
      if (s && s !== session && s.isRunning()) running.push(s);
    }
    if (!running.length) {
      new Notice("No other initiative is running - starting this one on its own.");
      return this.startRoll(session);
    }
    if (!session.enc.id || session.dirty) await session.commit();
    if (!session.saved) {
      new Notice("Open the note itself so the combat block can be saved first.");
      return;
    }
    const holder = running.find((s) => this.sameRef(this.refOf(s), L.turn)) || running.find((s) => this.sameRef(this.refOf(s), a)) || running[0];
    L.fights = [...running.map((s) => this.refOf(s)), me()];
    L.turn = this.refOf(holder);
    await this.saveSettings();
    const go = async (values) => {
      await session.rollInitiative(values);
      await this.setActive(me());
      await this.revealView(true);
    };
    const pcs = session.enc.combatants.filter((c) => c.player);
    if (pcs.length && this.settings.askPlayerInitiative && !this.settings.autoRollPlayers && (!this.gp || this.gp.init === "roll" || this.gp.init === "fixed")) new PlayerInitModal(this, session, go).open();
    else await go(null);
  }

  /** mode "alongside": skip the question and run next to what's running. */
  async startEncounter(spec, sourcePath, mode) {
    const vault = this.app.vault;
    const L = this.linkState();
    let running = (await this.loadLinked()).filter((s) => s.isRunning());
    L.fights = L.fights.filter((r) => running.some((s) => this.sameRef(this.refOf(s), r)));
    if (!running.length) {
      // a fight from before several initiatives existed, still running
      const main = new Session(this, this.combatNotePath(), { first: true });
      if ((await main.loadFromFile()) && main.isRunning() && main.enc.combatants.length) {
        running = [main];
        L.fights = [this.refOf(main)];
        L.turn = this.refOf(main);
      }
    }
    let path = this.combatNotePath();
    let join = false;
    if (running.length) {
      const cur = running.find((s) => this.sameRef(this.refOf(s), this.settings.active)) || running.find((s) => this.sameRef(this.refOf(s), L.turn)) || running[0];
      const choice = mode === "alongside" ? "alongside" : await this.confirmOverwrite({ name: cur.enc.name, round: cur.enc.round, count: running.length, names: running.map((s) => s.enc.name || this.fightName(this.refOf(s))) });
      if (choice === "show") { await this.setActive(this.refOf(cur)); await this.revealView(true); return; }
      if (choice === "alongside") {
        join = true;
        path = this.freeCombatPath(running);
      } else if (choice === "overwrite") {
        path = cur.sourcePath;
        await cur.endCombat(); // passes the turn on if others keep running
        join = running.length > 1;
      } else return;
    }
    if (!join) { L.fights = []; L.turn = null; }
    let file = vault.getAbstractFileByPath(path);
    const plan = await this.resolveEncounter(spec, sourcePath);
    const id = randomId();
    const header = [spec.name ? `name ${spec.name}` : "name Encounter", `id ${id}`];
    const content = `# Roll Initiative\n\n\`\`\`${BLOCK}\n${[...header, ...(await this.planLines(plan, path))].join("\n")}\n\`\`\`\n`;
    if (file instanceof TFile) await vault.modify(file, content);
    else {
      const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      if (folder && !vault.getAbstractFileByPath(folder)) { try { await vault.createFolder(folder); } catch (e) { /* exists */ } }
      file = await vault.create(path, content);
    }
    const ref = { path, id };
    L.fights = [...L.fights.filter((r) => r.path !== path), ref];
    if (!join || !L.turn) L.turn = ref;
    await this.setActive(ref);
    if (this.settings.openCombatNote) await this.openNote(file);
    await this.revealView(true);
    const session = new Session(this, path, { id });
    if (await session.loadFromFile()) await this.startRoll(session);
  }

  // ---- several initiatives at once, one shared turn order ----
  // settings.linked = { fights: [{ path, id }], turn: { path, id } }. The fight
  // in `turn` is where play is; every other fight's `>` marker shows who acts
  // next there. Next walks all their creatures as one initiative order.

  sameRef(a, b) { return !!a && !!b && a.path === b.path && (a.id || "") === (b.id || ""); }
  refOf(s) { return { path: s.sourcePath, id: s.enc.id || "" }; }
  linkState() {
    const L = this.settings.linked;
    if (!L || !Array.isArray(L.fights)) this.settings.linked = { fights: [], turn: null };
    return this.settings.linked;
  }
  /** Is this fight one of several running together? */
  isLinked(session) {
    const L = this.linkState();
    return L.fights.length > 1 && L.fights.some((r) => this.sameRef(r, this.refOf(session)));
  }
  /** Linked and running, but the turn is in another initiative. */
  isWaiting(session) {
    return this.isLinked(session) && session.isRunning() && !this.sameRef(this.linkState().turn, this.refOf(session));
  }
  fightName(ref) {
    if (!ref) return "";
    const n = this._fightNames && this._fightNames.get(`${ref.path}|${ref.id || ""}`);
    return n || ref.path.split("/").pop().replace(/\.md$/, "");
  }
  /** The linked fights as sessions, in list order. `prefer` sessions (the one
   *  that was clicked) are used instead of fresh copies from the files. */
  async loadLinked(...prefer) {
    const views = this.app.workspace.getLeavesOfType(VIEW_TYPE).map((l) => l.view).filter((v) => v instanceof InitiativeView && v.session).map((v) => v.session);
    const pool = [...prefer.filter(Boolean), ...views];
    if (!this._fightNames) this._fightNames = new Map();
    const out = [];
    for (const ref of this.linkState().fights) {
      let s = pool.find((x) => this.sameRef(this.refOf(x), ref));
      if (!s) {
        s = new Session(this, ref.path, { id: ref.id });
        if (!(await s.loadFromFile())) continue;
      }
      this._fightNames.set(`${ref.path}|${ref.id || ""}`, s.enc.name || "");
      out.push(s);
    }
    return out;
  }
  /** Everyone who can act, from all the fights, as one initiative order
   *  (initiative, then modifier, then DEX, then fight order). */
  turnOrder(sessions, turnS) {
    const out = [];
    sessions.forEach((s, fi) => {
      if (!s.isRunning()) return;
      s.enc.combatants.forEach((c, ci) => {
        if (!s.canAct(c) && !(s === turnS && c.current)) return;
        const st = s.stat(c);
        out.push({ s, c, fi, ci, init: c.init ?? -Infinity, mod: st.mod ?? 0, dex: st.dex ?? 10 });
      });
    });
    return out.sort((a, b) => (a.init !== b.init ? (b.init > a.init ? 1 : -1) : 0) || b.mod - a.mod || b.dex - a.dex || a.fi - b.fi || a.ci - b.ci);
  }
  /** Who acts next in this fight after `c` (wrapping round). */
  nextInFight(s, c) {
    const list = s.enc.combatants;
    const i = list.indexOf(c);
    for (let k = 1; k <= list.length; k++) {
      const x = list[(i + k) % list.length];
      if (s.canAct(x)) return x;
    }
    return null;
  }
  /** Next / previous turn across all linked fights. False = not linked. */
  async linkedStep(dir, from) {
    if (!this.isLinked(from)) return false;
    const sessions = (await this.loadLinked(from)).filter((s) => s.isRunning());
    if (sessions.length < 2 || !sessions.includes(from)) return false;
    const L = this.linkState();
    const turnS = sessions.find((s) => this.sameRef(this.refOf(s), L.turn)) || sessions[0];
    const order = this.turnOrder(sessions, turnS);
    if (!order.length) return true;
    let round = Math.max(1, turnS.enc.round);
    const i = order.findIndex((e) => e.s === turnS && e.c.current);
    let j;
    if (i < 0) j = dir === 1 ? 0 : order.length - 1;
    else {
      j = i + dir;
      if (j >= order.length) { j = 0; round++; }
      else if (j < 0) { j = order.length - 1; round = Math.max(1, round - 1); }
    }
    const cur = i >= 0 ? order[i] : null;
    const to = order[j];
    if (dir === 1 && cur) {
      const expired = tickDurations(cur.c);
      if (expired.length) new Notice(`${cur.c.name}: ${expired.join(", ")} ended`);
      // the fight we leave now shows who acts next there
      if (cur.s !== to.s) {
        const n = this.nextInFight(cur.s, cur.c);
        for (const x of cur.s.enc.combatants) x.current = x === n;
      }
    }
    for (const x of to.s.enc.combatants) x.current = x === to.c;
    for (const s of sessions) s.enc.round = round;
    L.turn = this.refOf(to.s);
    await this.saveSettings();
    for (const s of sessions) if (s !== to.s) await s.commit();
    await to.s.commit();
    const st = to.s.stat(to.c);
    if (to.c.player && st.hp <= 0 && !st.dead) new Notice(`${to.c.name} is at 0 HP - roll a death saving throw`);
    // the sidebar follows the turn into the other initiative
    const a = this.settings.active;
    if (a && !this.sameRef(a, L.turn) && L.fights.some((r) => this.sameRef(r, a))) await this.setActive(L.turn);
    return true;
  }
  /** A fight that joins running initiatives takes their round, and its
   *  marker goes to whoever comes next there in the shared order. */
  async joinPosition(session) {
    if (!this.isLinked(session)) return null;
    const L = this.linkState();
    const others = (await this.loadLinked(session)).filter((s) => s !== session && s.isRunning());
    const turnS = others.find((s) => this.sameRef(this.refOf(s), L.turn));
    if (!turnS) {
      // nobody else holds the turn: this fight starts with it
      L.turn = this.refOf(session);
      await this.saveSettings();
      if (!others.length) return null;
      return { round: Math.max(1, others[0].enc.round), marker: null };
    }
    const round = Math.max(1, turnS.enc.round);
    const order = this.turnOrder([...others, session], turnS);
    const i = order.findIndex((e) => e.s === turnS && e.c.current);
    const after = order.slice(i + 1).find((e) => e.s === session);
    return { round, marker: after ? after.c : null };
  }
  /** A linked fight ended: drop it, and if it had the turn, pass the turn to
   *  whoever is next in the other fights. */
  async onFightEnded(session, at) {
    const L = this.linkState();
    const ref = this.refOf(session);
    if (!L.fights.some((r) => this.sameRef(r, ref))) return;
    const wasTurn = this.sameRef(L.turn, ref);
    // stopped back to setup (not ended): it stays in the list and rejoins
    // the shared order when it's rolled again
    const keep = !session.enc.ended;
    if (!keep) L.fights = L.fights.filter((r) => !this.sameRef(r, ref));
    const rest = (await this.loadLinked(session)).filter((s) => s !== session && s.isRunning());
    L.fights = L.fights.filter((r) => (keep && this.sameRef(r, ref)) || rest.some((s) => this.sameRef(this.refOf(s), r)));
    if (!rest.length) {
      L.turn = null;
      await this.saveSettings();
      return;
    }
    let target = wasTurn ? null : rest.find((s) => this.sameRef(this.refOf(s), L.turn)) || null;
    let bump = false;
    if (!target) {
      const marks = rest.map((s) => ({ s, c: s.enc.combatants.find((c) => c.current) })).filter((m) => m.c);
      const init = (m) => m.c.init ?? -Infinity;
      const byInit = (a, b) => (init(a) === init(b) ? 0 : init(b) > init(a) ? 1 : -1);
      // still to act this round: at or below where the ended fight stopped
      let pick = marks.filter((m) => at === undefined || at === null || init(m) <= at).sort(byInit)[0];
      if (!pick && marks.length) { pick = marks.sort(byInit)[0]; bump = true; }
      target = pick ? pick.s : rest[0];
    }
    L.turn = this.refOf(target);
    await this.saveSettings();
    if (bump) for (const s of rest) { s.enc.round++; await s.commit(); }
    if (wasTurn) new Notice(`${session.enc.name || "Initiative"} ${keep ? "stopped" : "ended"}. The turn goes on in ${target.enc.name || this.fightName(L.turn)}.`);
    // ended: show the fight that has the turn; stopped: stay, ready to roll again
    if (!keep && (this.sameRef(this.settings.active, ref) || wasTurn)) await this.setActive(L.turn);
  }
  /** First note name no running initiative uses: "Roll Initiative 2.md"… */
  freeCombatPath(running) {
    const base = this.combatNotePath();
    const used = new Set(running.map((s) => s.sourcePath));
    if (!used.has(base)) return base;
    const stem = base.replace(/\.md$/i, "");
    for (let n = 2; ; n++) if (!used.has(`${stem} ${n}.md`)) return `${stem} ${n}.md`;
  }
  /** The fight holding a character / creature note, when several run at once. */
  async fightWith(path) {
    if (!path || this.linkState().fights.length < 2) return null;
    for (const s of await this.loadLinked()) {
      if (!s.isRunning()) continue;
      if (s.enc.combatants.some((c) => { const r = s.r(c); return (r.path || (r.file && r.file.path)) === path; })) return s;
    }
    return null;
  }

  /** The running fight (sidebar's session if open, else loaded from file). */
  async syncSession(a = this.settings.active) {
    if (!a) return null;
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      const v = leaf.view;
      if (v instanceof InitiativeView && v.session && v.session.sourcePath === a.path && v.session.enc.id === a.id) return v.session;
    }
    const f = this.app.vault.getAbstractFileByPath(a.path);
    if (!(f instanceof TFile)) return null;
    const c = this._syncCache;
    if (c && c.path === a.path && c.id === a.id && c.mtime === f.stat.mtime) return c.session;
    const s = new Session(this, a.path, { id: a.id });
    if (!(await s.loadFromFile())) return null;
    this._syncCache = { path: a.path, id: a.id, mtime: f.stat.mtime, session: s };
    return s;
  }

  /** "alongside" | "overwrite" | "show" | null */
  confirmOverwrite(cur) {
    const many = (cur.count || 1) > 1;
    const msg = many
      ? `${cur.count} initiatives are running already (${(cur.names || []).filter(Boolean).join(", ")}). Run the new one alongside them, or overwrite ${cur.name || "the one in the sidebar"}?`
      : `There is an active initiative already${cur.name ? ` (${cur.name}, round ${cur.round})` : ` (round ${cur.round})`}. Run the new one alongside it, or overwrite it?`;
    return new ConfirmModal(this.app, "Active initiative", msg + " Initiatives running alongside share one turn order.", [
      { text: "Show current", value: "show" },
      { text: "Cancel", value: null },
      { text: "Overwrite", value: "overwrite", warning: true },
      { text: "Run alongside", value: "alongside", cta: true },
    ]).ask();
  }

  async withActive(fn) {
    const a = this.settings.active;
    if (!a) {
      new Notice("No combat is running in the sidebar.");
      return;
    }
    const view = this.app.workspace.getLeavesOfType(VIEW_TYPE).map((l) => l.view).find((v) => v instanceof InitiativeView && v.session);
    if (view) {
      await fn(view.session);
      return;
    }
    const session = new Session(this, a.path, { id: a.id });
    if (await session.loadFromFile()) await fn(session);
  }
}

module.exports = RollInitiativePlugin;
module.exports.default = RollInitiativePlugin;
module.exports._internals = {
  parseCombatantLine, parseBlock, serializeBlock, serializeCombatant, sortCombatants, stepTurn,
  tickDurations, rollDice, extractStatblock, looseYaml, statsFromCreature, xpForCr, normalizeCr,
  difficulty, sheetApplyDamage, sheetApplyHeal, sheetDeathSave, damageMonster, healMonster,
  findBlock, concentrationDc, Session, SheetBridge, CreatureResolver, StatblockView, setAtlasCounter, spreadGroupHp, DamageTargetModal,
  parseEncounterCreature, parseEncounterSpec, isNpcNote, quoteLinks, serializeEncounterSpec, difficultyWord,
  atlasEncounterToSpec, matchSheet, imageBaseName, AtlasLink, FriendlyFireModal, AreaDamageModal, saveFrom, actionInfo,
  GenericBridge, GENERIC_PRESETS, SHEET_SOURCES, yamlBlock, replaceYamlBlock, splitPair, getPath, genericPreset, genericProfile, genericSystem, genericFormula, genericMod, statsFromGeneric, genericZeroConditions, cardLabel, dealCards,
  SYSTEMS, CyberBridge, cpredHit, cpredWoundConditions, cpredDeathSave, statsFromCyberpunk, cpredInitMod,
  groupAlive, groupAreaHp, groupChunks, specAddText, folderPath, renderPlayerView, PlayerScreenChild, CombatWizardModal, DamageTargetModal, damageTargets, diceRollContext, conSaveFrom, concentrationCond, hpBand,
};
