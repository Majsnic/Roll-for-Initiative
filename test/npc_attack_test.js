// Run: NODE_PATH=test/mock node test/npc_attack_test.js
const ob = require("obsidian");
const { AreaDamageModal, AtlasLink, actionInfo } = require("../main.js")._internals;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
(async () => {
  const cs = [
    { name: "Goblin Warrior", hp: 10, ac: 15, current: true },
    { name: "Luna", player: true, hp: 40, ac: 12 }, { name: "Sigmar", player: true, hp: 30, ac: 18 },
  ];
  const calls = [];
  const s = {
    sourcePath: "R.md", enc: { id: "x", combatants: cs }, isRunning: () => true,
    disp: (c) => (c.player ? "pc" : "enemy"), colour: (c) => (c.player ? "pc" : "enemy"),
    isGroup: () => false, stat: (c) => ({ ac: c.ac, saves: {} }),
    changeHp: async (c, n, mode) => { calls.push([c.name, n, mode]); },
  };
  let rolls = [];
  const asked = [];
  const settings = { rollNpcAttacks: true };
  const plugin = { app: {}, settings, findSession: async () => s,
    rollMany: async (r) => { asked.push(...r); return r.map(() => rolls.shift()); }, atlas: { tokenHpOf: () => undefined } };
  const A = Object.create(AtlasLink.prototype);
  A.plugin = plugin; A.app = {};
  const info = (bonus) => ({ spell: "Scimitar", caster: "Goblin Warrior", casterIsPc: false, noSave: true,
    action: { formula: "1d6+2", bonus }, hits: [{ name: "Luna", tokens: ["l"] }, { name: "Sigmar", tokens: ["s"] }] });

  // Luna: 9 + 4 = 13 vs AC 12 hits; Sigmar: 14 + 4 = 18 vs AC 18 hits; damage 6
  ob.Modal.opened.length = 0;
  rolls = [13, 18, 6];
  ok(await A.damageFor(s, cs[0], info(4), {}) === true, "monster attack handled");
  ok(!ob.Modal.opened.length, "no window for a monster's attack");
  ok(asked[0].formula === "1d20+4" && /AC 12/.test(asked[0].label), "attack rolled d20+4 vs AC: " + asked[0].label);
  ok(calls.length === 2 && calls.every((c) => c[1] === 6), "both hit for 6: " + JSON.stringify(calls));

  // a miss and a natural 20 (crit: dice again)
  calls.length = 0; asked.length = 0;
  rolls = [10, 24, 5, 3]; // Luna 10 < 12 miss; Sigmar nat 20 crit; extra 1d6 = 3; damage 5
  await A.damageFor(s, cs[0], info(4), {});
  ok(asked[2].formula === "1d6", "critical dice: just the dice: " + (asked[2] || {}).formula);
  ok(calls.length === 1 && calls[0][0] === "Sigmar" && calls[0][1] === 8, "Sigmar crit 5+3, Luna missed: " + JSON.stringify(calls));

  // natural 1 misses even against low AC; all missed: no damage rolled
  calls.length = 0; asked.length = 0;
  rolls = [5, 5];
  await A.damageFor(s, cs[0], info(4), {});
  ok(!calls.length && asked.length === 2, "both missed: no damage rolled or applied");

  // switch off: every attack hits, no attack rolls
  settings.rollNpcAttacks = false; calls.length = 0; asked.length = 0;
  rolls = [4];
  await A.damageFor(s, cs[0], info(4), {});
  ok(asked.length === 1 && asked[0].kind === "damage" && calls.length === 2, "off: only damage, both hit");
  settings.rollNpcAttacks = true;

  // a hero attacking: no attack roll, the window opens for typed damage
  ob.Modal.opened.length = 0; asked.length = 0;
  await A.damageFor(s, cs[1], { spell: "Dagger", caster: "Luna", casterIsPc: true, noSave: true, action: { formula: "1d4+3", bonus: 5 }, hits: [{ name: "Goblin Warrior", tokens: ["g"] }] }, {});
  ok(ob.Modal.opened.length === 1 && !asked.some((r) => r.kind === "attack"), "hero: window, no attack roll");

  // actionInfo reads the to-hit bonus
  const file = Object.assign(new ob.TFile(), { path: "Goblin Warrior.md" });
  const hero = Object.assign(new ob.TFile(), { path: "Sigmar.md" });
  const app = { vault: { cachedRead: async (f) => f.path !== "Goblin Warrior.md" ? "" : "```statblock\n" + JSON.stringify({ actions: [{ name: "Scimitar.", desc: "_Melee Attack Roll:_ +4, reach 5 ft. _Hit:_ 5 (1d6 + 2) Slashing damage." }] }) + "\n```\n" },
    metadataCache: { getFileCache: (f) => ({ frontmatter: f.path === "Sigmar.md" ? { statblock: true, actions: [{ name: "Dagger", attack: "+5", damage: "1d4 + 2" }] } : undefined }), getFirstLinkpathDest: () => null } };
  const b = await actionInfo(app, hero, "Dagger");
  ok(b && b.bonus === 5, "hero field attack +5: " + JSON.stringify(b));
  const a = await actionInfo(app, file, "Scimitar");
  ok(a && a.bonus === 4 && a.formula === "1d6+2", "Scimitar: +4 to hit, 1d6+2: " + JSON.stringify(a));
  // who attacked: the clicked statblock's token, else a bolt's start, else whose turn it is
  const view = { atlasStore: { getState: () => ({ objects: { tokens: { g: { x: 100, y: 100 }, l: { x: 300, y: 100 } } } }) } };
  A.combatantOfToken = (v, ss, id) => (id === "g" ? cs[0] : cs[1]);
  const now = Date.now();
  A.cpCaster = { id: "g", at: now - 3000 };
  ok(A.casterOf(view, s, [{ started: now, on: true }], cs[1]).c === cs[0], "clicked goblin's statblock on Luna's turn: the goblin attacks");
  A.cpCaster = null;
  ok(A.casterOf(view, s, [{ started: now, bolt: true, at: { x: 102, y: 99 } }], cs[1]).c === cs[0], "a bolt from the goblin's spot: the goblin");
  ok(A.casterOf(view, s, [{ started: now, on: true }], cs[1]).c === cs[1], "nothing known: whose turn it is");
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
