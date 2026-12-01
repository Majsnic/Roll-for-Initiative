// Run: NODE_PATH=test/mock node test/group_hit_test.js
const { Session, spreadGroupHp } = require("../main.js")._internals;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
(async () => {
  const hits = [];
  const fake = {
    isGroup: () => true, plugin: { sys: { id: "dnd5e" }, atlas: { tokenHpOf: (id) => ({ g1: 7, g2: 3 })[id] } },
    groupHit: async (c, amt, mode) => hits.push([amt, mode]),
  };
  const c = { name: "Goblin" };
  await Session.prototype.changeHp.call(fake, c, 12, "damage", "g1");
  ok(hits[0][0] === 7, "12 on a goblin token with 7 HP: the pool loses 7, not 12 (" + hits[0][0] + ")");
  await Session.prototype.changeHp.call(fake, c, 12, "damage", "g2");
  ok(hits[1][0] === 3, "a hurt goblin with 3 HP left: the pool loses 3");
  await Session.prototype.changeHp.call(fake, c, 12, "damage");
  ok(hits[2][0] === 12, "no token picked (the group's row): the pool takes all 12");
  await Session.prototype.changeHp.call(fake, c, 12, "heal", "g1");
  ok(hits[3][0] === 12 && hits[3][1] === "heal", "healing isn't capped");
  // then the spread: the picked token falls, the others stay full
  ok(JSON.stringify(spreadGroupHp([7, 7, 7], 14, 7, 0)) === "[0,7,7]", "the picked goblin falls, the rest untouched");
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
