// Run: NODE_PATH=test/mock node test/follow_turn_test.js
// The map only pans where the players may look (the player window mirrors the GM's map)
const { AtlasLink } = require("../main.js")._internals;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const A = Object.create(AtlasLink.prototype);
const settings = {};
A.plugin = { settings };
const session = { disp: (c) => (c.player ? "pc" : "enemy") };
const hero = { name: "Sigmar", player: true };
const goblin = { name: "Goblin" };
A.tokensPlayersSee = (view, ids) => new Set(ids.filter((id) => id === "seen"));
ok(A.followsTurnOf({}, session, hero, ["h"]), "default: a hero's turn pans");
ok(!A.followsTurnOf({}, session, goblin, ["seen"]), "default: a monster's turn doesn't, even if seen");
settings.atlasFollowWho = "seen";
ok(A.followsTurnOf({}, session, goblin, ["seen"]), "seen: a monster the players can see pans");
ok(!A.followsTurnOf({}, session, goblin, ["hidden"]), "seen: a hidden monster doesn't");
settings.atlasFollowWho = "all";
ok(A.followsTurnOf({}, session, goblin, ["hidden"]), "all: every turn");
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
