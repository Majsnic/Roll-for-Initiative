// Run: NODE_PATH=test/mock node test/auto_group_test.js
const { AtlasLink } = require("../main.js")._internals;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const A = Object.create(AtlasLink.prototype);
A.plugin = { settings: { atlasAutoGroup: true } };
// a whole map: 12 goblins (5 of them in a marked group -> remainder 7), 8 commoners, 1 boss, 3 guards
const spec = { players: [{ link: "Luna" }], creatures: [
  { name: "Goblin", count: 7, group: false }, { name: "Goblin", count: 5, group: 5 },
  { name: "Commoner", count: 8 }, { name: "Goblin Boss", count: 1 }, { name: "Guard", count: 3, group: false }, { name: "Rat", count: 4, isLink: false },
] };
A.autoGroupSpec(spec);
const g = (n, i = 0) => spec.creatures.filter((c) => c.name === n)[i];
ok(g("Goblin").group === 7, "unmarked goblins: one group of 7");
ok(g("Goblin", 1).group === 5, "marked group stays 5");
ok(g("Commoner").group === 8, "8 commoners: one group");
ok(!g("Goblin Boss").group, "a single boss stays single");
ok(g("Guard").group === 3, "3 guards: one group");
ok(!g("Rat").group, "tokens with no statblock note stay one by one");
ok(spec.players.length === 1 && !spec.players[0].group, "players untouched");
A.plugin.settings.atlasAutoGroup = false;
const s2 = { players: [], creatures: [{ name: "Orc", count: 4, group: false }] };
A.autoGroupSpec(s2);
ok(s2.creatures[0].group === false, "setting off: one by one");
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
