# Changelog

## Unreleased

- **Damage and Heal on the map without a fight.** Select tokens on an Atlas map and the bar at the bottom has the amount box with **Damage** and **Heal** even when no initiative is running. It changes the tokens' HP; a hero's token changes their character sheet too (temp HP first, the sheet's own rules).
- **HP changed with Atlas's − / + on a hero's token sticks.** Outside a fight, that change now goes to the hero's character sheet too (as Damage / Heal on our bar already did), so the token no longer jumps back to the sheet's old number later.
- **A fight keeps the damage from before it.** (Rolling initiative also re-reads the fight first, so HP taken from the map while the players typed their rolls isn't rolled over.) Starting initiative from the map no longer heals the tokens: a hurt monster's token keeps its HP, a hurt group's pool loses what its tokens lost, and a hero's token that's lower than their sheet writes that to the sheet. Settings → Atlas VTT → *Keep the tokens' HP when a fight starts* (on by default).

## 1.11.4

- **Works with Combat+ for Atlas VTT 1.15.** Combat+'s new flourish at a caster's feet looked like a spell landing on the caster, so a Fireball or Fire Bolt could also hit (or ask about) whoever cast it. The flourish, condition auras and aiming previews are now ignored; only real hits count.
- When Combat+ says who cast a spell, that's who the caster is.

## 1.11.3

- **Fixed: Atlas VTT with Cyberpunk RED or another game system.** Player characters' rows stopped drawing partway, and syncing with the Atlas map failed ("atlasNoteOf is not a function", "sheetOfCompanion is not a function"). Two lookups that only exist for D&D character sheets were also asked of the other systems' sheets. Reported in [issue #1](https://github.com/Majsnic/Roll-for-Initiative/issues/1) by Axenor-ale, thank you!

## 1.11.2

- **The map no longer gives away hidden monsters.** The player window shows your Atlas map, so when the turn moved to a monster the players can't see, panning there showed them where it was. Now the map only pans on heroes' turns by default. Settings → Atlas VTT → *Center the map on whose turn it is*: Never / Heroes' turns only / Heroes, and creatures the players can see / Every turn.

## 1.11.1

- Shorter plugin description, so it fits Obsidian's 250-character limit for the Community plugins list. Nothing else changed.

## 1.11.0

- **Other game systems.** Settings → Game system → *Other system* runs any system, with ready-made presets you can change: **Pathfinder 2e**, **Shadowdark**, **OSR (side initiative)**, **Call of Cthulhu**, **Savage Worlds** and **Daggerheart**, or your own rules:
  - **How turns are ordered:** everyone rolls a formula (`1d20+mod`, `2d6+mod`…, the modifier read from any statblock or note property, or worked out from an ability score); a fixed order by a stat, no roll (Call of Cthulhu's DEX); side initiative, one roll for the party and one for the enemies (OSR); action cards, a card each with high card first and Jokers (Savage Worlds); or spotlight, no order at all, where you click the light on whoever acts next (Daggerheart). Side rolls and cards can be done again every round.
  - **Names and properties:** what health and armour are called (HP, Wounds / AC, Toughness, Evasion) and which statblock or note properties they come from.
  - **Armour that soaks damage** (Call of Cthulhu), and a condition added at 0 health (Down, Dying, Incapacitated) that goes away when health comes back.
  - **Your own conditions list.**
  - **Player characters** are notes with `type: player` (or in the players folder): their health and conditions are written back to the note.
  - D&D 5e and Cyberpunk RED work exactly as before.
- **Character sheets of other systems.** Player characters' health and conditions can come from:
  - **a character sheet plugin**: sheet plugins can connect through the new `registerSheetProvider` API, and their characters are read and changed through the plugin itself (Settings lists the connected ones);
  - **a YAML code block in the note**: [TTRPG Sheet Kit](https://github.com/progressify/ttrpg-sheet-kit) works out of the box, and any other block can be named, with paths like `hp.value` and values like `24/30` (current / max). Only that block is rewritten, the rest of the note stays as it is;
  - or the note's properties, as before.

## 1.10.0

Combat+ for Atlas VTT attacks and spells now land in the fight, with your table's dice where they matter.

- **Spells and attacks hit the fight.** Cast or attack with [Combat+ for Atlas VTT](https://github.com/dewwwwwws-stack/atlas-spell-effects) on the map (a spell's area, Shocking Grasp or Fire Bolt at a creature, a goblin's Scimitar, a hero's Dagger) and the damage reaches the tokens and the tracker. Spells with no damage (Shield, Bless) don't ask; healing spells heal.
- **Players roll their own dice.** A hero's attack or spell opens a window: type the damage the player rolled (or roll it), pick Hit / Half / Miss, Apply. When a monster's effect needs a hero's saving throw, each hero gets a box for the save they rolled at the table, and it's checked against the DC.
- **Monsters and NPCs roll for you.** Their attack (d20 + to-hit bonus from the statblock) is rolled against each target's AC: a hit takes the rolled damage, a natural 20 adds the damage dice again, a miss says so. Monsters' saves are rolled too, each token its own. Switch it off in Settings → Atlas VTT → *Roll monsters' and NPCs' attacks*, and every attack simply hits.
- **The real attacker counts.** The creature whose statblock button you clicked (or the token a bolt starts from) is the attacker, not whoever's turn it is, so a goblin's attack on a hero's turn is still rolled as the goblin's.
- **Spell areas.** Everyone inside a spell's area is listed: type or roll the damage, pick the save and DC (read from the spell note or statblock), **Roll monsters' saves**, set Full / Half / None, Apply. Each goblin in a group loses its own share, never more than it has left. Lasting spells (Spirit Guardians…) don't ask.
- **The window sits in the top right corner of the map** and doesn't dim the screen, so the GM sees the animations too.
- Combat+'s "click more targets" mode ends 0.1 s after the click, so you don't need a right-click before using the window.
- **Fixed:** HP changed directly on a hero's token no longer snaps back to the tracker's last number while the character sheet saves.
- **Fixed:** a spell was skipped when Combat+'s SRD copy of its note came first and had no *Damage / Effect*; every note of that name and the spell's text are checked now.

## 1.9.0
- **Glow around the tokens on the players' window** (experimental): Atlas's player window (Atlas 0.21+) shows a band of colour around every fighter's token: heroes blue, enemies red, allies green, NPCs yellow. Never on the GM's map, and only on tokens the players can see (not hidden, not in fog or darkness), so nothing is given away. Settings → Atlas VTT.
- **Turn ring on the players' window** (experimental): on a hero's turn the ring shows around that hero on the player window too; never on enemies, allies or NPCs, and only where the players can see the token. Settings → Atlas VTT.
- **A hit on one token of a group is a hit on one creature.** 12 damage on a goblin token with 7 HP left kills that goblin; the other 5 don't spill onto the rest of the group (clicking the token in *Who takes the damage?*, or Damage on the bar with one token selected). A hit on the group's row, or on several of its tokens, still comes off the pool.
- **Roll initiative from the map groups the same creatures automatically.** Select a whole map and press Roll initiative: every creature with two or more tokens fights as one group (one row, shared HP pool), so the tracker stays short. Groups you marked stay as marked; player characters and tokens without a statblock note are never grouped. Settings → Atlas VTT → *Group the same creatures automatically*.
- The turn ring sits inside the map, so Atlas's own cards (Ctrl+hover statblock, menus) appear over it.
- Damage on one token of a group: that token takes the hit, not a random one.
- HP edited on a map token isn't overwritten before it's read back; overkill or over-healing on a group token moves the pool only by what the token really lost or gained.
- Saved rolls in a map's dice log no longer open "Who takes the damage?" when the map loads.
- The sidebar tracker's header (Next / Previous) stays in view while the list scrolls.
- New command *Atlas: diagnostics*: saves a report note about how Atlas looks to the plugin.
- **Works with Combat+ for Atlas VTT:** damage its spell areas apply to tokens comes into the fight (groups, character sheets). When one hit damages several fighters and some are on the side of whoever's turn it is (or neutral NPCs), a window asks which of them really take it; the unticked ones get their HP back. Settings → Atlas VTT → *Ask when area damage hits your own side*.

## 1.8.3
- **Fights from the Atlas map, in Roll for Initiative's own tracker.** Select tokens on the map (Shift-click or drag a box) and press **Roll initiative** on the bar at the bottom of the map. A marked group comes in whole. While a fight runs, selected tokens that aren't in it get **Add to fight**. (Command: *Atlas: roll initiative for the selected tokens*.)
  - The fight runs in Roll for Initiative only; Atlas's own initiative tracker is left alone. HP and conditions still sync to the tokens, and the fight stays linked to exactly the tokens you picked.
  - Settings → Atlas VTT → *Use Atlas's initiative tracker too* (off by default) writes the order, turn and round into Atlas's tracker as before.
- **Mark groups on the Atlas map.** Select tokens on an Atlas map (Shift-click or drag a box), and a small bar appears at the bottom of the map: **Group for initiative**. (Also in the command palette: **Atlas: group the selected tokens**.)
  - The next fight started from Atlas runs each marked group as one row (*Goblin Warrior A*, *Goblin Warrior B*…). The unmarked tokens of that creature stay one by one.
  - The live sync links each group row to exactly its marked tokens, and remembers it.
  - Marked groups carry over to the next fight on that map: they don't have to be marked again.
  - Select one grouped token, and the bar offers **Select group** and **Remove from group**; select a whole group, and it offers **Ungroup**.
  - The bar is Roll for Initiative's own, drawn over the map above Atlas's layers. Atlas itself isn't changed.
- **Whose turn it is, marked on the Atlas map.** A yellow ring sits around the token whose turn it is; on a group's turn, around every standing token of the group, so you can see which tokens to move. The rings stay for the whole turn, and the tokens can still be selected, moved and used one by one. Settings → Atlas VTT → *Mark whose turn it is*.
- **The Atlas map follows the turn.** When the turn moves on, the open map pans to that creature's token, or to the middle of a group's tokens; the zoom stays as it is. Settings → Atlas VTT → *Center the map on whose turn it is*.
- **"Who takes the damage?" for Atlas rolls.** Damage and healing rolled in Atlas itself (from a monster's statblock or a character's card on the map) now open the window too, like Dice Roller rolls. Attack rolls and checks (d20) don't.
- **"Who takes the damage?" on the map.** With an Atlas map open, the window moves to the side and lets clicks through: click a fighter's token to apply the damage or healing. A group's token hits the group's pool; in *Several targets…* mode, clicking tokens ticks them.
- **Physical dice: damage and heal on the map.** During a fight, selecting fighters' tokens adds an amount box with **Damage** and **Heal** to the bar over the map. Type what the table rolled and click (Enter = damage, Shift+Enter = heal). It goes to every selected fighter; a group's tokens hit its pool once.

## 1.8.2
- **Groups on Atlas VTT maps.** A group (army) is now linked to as many tokens of its creature on the open Atlas map as it has members. Before, the live sync left groups out.
  - The tokens get the group's initiative, so they sit and act together in Atlas's tracker. On the group's turn, its first standing token is the current one.
  - The HP pool is spread over the tokens: goblins fall one by one (a token at 0 HP shows as defeated), and healing brings them back.
  - Damage or healing on any of the group's tokens on the map comes off, or goes back into, the pool.
  - The group's conditions go onto every token.
  - With fewer tokens than members, the members off the map fall first.
  - Atlas's own tracker still lists each token on its own row, because Atlas has no groups.

## 1.8.1
- **Characters in the statblock pane.** With Atlas VTT on, clicking a character's name in the tracker (or *Show statblock* in their token menu) opens their Atlas card in the pane under the tracker: the same layout Atlas shows when you Ctrl-hover their token on a map. It's drawn by Atlas itself, from the `(Atlas)` note One DnD Character Sheet keeps for the character.
  - The card's checkboxes (spell slots, uses, death saves, inspiration) can be ticked right there, the same way as on the map. The change goes into the `(Atlas)` note, and the character sheet picks it up from there.
  - Atlas's "Edit statblock" bar is hidden in the pane.
  - **Without Atlas** (or on mobile), the pane shows the character's compact card from **One DnD Character Sheet 1.10.0+** instead: the same look, drawn by the sheet itself, and its checkboxes write straight to the sheet. With an older sheet, the name opens the character sheet as before.
  - Ctrl/Cmd-click still opens the character sheet.
- **Link previews in the statblock pane.** Hovering a link inside a statblock (a condition, a spell…) now shows Obsidian's page preview, like in a note.

## 1.8.0
- **Several initiatives at once.** While an initiative is running, a **Run alongside** button shows next to **Roll initiative**: on encounter cards, and on a fight in its own note before it's rolled (the fight stays in that note). Roll Initiative itself also asks: Run alongside or Overwrite. Each fight gets its own note (`Roll Initiative 2.md`, …).
  - **Switching:** **‹ ›** arrows at the top of the sidebar switch between the initiatives. A dot shows which one has the turn.
  - **One shared turn order:** turns go by initiative across all of them. A player on 20 in one fight is followed by a monster on 19 in the other, and the sidebar follows the turn there by itself. Rounds are shared.
  - **Waiting initiatives** say so, and their marker shows who acts next there.
  - **Ending one** passes the turn on. The last one left becomes a normal fight again.
  - **Player screen** shows the initiative whose turn it is.
  - **Who takes the damage?** offers targets from the roller's own fight.
  - **API:** state gains `waiting` and `initiatives`.
- **Stop and go back to setup** (↺ next to ■, the ⋮ menu, or a command): puts the initiative back to before rolling (no round, turn or initiative values; HP and conditions stay). Roll initiative starts it again. A stopped initiative that ran alongside others passes the turn on and rejoins when rolled.
- **A player can turn against the party.** A character's token menu now has an **Enemy (red)** item to tick or untick.
  - A turned character gets a red rim and an **ENEMY** tag, and stays synced with their sheet.
  - They're counted as an enemy (damage targets, auto-end at 0 HP).
  - Stored as `player enemy` in the block.

## 1.7.5
- **Health bar:** a fourth colour, **orange**, when a creature is **bloodied** (half its max HP or less). The full scale is now: green at full HP, yellow when damaged, orange at half or less, red at a quarter or less (critical). Tracker and player screen.

## 1.7.4
- **Health bar colours:** **green** at full HP, **yellow** as soon as a creature is damaged, **red** at a quarter of max HP or less (critical). This applies in the tracker and on the player screen.

## 1.7.3
- **Fix (Atlas VTT):** One DnD Character Sheet 1.8 links each character's Atlas token to a statblock file it writes for Atlas (`<data folder>/<id>/Atlas.md`). Starting a fight from Atlas turned every character into a creature called "Atlas". Those tokens now become the right player characters again, and the live map sync matches them to their tokens.

## 1.7.2
Checked against One DnD Character Sheet 1.8.0:
- **Fix:** sheet 1.8 spell rows are laid out differently, and "Who takes the damage?" showed the casting time ("1A") instead of the spell's name. It now shows the spell or weapon name again.
- Healing vs damage and the damage type (now written after the dice again, with no separate Type column) are read correctly from the Spells and Actions tabs.

## 1.7.1
Checked against One DnD Character Sheet 1.7.0:
- **Fix:** sheet spell rows now show only the dice ("2d8", not "2d8 Healing"). "Who takes the damage?" now reads the spell note's *Damage / Effect*, so healing spells ask **Who takes the heal?** and damage spells keep their type (Fire, Thunder…).
- The sheet's new **Cast** button puts *Concentrating* on the character, and Roll for Initiative picks it up right away (badge, list, save cards).

## 1.7.0
**Concentration at a glance**
- A purple **Concentrating** badge on everyone concentrating (click it to end concentration), and a strip at the top of the tracker that lists them.
- When someone concentrating loses HP, a card shows the Constitution save DC with a **Roll CON save (+X)** button.
  - The CON bonus comes from the character sheet's saving throws, or the statblock's saves / CON score.
  - The card says whether they keep or lose concentration, and a lost save removes the condition.
  - The roll goes through the dice hook, so it shows in the GM screen's tray.
- Concentration ends by itself at 0 HP.
- The player screen shows players their own characters' badge and strip. Monsters' concentration stays hidden, because concentrating is silent in the fiction. Show it with *Settings → Player screen → Show monsters' concentration on the player screen*.
- The old *Concentration reminder* setting is now *Settings → Combat → Concentration at a glance*.
- API: `getState()` combatants now include `concentrating` and `conSave`.

## 1.6.0
**"Who takes the damage?"**

During a fight, a damage or healing roll asks who takes it. It catches rolls from:
- the Game Master Interactive Screen's dice tray;
- One DnD Character Sheet roll buttons;
- Fantasy Statblocks actions (through Dice Roller).

How it works:
- Click a creature to apply the damage or healing.
- *Several targets…* applies to many at once.
- *½* halves the damage for saves and resistance.
- The likely targets are listed first.
- It works with character sheets, groups and Cyberpunk armour.

Also:
- With the GM screen installed, rolls are taken from its `game-master-screen:rolled` event. Without it, Roll for Initiative reads Dice Roller itself, and you never get the question twice.
- New setting: *Ask who takes rolled damage / healing* (on by default).
- New API call: `applyRoll(roll)`.
- Fix: the New combat window now shows its accent colours.

## 1.5.0
**API for other plugins** (`app.plugins.plugins["roll-initiative"].api`)

New calls:
- `version`
- `getState(sourcePath?, id?)`: full fight state, including `running`, `ended`, `current`, `next`, and per combatant `disp`, `hidden`, `off`, `temp`, `current` and `group`
- `newCombat(options?)`: opens the New combat window and resolves with what was created
- `addCombatant(line, target?)`
- `rollInitiative(target?)`, `endCombat(target?)`, `showOnPlayerScreen()`

**Dice hook** `setRoller({ rollMany })`
- Initiative and rolled HP can be rolled by another plugin (e.g. a GM screen's dice tray).
- Roll-all is sent as one batch, and *Group initiative* is respected.
- Falls back to the built-in dice on errors, bad values or a 15 s timeout.

**Events**
- `roll-initiative:change` now carries the full state and also fires when a fight ends or the active fight switches.
- New `roll-initiative:created` event.

**Other changes**
- With *Ask players for initiative*, players left blank are rolled in the same batch as the monsters.
- New encounter notes get their block id right away.

Nothing changes when no other plugin uses the API.

## 1.4.0
**Player screen**

Show the initiative to your players with *TTRPG Tools – Player Screen*. Use the monitor button in the tracker, ⋮ → *Show on player screen*, or the command *Show initiative on player screen*.

- **Players see:**
  - round, order and current turn;
  - tokens and names;
  - PC / ally / neutral tags;
  - group counts and casualties;
  - health bars, conditions and death saves.
- **Players never see:** HP numbers, AC / SP, buttons, or hidden creatures.
- The view updates live with every change.
- New setting *Health bars on the player screen*: everyone / players only / nobody.

**Fixes**
- A hand-typed group line with a pool (`group 20 hp 155/200`) now reads 200 as the pool, not as HP each.

## 1.3.0
**New combat window (⚔ in the left ribbon)**

Step 1 asks what to prepare:
- **Combat encounter**: a full encounter note in your encounters folder, with the whole initiative order (a `roll-initiative` tracker).
- **Initiative tracker**: a compact prepared encounter with a Roll Initiative button (a `roll-encounter` card), shown as text with **Copy and Close** to paste into any note.

Step 2 sets it up:
- name and players (party, chosen characters or none);
- creatures with suggestions and − / +;
- army grouping (one by one / one group / groups of N);
- Roll for HP and the difficulty word.

New commands: *New combat*, *New encounter note*, *New initiative (text to paste)*. The sidebar still opens with the *Open initiative sidebar* command or from the window.

**Fixes**
- Folder settings written with Windows backslashes (`Dungeons & Dragons\04. Kniha příšer`) now work. Before, monster suggestions came up empty.

## 1.2.0
**Armies**
- Split an army into several groups: on the encounter card, the 👥 button opens a menu with these choices:
  - one by one;
  - one group;
  - groups of 5 / 10 / 20 / 25 / 50;
  - a custom size.

  For example, 50 goblins in groups of 10 = 5 group rows. YAML: `- 50: [[Goblin]], group 10`.
- **Casualties**: a red **−N** floats over a group's HP bar when members go down (green **+N** when healed back up).
- Right-click a group → **Split into smaller groups…**

**Settings**
- New **Armies & minions** section: *Group size*, *Group automatically from*, *Show casualties*.
- New **Encounters folder** setting, plus a **New encounter note** command (also in settings and in the tracker's ⋮ menu) that creates an encounter note there.

**Card**
- Full creature name on hover when the card is too narrow to show it.

## 1.1.0
**Armies and minions: groups**

A group is one row for many identical creatures, with a shared HP pool and a "standing" count (`👥 27/40`).

Ways to create one:
- the 👥 toggle on encounter card rows;
- `40 gob group` in the add box;
- `40x [[Goblin]] group` in the block;
- right-click → *Fight as one group*.

Group damage box:
- **Damage** comes off the pool;
- **Area** hits × targets for the full amount each;
- **−1** drops members;
- **Heal**;
- **Each** sets HP per member.

Also:
- Right-click → *Split into individual creatures* turns a group back into rows.
- Difficulty counts every member; auto-end when the pool is empty.
- Cyberpunk RED groups: hits through SP come off the pool, and Area hits each target.

Block syntax: `group N`, `each N` (also `mob`, `minions`, `horde`). Encounter YAML: `- 40: [[Goblin]], group`.

## 1.0.1
- **CSS lint clean:**
  - removed `subgrid`, `display: contents`, `column-gap` and `!important` from `styles.css`;
  - the encounter card still lines up its HP / AC / CR / class columns: the plugin now measures each column and sets its width through CSS variables;
  - long creature names now fit better on the card.
- **No inline styles:** HP bar widths and the hidden *Roll for HP* option now use CSS variables and classes.

## 1.0.0
First public release.

**Tracker**
- Fight stored as plain text in a `roll-initiative` block (Quick Initiative format), runnable in the note or in the sidebar.
- Monster stats from Fantasy Statblocks `statblock` blocks, then frontmatter, then the bestiary. Statblock numbers always win.
- Tokens with portraits and number badges.
- Sides shown by rim colour (player / enemy / neutral / ally). *Charmed* flips the side.
- Auto-end when every enemy is down.

**Character sheets**
- Live two-way sync with One DnD Character Sheet: HP, temp HP, conditions and death saves.

**Encounters**
- `roll-encounter` cards: two columns, − / + steppers, a difficulty word, Roll for HP.
- One shared *Roll Initiative* note, with an overwrite prompt when a fight is still running.
- Statblock side pane.
- Add box with suggestions (`3 gob` = 3 Goblins).

**Atlas VTT**
- Fights from Atlas encounters.
- Live sync of initiative, HP and conditions with an open map.
- Atlas "Start fight" starts the fight here too.

**Game systems**
- New *Game system* setting: D&D 5e (2024) and Cyberpunk RED.
- Cyberpunk RED rules:
  - 1d10 + REF initiative;
  - SP per location with ablation, head ×2 and Direct hits;
  - wound states set automatically;
  - Death Saves and Critical Injuries.
- Works with the Cyberpunk RED Character Sheet plugin.
