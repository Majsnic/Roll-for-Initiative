// Run: NODE_PATH=test/mock node test/friendly_fire_test.js
const ob = require("obsidian");
const RI = require("../main.js");
const { AtlasLink, FriendlyFireModal } = RI._internals;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
// a fake fight: hero Luna (current turn), hero Sigmar, NPC Barkeep, goblin group, bugbear
function fight(current = "Luna") {
  const cs = [
    { name: "Luna", player: true, hp: 40, maxHp: 40 },
    { name: "Sigmar", player: true, hp: 30, maxHp: 30 },
    { name: "Barkeep", disp: "neutral", hp: 9, maxHp: 9 },
    { name: "Goblin A", group: 3, hp: 21, maxHp: 21, each: 7 },
    { name: "Bugbear", hp: 33, maxHp: 33 },
  ];
  cs.find((c) => c.name === current).current = true;
  const s = {
    sourcePath: "Roll Initiative.md", enc: { id: "x1", combatants: cs },
    isRunning: () => true,
    colour: (c) => (c.player ? "pc" : c.disp || "enemy"),
    stat: (c) => ({ hp: c.hp, each: c.each }),
    setHpFromMap: async (c, v) => { c.hp = v; },
    changeHp: async (c, n, mode) => { c.hp = mode === "heal" ? Math.min(c.maxHp, c.hp + n) : c.hp - n; },
  };
  return s;
}
const plugin = { settings: { atlasSync: true, askFriendlyFire: true }, app: {} };
const A = Object.create(AtlasLink.prototype); A.plugin = plugin; A.app = {};
(async () => {
  // pull: Combat+ applied a Fireball: Sigmar -14, Barkeep -9, Goblin tokens -7 -7, Bugbear -14
  const s = fight();
  plugin.syncSession = async () => s; plugin.findSession = async () => s;
  const tokens = {
    t_luna: { resources: { hp: { current: 40, max: 40 } } }, t_sig: { resources: { hp: { current: 16, max: 30 } } },
    t_bk: { resources: { hp: { current: 0, max: 9 } } }, g1: { resources: { hp: { current: 0, max: 7 } } },
    g2: { resources: { hp: { current: 0, max: 7 } } }, g3: { resources: { hp: { current: 7, max: 7 } } },
    t_bb: { resources: { hp: { current: 19, max: 33 } } },
  };
  const view = { atlasStore: { getState: () => ({ objects: { tokens } }) } };
  A.views = new Map([[view, {}]]);
  A.pushed = new Map([["t_luna", { hp: 40, max: 40, conds: new Set() }], ["t_sig", { hp: 30, max: 30, conds: new Set() }], ["t_bk", { hp: 9, max: 9, conds: new Set() }],
    ["g1", { hp: 7, conds: new Set() }], ["g2", { hp: 7, conds: new Set() }], ["g3", { hp: 7, conds: new Set() }], ["t_bb", { hp: 33, max: 33, conds: new Set() }]]);
  A.loadConditionIds = async () => new Map();
  const map = new Map([["Luna", "t_luna"], ["Sigmar", "t_sig"], ["Barkeep", "t_bk"], ["Bugbear", "t_bb"]]);
  map.groups = new Map([["Goblin A", ["g1", "g2", "g3"]]]);
  A.mapping = () => map;
  ob.Modal.opened.length = 0;
  await A.pull(view);
  const c = (n) => s.enc.combatants.find((x) => x.name === n);
  ok(c("Sigmar").hp === 16 && c("Barkeep").hp === 0 && c("Goblin A").hp === 7 && c("Bugbear").hp === 19, "map damage reached the tracker");
  const m = ob.Modal.opened[0];
  ok(!!m && m instanceof FriendlyFireModal, "window opened");
  ok(m && m.own.map((h) => h.name).join() === "Sigmar,Barkeep", "asks about Sigmar (own side) and Barkeep (NPC), not the enemies: " + (m && m.own.map((h) => h.name)));
  ok(m && m.own.find((h) => h.name === "Sigmar").lost === 14, "Sigmar lost 14");
  // untick Sigmar, keep Barkeep
  m.keep.set("Sigmar", false);
  await m.finish(false);
  ok(c("Sigmar").hp === 30, "Sigmar got his 14 back");
  ok(c("Barkeep").hp === 0, "Barkeep keeps the damage");
  ok(m.closed, "window closed");

  // an enemy's Fireball on the heroes + a goblin group: the goblins are the caster's side
  const s2 = fight("Bugbear");
  ob.Modal.opened.length = 0;
  A.askFriendlyFire(s2, [{ name: "Luna", lost: 10 }, { name: "Sigmar", lost: 10 }, { name: "Goblin A", lost: 7 }]);
  ok(ob.Modal.opened[0] && ob.Modal.opened[0].own.map((h) => h.name).join() === "Goblin A", "monster's turn: asks about the goblins, not the heroes");
  plugin.findSession = async () => s2;
  await ob.Modal.opened[0].finish(true);
  ok(s2.enc.combatants.find((x) => x.name === "Goblin A").hp === 21, "None of them: goblin pool back to 21");

  // only enemies hit: no window
  ob.Modal.opened.length = 0;
  A.askFriendlyFire(fight(), [{ name: "Bugbear", lost: 5 }, { name: "Goblin A", lost: 7 }]);
  ok(!ob.Modal.opened.length, "only enemies hit: no question");
  // a single creature hit: pull doesn't ask (needs 2+)
  // setting off: no window
  plugin.settings.askFriendlyFire = false;
  A.askFriendlyFire(fight(), [{ name: "Sigmar", lost: 5 }, { name: "Goblin A", lost: 7 }]);
  ok(!ob.Modal.opened.length, "setting off: no question");
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
