// Run: NODE_PATH=test/mock node test/hero_hp_edit_test.js
// HP typed on a hero's token must stick while the hero's sheet catches up (it reads back a moment later)
const { AtlasLink } = require("../main.js")._internals;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
(async () => {
  const sigmar = { name: "Sigmar" };
  let sheetHp = 26; // what the sheet reads back (the metadata cache: late)
  const written = [];
  const tokens = { s: { resources: { hp: { current: 26, max: 30 } }, conditions: [] } };
  const store = { getState: () => ({ objects: { tokens }, updateToken: (id, ch) => { tokens[id] = { ...tokens[id], ...ch }; } }) };
  const view = { atlasStore: store };
  const A = Object.create(AtlasLink.prototype);
  const session = {
    enc: { combatants: [sigmar] }, isLive: () => true, stat: () => ({ hp: sheetHp, maxHp: 30, conditions: [] }),
    setHpFromMap: async (c, v) => { written.push(v); A.push(view, session, new Map()); }, // the write emits: a push runs before the cache updates
    addCondition: async () => {}, removeCondition: async () => {},
  };
  A.plugin = { settings: { atlasSync: true }, syncSession: async () => session };
  A.views = new Map([[view, {}]]);
  A.pushed = new Map();
  A.loadConditionIds = async () => new Map();
  const groups = new Map();
  A.mapping = () => Object.assign(new Map([["Sigmar", "s"]]), { groups });
  A.push(view, session, new Map());
  ok(tokens.s.resources.hp.current === 26, "start: 26");
  // the GM heals Sigmar's token to 30
  tokens.s = { ...tokens.s, resources: { hp: { current: 30, max: 30 } } };
  await A.pull(view);
  ok(written[0] === 30, "the sheet is told 30");
  ok(tokens.s.resources.hp.current === 30, "the stale 26 isn't written back over the token: " + tokens.s.resources.hp.current);
  await A.pull(view);
  ok(written.length === 1, "and the plugin doesn't take a bounce back as a new edit");
  sheetHp = 30; // the sheet catches up
  A.push(view, session, new Map());
  ok(tokens.s.resources.hp.current === 30 && !A.mapHold.has("s"), "caught up: hold released");
  // later the tracker changes HP (a goblin hit): the token follows
  sheetHp = 26;
  A.push(view, session, new Map());
  ok(tokens.s.resources.hp.current === 26, "tracker damage still reaches the token");
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
