// Run: NODE_PATH=test/mock node test/area_damage_test.js
const ob = require("obsidian");
const { AreaDamageModal, AtlasLink, saveFrom } = require("../main.js")._internals;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
(async () => {
  ok(saveFrom({ stats: [8, 14, 10, 10, 8, 8] }, "dex") === 2, "DEX save from the score");
  ok(saveFrom({ saves: [{ dexterity: 5 }], stats: [8, 14, 10, 10, 8, 8] }, "dex") === 5, "DEX save from saves");
  ok(saveFrom({ saves: "Dex +6, Wis +3" }, "wis") === 3, "WIS save from text");
  // a fight: Luna (hero, casting), goblin group of 3, bugbear, Sigmar (hero)
  const cs = [
    { name: "Luna", player: true, hp: 40, current: true }, { name: "Goblin A", group: 3, hp: 21 },
    { name: "Bugbear", hp: 33 }, { name: "Sigmar", player: true, hp: 30 },
  ];
  const calls = [];
  const s = {
    sourcePath: "R.md", enc: { id: "x", combatants: cs }, isRunning: () => true,
    disp: (c) => (c.player ? "pc" : "enemy"), colour: (c) => (c.player ? "pc" : "enemy"),
    isGroup: (c) => !!c.group, stat: (c) => ({ saves: c.player ? {} : { dex: 1 } }),
    changeHp: async (c, n, mode) => { calls.push([c.name, n, mode]); c.hp -= n; },
  };
  const tokHp = { g1: 7, g2: 3, g3: 7 };
  const plugin = { app: {}, findSession: async () => s, rollMany: async (r) => r.map((x, i) => [5, 18, 4, 20][i]), atlas: { tokenHpOf: (id) => tokHp[id] } };
  const m = new AreaDamageModal(plugin, {}, s, { spell: "Fireball", caster: "Luna", hits: [{ name: "Goblin A", tokens: ["g1", "g2", "g3"] }, { name: "Bugbear", tokens: ["b"] }, { name: "Sigmar", tokens: ["s"] }] });
  m.open();
  m.dc = 15;
  await m.rollSaves();
  const g = m.rows[0];
  ok(g.tokens.map((t) => t.outcome).join() === "full,half,full", "goblins: 5 fails, 18 saves (half), 4 fails: " + g.tokens.map((t) => t.outcome));
  ok(m.rows[1].tokens[0].outcome === "half", "bugbear rolled 20: half");
  ok(m.rows[2].tokens[0].outcome === "full" && !m.rows[2].tokens[0].roll, "Sigmar (player) isn't rolled for, stays Full");
  m.rows[2].tokens[0].outcome = "half"; // he says he saved
  m.amountEl = { value: "28" };
  await m.apply();
  const call = (n) => calls.find((c) => c[0] === n);
  ok(call("Goblin A") && call("Goblin A")[1] === 7 + 3 + 7, "group: 28 on g1 (7 left) + 14 on g2 (3 left) + 28 on g3 (7 left) = 17, no spill: " + (call("Goblin A") || [])[1]);
  ok(call("Bugbear")[1] === 14, "bugbear half: 14");
  ok(call("Sigmar")[1] === 14, "Sigmar half: 14");
  ok(plugin.hitFocus && plugin.hitFocus.get("Goblin A").per.get("g2") === 3, "each goblin token's own loss is passed to the map");

  // onNewArea: Combat+ rolling for NPCs only, hero's turn: asks; monster's turn: leaves it to Combat+
  const A = Object.create(AtlasLink.prototype);
  const cp = { settings: { rolling: true, rollWho: "npcs", areas: { m1: { effect: "e1" } } }, effects: [{ id: "e1", name: "Fireball", lasting: false }] };
  A.app = { plugins: { plugins: { "atlas-spell-effects": cp } } };
  A.plugin = { settings: { areaDamage: true }, app: {}, syncSession: async () => s, findSession: async () => s, atlas: plugin.atlas };
  const view = { atlasStore: { getState: () => ({ objects: { measures: { m1: { shape: "circle" } }, tokens: {} } }) },
    serviceManager: { getRendererService: () => ({ getRenderer: () => ({ tokensInMeasure: () => ["g1", "b"] }) }) } };
  A.combatantOfToken = (v, ss, id) => (id === "b" ? cs[2] : cs[1]);
  ob.Modal.opened.length = 0;
  ok(await A.onNewArea(view, "m1") === true && ob.Modal.opened[0].info.spell === "Fireball", "hero's Fireball: the window opens, named");
  ok(ob.Modal.opened[0].info.hits.map((h) => h.name).join() === "Goblin A,Bugbear", "with who's in the area");
  cs[0].current = false; cs[2].current = true;
  ok(await A.onNewArea(view, "m1") === false, "monster's turn: Combat+ rolls it, no window");
  cs[2].current = false; cs[0].current = true;
  cp.settings.rollWho = "all";
  ok(await A.onNewArea(view, "m1") === false, "Combat+ rolling for everyone: no window");
  cp.settings.rollWho = "npcs"; cp.effects[0].lasting = true;
  ok(await A.onNewArea(view, "m1") === false, "lasting spell: no window");
  // Combat+ casts at creatures: Shocking Grasp on a goblin, a Fire Bolt at the bugbear
  cs[0].current = true; cs[2].current = false; cp.settings.rollWho = "npcs";
  const toks = { g1: { x: 100, y: 100, size: 1 }, b: { x: 400, y: 100, size: 1 }, luna: { x: 100, y: 300, size: 1 } };
  const view2 = { atlasStore: { getState: () => ({ mapPath: "map", grid: { size: 70 }, objects: { tokens: toks } }) } };
  A.mapViews = () => [view2];
  A.combatantOfToken = (v, ss, id) => ({ g1: cs[1], b: cs[2], luna: cs[0] })[id];
  A.spellKind = async (n) => (/cure/i.test(n) ? "healing" : /shield/i.test(n) ? null : "damage");
  ob.Modal.opened.length = 0;
  A.cpPending = [
    { name: "Shocking Grasp", on: true, token: "g1", map: "map", started: Date.now() },
    { name: "Fire Bolt", bolt: true, at: { x: 100, y: 300 }, dir: Math.atan2(100 - 300, 400 - 100), size: Math.hypot(300, 200) / 14, map: "map", started: Date.now() },
    { name: "Shield", on: true, token: "luna", map: "map", started: Date.now() },
    { name: "Cure Wounds", on: true, token: "luna", map: "map", started: Date.now() },
  ];
  let stopped = 0;
  cp.placing = { stop: () => { stopped++; cp.placing = null; } };
  await A.flushCombatPlus();
  ok(stopped === 1 && !cp.placing, "Combat+'s click-a-target mode is ended before the window opens");
  const names = ob.Modal.opened.map((x) => `${x.info.spell}:${x.info.hits.map((h) => h.name)}:${x.info.heal ? "heal" : "dmg"}`);
  ok(names.join("|") === "Shocking Grasp:Goblin A:dmg|Fire Bolt:Bugbear:dmg|Cure Wounds:Luna:heal", "casts at creatures open the window (Shield skipped): " + names.join("|"));
  const heal = ob.Modal.opened[2];
  ok(heal.ability === "none" && heal.heal, "healing: no save");
  heal.amountEl = { value: "9" };
  calls.length = 0;
  await heal.apply();
  ok(calls[0] && calls[0][0] === "Luna" && calls[0][1] === 9 && calls[0][2] === "heal", "Cure Wounds heals Luna 9");
  // monster's turn: Combat+ rolls those itself
  cs[0].current = false; cs[2].current = true;
  ob.Modal.opened.length = 0;
  A.cpPending = [{ name: "Shocking Grasp", on: true, token: "g1", map: "map", started: Date.now() }];
  await A.flushCombatPlus();
  ok(!ob.Modal.opened.length, "monster's turn: no window");
  cs[2].current = false; cs[0].current = true;

  // Combat+ rolling off: a monster's plain hit on a hero lands straight away; a save on a hero asks
  cp.settings.rolling = false;
  cs[0].current = false; cs[2].current = true; // the bugbear's turn
  A.plugin.rollMany = async (r) => r.map(() => 9);
  A.actionOf = async (v, ss, c, n) => (n === "Morningstar" ? { formula: "2d8+2" } : n === "Thunder Wave" ? { formula: "2d8", ability: "con", dc: 13, half: true } : {});
  ob.Modal.opened.length = 0; calls.length = 0;
  A.cpPending = [{ name: "Morningstar", bolt: true, at: { x: 400, y: 100 }, dir: Math.atan2(200, -300), size: Math.hypot(300, 200) / 14, map: "map", started: Date.now() }];
  await A.flushCombatPlus();
  ok(!ob.Modal.opened.length && calls.some((c) => c[0] === "Luna" && c[1] === 9), "monster's plain hit on Luna: no window, 9 damage applied " + JSON.stringify(calls));
  calls.length = 0;
  A.cpPending = [{ name: "Thunder Wave", on: true, token: "luna", map: "map", started: Date.now() }];
  await A.flushCombatPlus();
  ok(ob.Modal.opened.length === 1 && !calls.length, "monster's save spell on Luna: the window asks for her save");
  ob.Modal.opened.length = 0;
  A.cpPending = [{ name: "Thunder Wave", on: true, token: "g1", map: "map", started: Date.now() }];
  await A.flushCombatPlus();
  ok(!ob.Modal.opened.length && calls.some((c) => c[0] === "Goblin A"), "a save only a monster makes: rolled and applied, no window");
  cs[2].current = false; cs[0].current = true; // Luna's turn
  calls.length = 0; ob.Modal.opened.length = 0;
  A.cpPending = [{ name: "Shocking Grasp", on: true, token: "luna", map: "map", started: Date.now() }];
  await A.flushCombatPlus();
  ok(!ob.Modal.opened.length && !calls.length, "a hero hitting only their own side: no window");

  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
