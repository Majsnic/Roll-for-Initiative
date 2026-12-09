// Run: NODE_PATH=test/mock node test/combat_plus_115_test.js
// Combat+ 1.15: its flourish at the caster's feet (an "on a creature" effect on the caster, named after
// the spell) must not count as a hit on the caster; its caster field names who attacked
const { AtlasLink } = require("../main.js")._internals;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const effects = [];
const A = Object.create(AtlasLink.prototype);
A.plugin = { settings: { areaDamage: true } };
A.app = { plugins: { plugins: { "atlas-spell-effects": { settings: {}, effects } } } };
global.setTimeout = ((orig) => (fn, ms) => 0)(global.setTimeout);
A.watchCombatPlus(); // first look: what's there already is old
const now = Date.now();
effects.push({ id: "f1", name: "Fire Bolt", on: true, token: "goblin", flourish: true, lasting: false, started: now });
effects.push({ id: "c1", name: "Charmed", on: true, token: "luna", condition: true, lasting: true, started: now });
effects.push({ id: "preview", name: "Fire Bolt", bolt: true, started: now });
effects.push({ id: "b1", name: "Fire Bolt", bolt: true, at: { x: 0, y: 0 }, dir: 0, size: 30, lasting: false, started: now });
A.watchCombatPlus();
ok((A.cpPending || []).length === 1 && A.cpPending[0].id === "b1", "only the bolt counts: " + (A.cpPending || []).map((e) => e.id).join());
// caster named on the effect
const view = { atlasStore: { getState: () => ({ objects: { tokens: { goblin: { x: 0, y: 0 }, luna: { x: 500, y: 0 } } } }) } };
const cs = [{ name: "Goblin" }, { name: "Luna", player: true }];
A.combatantOfToken = (v, s, id) => (id === "goblin" ? cs[0] : id === "luna" ? cs[1] : null);
A.cpCaster = null;
ok(A.casterOf(view, {}, [{ started: now, on: true, token: "luna", rollBy: "goblin" }], cs[1]).c === cs[0], "rollBy names the goblin");
ok(A.casterOf(view, {}, [{ started: now, on: true, token: "luna", caster: "goblin" }], cs[1]).tid === "goblin", "caster names the goblin's token");
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
