// Run: NODE_PATH=test/mock node test/new_fight_tokens_test.js
// A new fight on tokens an earlier fight already used still keeps the HP they lost in between
const { AtlasLink } = require("../main.js")._internals;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const tokens = {
    g: { resources: { hp: { current: 7, max: 7 } }, conditions: [] },
    o1: { resources: { hp: { current: 15, max: 15 } }, conditions: [] },
    o2: { resources: { hp: { current: 15, max: 15 } }, conditions: [] },
  };
  const store = { getState: () => ({ objects: { tokens }, initiative: null, updateToken: (id, ch) => { tokens[id] = { ...tokens[id], ...ch }; } }) };
  const view = { atlasStore: store };
  const make = (id) => {
    const goblin = { name: "Goblin", hp: 7, maxHp: 7, conditions: [] };
    const orcs = { name: "Orc", hp: 30, maxHp: 30, conditions: [] };
    return {
      goblin, orcs, sourcePath: "Roll Initiative.md", enc: { id, combatants: [goblin, orcs] },
      isLive: () => false, isRunning: () => true,
      stat: (c) => (c === orcs ? { hp: orcs.hp, maxHp: 30, each: 15, conditions: [] } : { hp: c.hp, maxHp: c.maxHp, conditions: [] }),
      setHpFromMap: async (c, v) => { c.hp = v; },
      addCondition: async () => {}, removeCondition: async () => {},
    };
  };
  const A = Object.create(AtlasLink.prototype);
  let session = make("first");
  A.plugin = { settings: { atlasSync: true }, syncSession: async () => session };
  A.views = new Map([[view, {}]]);
  A.pushed = new Map();
  A.mapping = () => Object.assign(new Map([["Goblin", "g"]]), { groups: new Map([["Orc", ["o1", "o2"]]]) });
  A.askFriendlyFire = async () => {};
  A.loadConditionIds = async () => new Map();
  // the first fight: everything full, pushed
  A.push(view, session, new Map());
  // between fights: − on the tokens; the old fight takes it (its pull)
  tokens.g = { ...tokens.g, resources: { hp: { current: 4, max: 7 } } };
  tokens.o2 = { ...tokens.o2, resources: { hp: { current: 9, max: 15 } } };
  await A.pull(view);
  // a new fight on the same tokens, everyone full from the statblocks
  session = make("second");
  A.push(view, session, new Map());
  ok(tokens.g.resources.hp.current === 4, "the goblin's token isn't healed: " + tokens.g.resources.hp.current);
  ok(tokens.o2.resources.hp.current === 9, "the orc's token isn't healed: " + tokens.o2.resources.hp.current);
  await wait(120);
  ok(session.goblin.hp === 4, "the new fight's goblin starts at 4: " + session.goblin.hp);
  ok(session.orcs.hp === 24, "the new fight's orc pool starts at 24: " + session.orcs.hp);
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
