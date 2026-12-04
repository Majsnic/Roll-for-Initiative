// Run: NODE_PATH=test/mock node test/generic_system_test.js
// Other game systems: profiles, presets, initiative modes, health and armour
const I = require("../main.js")._internals;
const { Session, genericPreset, genericSystem, genericFormula, genericMod, statsFromGeneric, genericZeroConditions, cardLabel, dealCards, sortCombatants, GENERIC_PRESETS } = I;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
(async () => {
  // formulas and modifiers
  ok(genericFormula("1d20+mod", 3) === "1d20+3", "1d20+mod +3");
  ok(genericFormula("1d20+mod", -1) === "1d20-1", "1d20+mod -1");
  ok(genericFormula("1d20 + mod", 0) === "1d20", "no modifier");
  ok(genericFormula("2d6", 2) === "2d6+2", "no mod token: added on the end");
  ok(genericMod(14, "yes") === 2 && genericMod(2, "auto") === 2 && genericMod(16, "auto") === 3 && genericMod("+3", "no") === 3, "modifier vs ability score");

  // presets
  for (const id of Object.keys(GENERIC_PRESETS)) {
    const sys = genericSystem(genericPreset(id));
    ok(sys.id === "generic" && sys.conditions.length > 0 && !sys.concentration && !sys.difficulty, `preset ${id} is a working system`);
  }
  ok(genericPreset("pf2e").initProp === "perception" && genericPreset("coc").init === "fixed" && genericPreset("savage").init === "cards" && genericPreset("daggerheart").init === "spotlight" && genericPreset("osr").init === "side", "presets pick their initiative");

  // stats
  const pf = statsFromGeneric({ hp: 20, ac: 18, perception: 7, name: "Orc Brute" }, genericPreset("pf2e"));
  ok(pf.hp === 20 && pf.ac === 18 && pf.mod === 7, "PF2e: Perception is the initiative modifier " + JSON.stringify(pf));
  const sd = statsFromGeneric({ hp: 5, ac: 12, dex: 14 }, genericPreset("shadowdark"));
  ok(sd.mod === 2, "Shadowdark: DEX 14 → +2");
  const coc = statsFromGeneric({ hp: 12, armor: 1, dex: 65 }, genericPreset("coc"));
  ok(coc.mod === 65 && coc.ac === 1, "Call of Cthulhu: DEX 65 is the order, armour 1");
  const sw = statsFromGeneric({ wounds: 3, toughness: 6 }, genericPreset("savage"));
  ok(sw.hp === 3 && sw.ac === 6, "Savage Worlds: 3 wounds, Toughness 6");

  // 0 health
  ok(JSON.stringify(genericZeroConditions(0, "Dying", ["Prone"])) === '["Prone","Dying"]', "0 → Dying");
  ok(JSON.stringify(genericZeroConditions(4, "Dying", ["Dying", "Prone"])) === '["Prone"]', "back up → Dying gone");
  ok(JSON.stringify(genericZeroConditions(0, "", ["Prone"])) === '["Prone"]', "no 0 condition");

  // cards
  ok(cardLabel(60) === "A♠" && cardLabel(9) === "2♣" && cardLabel(61) === "Joker" && cardLabel(62) === "Joker", "card names");
  ok(cardLabel(57) === "A♣" && cardLabel(56) === "K♠", "ace of clubs beats king of spades");
  const d = dealCards(54);
  ok(new Set(d).size === 54, "a full deck, no duplicates");
  ok(dealCards(70).length === 70, "more creatures than cards: another deck");

  // a fight, per mode
  const make = (profile, list, rolls = []) => {
    const plugin = {
      gp: profile, settings: { groupInitiative: true }, sys: { id: "generic", profile },
      rollMany: async (r) => r.map(() => rolls.shift()), initFormula: (m) => genericFormula(profile.formula || "1d6", m),
      joinPosition: async () => null, linkedStep: async () => false, initLabel: (v) => (profile.init === "cards" ? cardLabel(v) : String(v)),
    };
    const sess = Object.create(Session.prototype);
    sess.plugin = plugin;
    sess.enc = { combatants: list, round: 0 };
    sess.sourcePath = "F.md";
    sess.stat = (c) => ({ mod: c.mod, dex: c.dex, ac: c.ac, hp: c.hp });
    sess.canAct = () => true;
    sess.disp = (c) => (c.player ? "pc" : c.ally ? "ally" : "enemy");
    sess.commit = async () => true;
    return sess;
  };
  // fixed (Call of Cthulhu)
  {
    const list = [{ name: "Ghoul", mod: 50 }, { name: "Ada", player: true, mod: 70 }, { name: "Bert", player: true, mod: 40 }];
    const s1 = make(genericPreset("coc"), list);
    await s1.rollInitiative(new Map());
    ok(list.map((c) => c.name).join() === "Ada,Ghoul,Bert" && list[0].current && list[0].init === 70, "CoC: DEX order, no rolls");
  }
  // side (OSR)
  {
    const list = [{ name: "Orc 1" }, { name: "Fighter", player: true }, { name: "Orc 2" }, { name: "Hireling", ally: true }].map((c) => ({ ...c, conditions: [] }));
    const s2 = make(genericPreset("osr"), list, [5, 5, 2, 6]); // tie first, rolled again
    await s2.rollInitiative();
    ok(list.slice(0, 2).every((c) => c.name.startsWith("Orc")) && list[0].init === 6 && list[2].init === 2, "OSR: tie rerolled, enemies' 6 beats the party's 2: " + list.map((c) => c.name + c.init).join());
    // next round: rolled again
    const s2b = s2; s2b.plugin.rollMany = async () => [4, 1];
    list.forEach((c) => (c.current = false)); list[3].current = true;
    await s2b.step(1);
    ok(list[0].player || list[0].ally, "OSR: a new round, a new roll: the party first now");
    ok(list[0].current && s2b.enc.round === 2, "round 2, the first of the new order has the turn");
  }
  // cards (Savage Worlds)
  {
    const list = [{ name: "Goblin 1", link: "[[Goblin]]" }, { name: "Goblin 2", link: "[[Goblin]]" }, { name: "Hero", player: true }, { name: "Wolf" }];
    const s3 = make(genericPreset("savage"), list);
    await s3.rollInitiative();
    const g = list.filter((c) => c.name.startsWith("Goblin"));
    ok(g[0].init === g[1].init, "Savage Worlds: goblins share a card");
    ok(list.every((c, i) => i === 0 || (list[i - 1].init >= c.init)), "high card first");
    ok(list.every((c) => cardLabel(c.init) !== "–"), "everyone has a card");
  }
  // spotlight (Daggerheart)
  {
    const list = [{ name: "Adversary" }, { name: "Hero", player: true }, { name: "Other", player: true }].map((c) => ({ ...c, conditions: [] }));
    const s4 = make(genericPreset("daggerheart"), list);
    await s4.rollInitiative();
    ok(list.map((c) => c.name).join() === "Adversary,Hero,Other" && list.every((c) => c.init === undefined) && list[0].current, "Daggerheart: no order, as listed");
    s4.isRunning = () => true;
    await s4.spotlight(list[2]);
    ok(list[2].current && !list[0].current, "spotlight moves to whoever the GM picks");
  }
  // soak (Call of Cthulhu armour)
  {
    const hits = [];
    const fake = { plugin: { gp: genericPreset("coc"), sys: { id: "generic" } }, stat: () => ({ ac: 2 }), isGroup: () => false, isLive: () => false,
      cpWounds: () => {}, checkAutoEnd: () => {}, commit: async () => {} };
    const c = { name: "Ada", hp: 10, maxHp: 10, conditions: [] };
    await Session.prototype.changeHp.call(fake, c, 5, "damage");
    ok(c.hp === 7, "armour 2 soaks: 5 damage → 3 (" + c.hp + ")");
    await Session.prototype.changeHp.call(fake, c, 1, "damage");
    ok(c.hp === 7, "a hit below the armour does nothing");
  }
  // block creatures get the 0 condition
  {
    const fake = { plugin: { gp: genericPreset("pf2e"), sys: { id: "generic" } } };
    const c = { name: "Orc", hp: 0, maxHp: 10, conditions: [{ name: "Prone" }] };
    Session.prototype.cpWounds.call(fake, c);
    ok(c.conditions.some((x) => x.name === "Dying"), "PF2e: 0 HP → Dying");
  }
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
// player notes: the bridge reads and writes the profile's properties
(async () => {
  const { GenericBridge, genericPreset } = require("../main.js")._internals;
  const fms = { "Players/Ada.md": { type: "player", hp: 12, hp_current: 9, armor: 1, dex: 70, conditions: [] } };
  const app = {
    metadataCache: { getFileCache: (f) => ({ frontmatter: fms[f.path] }) },
    fileManager: { processFrontMatter: async (f, fn) => fn(fms[f.path]) },
    workspace: { trigger: () => {} }, vault: { getMarkdownFiles: () => [{ path: "Players/Ada.md", basename: "Ada" }] },
  };
  const b = new GenericBridge({ app, settings: { generic: genericPreset("coc"), playersFolder: "Players" } });
  const f = { path: "Players/Ada.md", basename: "Ada" };
  let r = b.read(f);
  let p2 = 0, f2 = 0;
  const ok2 = (c, m) => { if (c) p2++; else { f2++; console.log("FAIL", m); } };
  ok2(r.hp === 9 && r.maxHp === 12 && r.ac === 1 && r.mod === 70, "reads Ada: " + JSON.stringify({ hp: r.hp, max: r.maxHp, ac: r.ac, mod: r.mod }));
  ok2(b.isSheet(fms["Players/Ada.md"], f) && b.partyGroups()[0].members[0] === "Ada", "Ada is a player");
  await b.damage(f, 20);
  ok2(fms["Players/Ada.md"].hp_current === 0 && fms["Players/Ada.md"].conditions.includes("Dying"), "0 HP: Dying written to the note");
  await b.heal(f, 3);
  ok2(fms["Players/Ada.md"].hp_current === 3 && !fms["Players/Ada.md"].conditions.includes("Dying"), "healed: Dying gone");
  console.log(`bridge: ${p2} passed, ${f2} failed`);
  if (f2) process.exit(1);
})();
