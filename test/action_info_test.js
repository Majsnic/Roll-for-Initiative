// Run: NODE_PATH=test/mock node test/action_info_test.js
const ob = require("obsidian");
const { actionInfo, AreaDamageModal } = require("../main.js")._internals;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const F = (path) => Object.assign(new ob.TFile(), { path });
const goblin = F("Goblin.md"), sigmar = F("Sigmar (Atlas).md"), mage = F("Mage.md"), fireball = F("Fireball.md"), grasp = F("Shocking Grasp.md");
const sb = (o) => "```statblock\n" + JSON.stringify(o) + "\n```\n";
const texts = {
  "Goblin.md": sb({ name: "Goblin", actions: [
    { name: "Scimitar", desc: "Melee Attack Roll: +4, reach 5 ft. Hit: 5 (1d6 + 2) Slashing damage." },
    { name: "Shortbow", desc: "Ranged Attack Roll: +4, range 80/320 ft. Hit: 5 (1d6 + 2) Piercing damage." }] }),
  "Mage.md": sb({ name: "Mage", traits: [{ name: "Spellcasting", desc: "The mage casts spells (spell save DC 14, +6 to hit with spell attacks)." }],
    actions: [{ name: "Cone of Cold", desc: "Constitution Saving Throw: DC 14, each creature in a 60-foot Cone. Failure: 36 (8d8) Cold damage. Success: Half damage." }] }),
  "Fireball.md": "---\nDamage / Effect: 8d6 Fire\n---\nEach creature in a 20-foot-radius Sphere makes a Dexterity saving throw, taking 8d6 Fire damage on a failed save or half as much damage on a successful one.",
  "Shocking Grasp.md": "Make a melee spell attack. On a hit, the target takes 1d8 Lightning damage.",
};
const fm = { "Sigmar (Atlas).md": { statblock: true, spell_save_dc: 16, actions: [{ name: "Dagger", attack: "+5", damage: "1d4 + 2", type: "Piercing" }] }, "Fireball.md": { "Damage / Effect": "8d6 Fire" } };
const app = { vault: { cachedRead: async (f) => texts[f.path] || "" }, metadataCache: {
  getFileCache: (f) => ({ frontmatter: fm[f.path] }),
  getFirstLinkpathDest: (n) => ({ Fireball: fireball, "Shocking Grasp": grasp })[n] || null } };
(async () => {
  let a = await actionInfo(app, goblin, "Scimitar");
  ok(a.formula === "1d6+2" && /slash/i.test(a.type), "goblin scimitar: 1d6+2 slashing " + JSON.stringify(a));
  a = await actionInfo(app, goblin, "Multiattack: Shortbow");
  ok(a.formula === "1d6+2", "multiattack step: shortbow");
  a = await actionInfo(app, sigmar, "Dagger");
  ok(a.formula === "1d4+2" && a.type === "Piercing", "hero's dagger from the Atlas note fields " + JSON.stringify(a));
  a = await actionInfo(app, mage, "Cone of Cold");
  ok(a.ability === "con" && a.dc === 14 && a.half && a.formula === "8d8", "monster's save ability: CON DC 14, half, 8d8 " + JSON.stringify(a));
  a = await actionInfo(app, sigmar, "Fireball");
  ok(a.formula === "8d6" && a.ability === "dex" && a.dc === 16 && a.half, "hero's Fireball: 8d6, DEX, DC 16 from the hero, half " + JSON.stringify(a));
  a = await actionInfo(app, sigmar, "Shocking Grasp");
  ok(a.formula === "1d8" && !a.ability, "Shocking Grasp: 1d8, no save " + JSON.stringify(a));

  // the window: a monster's Fireball on two heroes; damage rolled at once, players type their saves
  const cs = [{ name: "Mage", current: true }, { name: "Luna", player: true }, { name: "Sigmar", player: true }];
  const s = { sourcePath: "R.md", enc: { id: "x", combatants: cs }, disp: (c) => (c.player ? "pc" : "enemy"), colour: (c) => (c.player ? "pc" : "enemy"), isGroup: () => false, stat: () => ({}) };
  const rolled = [];
  const plugin = { app: {}, rollMany: async (r) => { rolled.push(r[0].formula); return [30]; } };
  const m = new AreaDamageModal(plugin, {}, s, { spell: "Fireball", caster: "Mage", casterIsPc: false, action: { formula: "8d6", ability: "dex", dc: 15, half: true }, hits: [{ name: "Luna", tokens: ["l"] }, { name: "Sigmar", tokens: ["s"] }] });
  m.open();
  await new Promise((r) => setTimeout(r, 5));
  ok(rolled[0] === "8d6" && m.amount === 30, "monster's damage rolled when the window opens");
  m.setPlayerSave(m.rows[0], "17");
  m.setPlayerSave(m.rows[1], "9");
  ok(m.rows[0].tokens[0].outcome === "half" && m.rows[1].tokens[0].outcome === "full", "Luna's 17 saves (half), Sigmar's 9 fails (full)");
  const h = new AreaDamageModal(plugin, {}, s, { spell: "Fireball", caster: "Sigmar", casterIsPc: true, action: { formula: "8d6" }, hits: [{ name: "Luna", tokens: ["l"] }] });
  rolled.length = 0; h.open();
  await new Promise((r) => setTimeout(r, 5));
  ok(!rolled.length, "a hero's damage isn't rolled for them (the player rolls)");
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
