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
  A.plugin = { settings: { areaDamage: true }, app: {}, syncSession: async () => s };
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
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
