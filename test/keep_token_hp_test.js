// Run: NODE_PATH=test/mock node test/keep_token_hp_test.js
// A fight started from the map keeps HP the tokens lost before it; Damage / Heal works with no fight
const ob = require("obsidian");
const { AtlasLink } = require("../main.js")._internals;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const goblin = { name: "Goblin", hp: 7, maxHp: 7, conditions: [] };
  const sigmar = { name: "Sigmar", conditions: [] };
  const orcs = { name: "Orc", hp: 45, maxHp: 45, conditions: [] }; // a group of 3, 15 each
  let sheetHp = 58;
  const set = [];
  const tokens = {
    g: { resources: { hp: { current: 3, max: 7 } }, conditions: [] },
    s: { resources: { hp: { current: 40, max: 58 } }, conditions: [] },
    o1: { resources: { hp: { current: 15, max: 15 } }, conditions: [] },
    o2: { resources: { hp: { current: 5, max: 15 } }, conditions: [] },
    o3: { resources: { hp: { current: 15, max: 15 } }, conditions: [] },
  };
  const store = { getState: () => ({ objects: { tokens }, initiative: null, updateToken: (id, ch) => { tokens[id] = { ...tokens[id], ...ch }; } }) };
  const view = { atlasStore: store };
  const A = Object.create(AtlasLink.prototype);
  const session = {
    enc: { combatants: [goblin, sigmar, orcs] },
    isLive: (c) => c === sigmar, isRunning: () => false,
    stat: (c) => (c === sigmar ? { hp: sheetHp, maxHp: 58, conditions: [] } : c === orcs ? { hp: orcs.hp, maxHp: 45, each: 15, conditions: [] } : { hp: c.hp, maxHp: c.maxHp, conditions: [] }),
    setHpFromMap: async (c, v) => { set.push([c.name, v]); if (c === sigmar) sheetHp = v; else c.hp = v; },
    addCondition: async () => {}, removeCondition: async () => {},
  };
  A.plugin = { settings: { atlasSync: true }, syncSession: async () => session };
  A.views = new Map([[view, {}]]);
  A.pushed = new Map();
  A.loadConditionIds = async () => new Map();
  A.mapping = () => Object.assign(new Map([["Goblin", "g"], ["Sigmar", "s"]]), { groups: new Map([["Orc", ["o1", "o2", "o3"]]]) });
  A.askFriendlyFire = async () => { ok(false, "kept HP must not ask about friendly fire"); };
  A.push(view, session, new Map());
  ok(tokens.g.resources.hp.current === 3 && tokens.s.resources.hp.current === 40 && tokens.o2.resources.hp.current === 5, "the push doesn't heal the tokens");
  await wait(120);
  ok(goblin.hp === 3, "the goblin keeps 3/7: " + goblin.hp);
  ok(sheetHp === 40, "Sigmar's sheet takes the token's 40: " + sheetHp);
  ok(orcs.hp === 35, "the orcs' pool loses the 10 one of them lost: " + orcs.hp);
  // next pushes: normal again
  goblin.hp = 1;
  A.push(view, session, new Map());
  ok(tokens.g.resources.hp.current === 1, "later the fight drives the token again");

  // a token that isn't hurt doesn't change anything; a hero whose sheet is lower keeps the sheet
  const A2 = Object.create(AtlasLink.prototype);
  Object.assign(A2, { plugin: A.plugin, views: A.views, pushed: new Map(), loadConditionIds: A.loadConditionIds });
  A2.mapping = () => Object.assign(new Map([["Sigmar", "s"]]), { groups: new Map() });
  tokens.s = { resources: { hp: { current: 58, max: 58 } }, conditions: [] };
  sheetHp = 30;
  A2.push(view, session, new Map());
  ok(tokens.s.resources.hp.current === 30, "the sheet says 30, the token was full: token follows the sheet");

  // switched off
  const A3 = Object.create(AtlasLink.prototype);
  Object.assign(A3, { plugin: { settings: { atlasSync: true, atlasKeepTokenHp: false } }, views: A.views, pushed: new Map(), loadConditionIds: A.loadConditionIds });
  A3.mapping = () => Object.assign(new Map([["Goblin", "g"]]), { groups: new Map() });
  tokens.g = { resources: { hp: { current: 2, max: 7 } }, conditions: [] };
  goblin.hp = 7;
  A3.push(view, session, new Map());
  ok(tokens.g.resources.hp.current === 7, "setting off: the statblock's HP as before");

  // Damage / Heal with no fight
  const sheet = Object.assign(new ob.TFile(), { path: "Party/Sigmar.md", basename: "Sigmar" });
  const B = Object.create(AtlasLink.prototype);
  const calls = [];
  B.app = { vault: { getAbstractFileByPath: (p) => (p === "Party/Sigmar (Atlas).md" ? Object.assign(new ob.TFile(), { path: p }) : null) }, metadataCache: { getFileCache: () => ({}) } };
  B.plugin = { settings: { syncPlayers: true }, bridge: {
    sheetOfCompanion: (f) => (f.path === "Party/Sigmar (Atlas).md" ? sheet : null), isSheet: () => false,
    read: () => ({ hp: 20, maxHp: 58, temp: 5 }), damage: async (f, n) => calls.push(["damage", f.path, n]), heal: async (f, n) => calls.push(["heal", f.path, n]),
  } };
  const t2 = {
    s: { name: "Sigmar", statblockPath: "Party/Sigmar (Atlas).md", resources: { hp: { current: 58, max: 58 } } },
    w: { name: "Wolf", statblockPath: "Bestiary/Wolf.md", resources: { hp: { current: 11, max: 11 } } },
  };
  const v2 = { atlasStore: { getState: () => ({ objects: { tokens: t2 }, updateToken: (id, ch) => { t2[id] = { ...t2[id], ...ch }; } }) } };
  await B.hpOnTokens(v2, ["s", "w"], 8, false);
  ok(t2.w.resources.hp.current === 3, "the wolf's token: 11 → 3");
  ok(t2.s.resources.hp.current === 17 && calls[0][0] === "damage" && calls[0][1] === "Party/Sigmar.md" && calls[0][2] === 8, "Sigmar: 8 damage on the sheet, 5 temp first → token 17: " + t2.s.resources.hp.current);
  await B.hpOnTokens(v2, ["w"], 20, true);
  ok(t2.w.resources.hp.current === 11, "heal stops at max");
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
// − / + on a hero's token outside a fight reaches their sheet
(async () => {
  const ob2 = require("obsidian");
  const { AtlasLink: AL } = require("../main.js")._internals;
  let p2 = 0, f2 = 0;
  const ok2 = (c, m) => { if (c) p2++; else { f2++; console.log("FAIL", m); } };
  const sheet = Object.assign(new ob2.TFile(), { path: "Party/Sigmar.md" });
  let sheetHp = 58;
  const writes = [];
  const C = Object.create(AL.prototype);
  C.app = { vault: { getAbstractFileByPath: (p) => (p === "Party/Sigmar (Atlas).md" ? Object.assign(new ob2.TFile(), { path: p }) : null) }, metadataCache: { getFileCache: () => ({}) } };
  C.plugin = { settings: { atlasSync: true, syncPlayers: true }, bridge: {
    sheetOfCompanion: (f) => (f.path === "Party/Sigmar (Atlas).md" ? sheet : null), isSheet: () => false,
    read: () => ({ hp: sheetHp, maxHp: 58 }), setHp: async (f, v) => { writes.push([f.path, v]); sheetHp = v; },
  } };
  const toks = {
    s: { kind: "character", name: "Sigmar", statblockPath: "Party/Sigmar (Atlas).md", resources: { hp: { current: 58, max: 58 } } },
    w: { kind: "character", name: "Wolf", statblockPath: "Bestiary/Wolf.md", resources: { hp: { current: 11, max: 11 } } },
  };
  const v = { atlasStore: { getState: () => ({ objects: { tokens: toks } }) } };
  await C.syncHeroTokens(v);
  ok2(!writes.length, "first look writes nothing");
  toks.s = { ...toks.s, resources: { hp: { current: 55, max: 58 } } };
  toks.w = { ...toks.w, resources: { hp: { current: 6, max: 11 } } };
  await C.syncHeroTokens(v);
  ok2(writes.length === 1 && writes[0][1] === 55, "Sigmar's − reaches the sheet: " + JSON.stringify(writes));
  toks.s = { ...toks.s, resources: { hp: { current: 55, max: 58 } } };
  await C.syncHeroTokens(v);
  ok2(writes.length === 1, "no change, no write");
  // in a running fight the fight handles it
  C.liveFight = new Map([[v, { isRunning: () => true }]]);
  C.mapping = () => Object.assign(new Map([["Sigmar", "s"]]), { groups: new Map() });
  toks.s = { ...toks.s, resources: { hp: { current: 50, max: 58 } } };
  await C.syncHeroTokens(v);
  ok2(writes.length === 1, "a fighter's token is left to the fight");
  console.log(`hero tokens: ${p2} passed, ${f2} failed`);
  if (f2) process.exit(1);
})();
