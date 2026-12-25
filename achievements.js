// Achievements: for each game a list, and how to see each one in the PS1's memory.
//
// `when` gets a Memory and answers whether it is so now. An achievement unlocks when
// that changes from no to yes while playing (see progress.js), so a save from before
// does not hand out a row of them. `total` ones only count up, and may be yes at once.
//
// Grandia follows the list of its HD Remaster on Steam, with the names and the share of
// Steam players who have each. The others are made in the same way: the story, the
// party, the bosses, and a few that take long. `hidden` ones spoil something.

const popcount = (byte) => { let n = 0; for (; byte; byte &= byte - 1) n++; return n; };

/** The PS1's RAM. Addresses as in the cheats, so 0x8005FA50 and 0x5FA50 are the same. */
export class Memory {
  constructor(bytes, wins = 0) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    this.wins = wins; // battles won so far, counted by progress.js
  }
  u8(at) { return this.view.getUint8(at & 0x1fffff); }
  u16(at) { return this.view.getUint16(at & 0x1fffff, true); }
  u32(at) { return this.view.getUint32(at & 0x1fffff, true); }
  bits(at, length) { let n = 0; for (let i = 0; i < length; i++) n += popcount(this.u8(at + i)); return n; }
}

// --- Grandia, US (SCUS-94457, SCUS-94465) ----------------------------------

const grandia = (() => {
  // Where each character's level is. The rest is counted from there.
  const JUSTIN = 0x1026f, FEENA = 0x102ef, SUE = 0x1036f, GADWIN = 0x103ef, RAPP = 0x1046f, MILDA = 0x104ef, GUIDO = 0x1056f, LIETE = 0x105ef;
  const ALL = [JUSTIN, FEENA, SUE, GADWIN, RAPP, MILDA, GUIDO, LIETE];
  const exp = (m, who) => m.u32(who + 0x31);
  // The byte that says who is in the party.
  const party = (...values) => (m) => values.includes(m.u8(0x10162));
  // In somebody's bag (12 places), or in the stashing place (one count per item).
  const has = (item) => (m) => m.u8(0x1219f + item) > 0 || ALL.some((who) => {
    for (let i = 0; i < 12; i++) if (m.u16(who + 0x55 + 2 * i) === item) return true;
    return false;
  });
  const magic = (m, who) => [0, 1, 2, 3].map((element) => m.u8(who + 0x29 + element));
  const level = (n) => (m) => m.u8(JUSTIN) >= n;
  return {
    title: /^grandia\b(?! ii| xtreme)/i,
    playing: (m) => m.u16(JUSTIN + 7) > 0, // max HP: the characters are there
    clock: (m) => m.u32(0x3d684),
    exp: (m) => ALL.map((who) => exp(m, who)),
    list: [
      { id: "charge", name: "Charge!", text: "Win your first battle.", icon: "swords", steam: 64.5, total: true, when: (m) => m.wins >= 1 },
      { id: "besties", name: "Besties", text: "Win a battle side by side with Sue.", icon: "users", steam: 86.7, when: (m) => exp(m, SUE) > 0 },
      { id: "growth-spurt", name: "Growth Spurt", text: "Level up for the first time.", icon: "trending-up", steam: 60.1, when: (m) => m.u8(JUSTIN) > 2 || m.u8(SUE) > 1 },
      { id: "icarian-energy-item", name: "Icarian Energy Item", text: "Acquire the Spirit Stone.", icon: "gem", steam: 61.9, when: has(0x0a) },
      { id: "little-green", name: "Little Green", text: "Win 50 battles.", icon: "leaf", steam: 45.7, total: true, when: (m) => m.wins >= 50 },
      { id: "ghost-egg", name: "Ghost Egg", text: "Find the first Mana Egg.", icon: "egg", steam: 43.5, when: has(0x18b) },
      { id: "spellbound", name: "Spellbound", text: "Learn the first magic with Justin.", icon: "wand-sparkles", when: (m) => magic(m, JUSTIN).some((n) => n > 0) },
      { id: "professional-on-board", name: "Professional On Board", text: "Become adventurers with Feena.", icon: "compass", steam: 40.2, when: party(0x02, 0x03, 0x04, 0x05, 0x08, 0x09, 0x0a, 0x0c, 0x0f) },
      { id: "gift-of-the-gods", name: "Gift of the Gods", text: "Find the Sacred Nectar.", icon: "flask-conical", steam: 33.9, when: has(0x1a) },
      { id: "four-elements", name: "Four Elements", text: "Learn fire, water, wind and earth with Justin.", icon: "flame", when: (m) => magic(m, JUSTIN).every((n) => n > 0) },
      { id: "warrior-bud", name: "Warrior Bud", text: "Gadwin has joined the party.", icon: "shield", steam: 29.2, hidden: true, when: party(0x05, 0x08) },
      { id: "brain-power", name: "Brain Power", text: "Acquire the Medal of Wisdom.", icon: "medal", steam: 26.3, hidden: true, when: has(0x0d) },
      { id: "cafu-comrade", name: "Cafu Comrade", text: "Become friends with Rapp.", icon: "handshake", steam: 22.9, hidden: true, when: party(0x09, 0x0a, 0x0c, 0x0e, 0x0f, 0x10) },
      { id: "strong-arm", name: "Strong Arm", text: "Milda has joined the party.", icon: "axe", hidden: true, when: party(0x0a) },
      { id: "small-but-tough", name: "Small but Tough", text: "Guido has joined the party.", icon: "hand-coins", hidden: true, when: party(0x0c, 0x0e) },
      { id: "brilliant", name: "Brilliant!", text: "Acquire the Horn of Knowledge.", icon: "music", steam: 20.5, hidden: true, when: has(0x0c) },
      { id: "spaced-out", name: "Spaced Out", text: "Arrive in Alent, and leave with Liete.", icon: "rocket", steam: 19.3, hidden: true, when: party(0x0f, 0x10) },
      { id: "brawny-blade", name: "Brawny Blade", text: "Acquire the Spirit Sword.", icon: "sword", steam: 16.9, hidden: true, when: (m) => has(0x23)(m) || m.u16(JUSTIN + 0x49) === 0x23 },
      { id: "pocket-money", name: "Pocket Money", text: "Hold 10,000 gold.", icon: "coins", when: (m) => m.u32(0x10164) >= 10_000 },
      { id: "rich-man", name: "Rich Man", text: "Hold 250,000 gold.", icon: "circle-dollar-sign", steam: 21.9, when: (m) => m.u32(0x10164) >= 250_000 },
      { id: "level-10", name: "Adventurer", text: "Reach level 10 with Justin.", icon: "footprints", when: level(10) },
      { id: "level-25", name: "Seasoned Adventurer", text: "Reach level 25 with Justin.", icon: "mountain", when: level(25) },
      { id: "level-40", name: "Legendary Adventurer", text: "Reach level 40 with Justin.", icon: "crown", when: level(40) },
      { id: "battles-250", name: "Battle Hardened", text: "Win 250 battles.", icon: "target", total: true, when: (m) => m.wins >= 250 },
      { id: "battles-500", name: "Nothing Left Standing", text: "Win 500 battles.", icon: "skull", total: true, when: (m) => m.wins >= 500 },
    ],
  };
})();

// --- Thousand Arms, US (SLUS-00845, SLUS-00858) ----------------------------

const thousandArms = (() => {
  // Each character's block, with the EXP they have before they join.
  const MEIS = 0x5f8b0, MUZA = 0x5f8e4, SOUSHI = 0x5f918, SODINA = 0x5f94c, WYNA = 0x5f980, KYLEEN = 0x5f9b4, NELSHA = 0x5f9e8;
  const ALL = [MEIS, MUZA, SOUSHI, SODINA, WYNA, KYLEEN, NELSHA];
  const fought = (who, before) => (m) => m.u32(who) > before;
  const level = (n) => (m) => m.u8(MEIS + 0x10) >= n;
  const weapon = (n) => (m) => m.u8(MEIS + 0x11) >= n;
  const spells = (m) => m.bits(MEIS + 0x28, 8);
  const count = (m, item) => m.u8(0x510b6 + 0x14 * item);
  const kinds = (m) => { let n = 0; for (let i = 0; i < 0xc6; i++) n += count(m, i) > 0; return n; };
  return {
    title: /^thousand arms\b/i,
    playing: (m) => m.u16(MEIS + 4) > 0, // max HP: the characters are there
    clock: (m) => m.u32(0x5fa64),
    exp: (m) => ALL.map((who) => m.u32(who)),
    list: [
      { id: "first-win", name: "Front Line", text: "Win your first battle.", icon: "swords", total: true, when: (m) => m.wins >= 1 },
      { id: "level-up", name: "Triumph by Name", text: "Reach level 2 with Meis.", icon: "trending-up", when: level(2) },
      { id: "sodina", name: "Sister of the Smith", text: "Win a battle with Sodina in the party.", icon: "heart", when: fought(SODINA, 180) },
      { id: "forge", name: "Spirit Blacksmith", text: "Forge Meis's weapon to level 2.", icon: "hammer", when: weapon(2) },
      { id: "first-spell", name: "Spark in the Steel", text: "Forge the first spell into Meis's weapon.", icon: "sparkles", when: (m) => spells(m) >= 1 },
      { id: "muza", name: "Biggest Mouth in the Party", text: "Win a battle with Muza in the party.", icon: "axe", when: fought(MUZA, 1080) },
      { id: "wyna", name: "All Hands on Deck", text: "Win a battle with Wyna in the party.", icon: "ship", when: fought(WYNA, 1287) },
      { id: "soushi", name: "Wandering Blade", text: "Win a battle with Soushi in the party.", icon: "wine", hidden: true, when: fought(SOUSHI, 5750) },
      { id: "kyleen", name: "Partner in Crime", text: "Win a battle with Kyleen in the party.", icon: "gem", hidden: true, when: fought(KYLEEN, 6750) },
      { id: "nelsha", name: "Dressed to Win", text: "Win a battle with Nelsha in the party.", icon: "shirt", hidden: true, when: fought(NELSHA, 11968) },
      { id: "spells-10", name: "Well Tempered", text: "Forge 10 spells into Meis's weapon.", icon: "wand-sparkles", when: (m) => spells(m) >= 10 },
      { id: "spells-28", name: "Magic to the Hilt", text: "Forge 28 spells into Meis's weapon.", icon: "flame", when: (m) => spells(m) >= 28 },
      { id: "spells-56", name: "Thousand Arts", text: "Forge all 56 spells into Meis's weapon.", icon: "zap", when: (m) => spells(m) >= 56 },
      { id: "forge-15", name: "Master Craftsman", text: "Forge Meis's weapon to level 15.", icon: "anvil", when: weapon(15) },
      { id: "forge-30", name: "Sacred Steel", text: "Forge Meis's weapon to level 30.", icon: "sword", when: weapon(30) },
      { id: "level-15", name: "Leaving the Nest", text: "Reach level 15 with Meis.", icon: "footprints", when: level(15) },
      { id: "level-30", name: "Worthy Heir", text: "Reach level 30 with Meis.", icon: "crown", when: level(30) },
      { id: "spirit-1000", name: "Elemental Spirit", text: "Hold 1,000 Spirit.", icon: "sun", when: (m) => m.u16(0x5f8a8) >= 1000 },
      { id: "gg-10000", name: "Allowance", text: "Hold 10,000 GG.", icon: "coins", when: (m) => m.u32(0x5fa50) >= 10_000 },
      { id: "gg-100000", name: "Money Is No Object", text: "Hold 100,000 GG.", icon: "circle-dollar-sign", when: (m) => m.u32(0x5fa50) >= 100_000 },
      { id: "rusty", name: "Beauty Under the Rust", text: "Find a rusty or worn-out weapon.", icon: "key", when: (m) => [0xaf, 0xb0, 0xb1, 0xb2, 0xb3, 0xb4, 0xb5].some((item) => count(m, item) > 0) },
      { id: "items-25", name: "Gifts for Everyone", text: "Carry 25 kinds of items.", icon: "backpack", when: (m) => kinds(m) >= 25 },
      { id: "battles-50", name: "Regular Customer", text: "Win 50 battles.", icon: "shield", total: true, when: (m) => m.wins >= 50 },
      { id: "battles-250", name: "Hard as Nails", text: "Win 250 battles.", icon: "skull", total: true, when: (m) => m.wins >= 250 },
    ],
  };
})();

// --- Castlevania: Symphony of the Night, US (SLUS-00067) -------------------
// The addresses are those of the decompiled game (sotn-decomp).

const symphony = (() => {
  const PROLOGUE = 0x1f;
  const inGame = (m) => m.u32(0x3c734) === 2 && m.u32(0x97914) === 0; // playing, and not a demo
  const alucard = (when) => (m) => inGame(m) && m.u32(0x3c9a0) === 0 && m.u32(0x974a0) !== PROLOGUE && when(m);
  const beaten = (boss) => (m) => m.u32(0x3ca28 + 4 * boss) > 0; // when each was beaten
  const flag = (n) => (m) => m.u8(0x3bdec + n) > 0; // what happened in the castle
  const relic = (n) => (m) => m.u8(0x97964 + n) > 0;
  const every = (...tests) => (m) => tests.every((test) => test(m));
  const some = (...tests) => (m) => tests.some((test) => test(m));
  const item = (at) => (m) => m.u8(at) > 0;
  const rooms = (n) => (m) => m.u32(0x3c760) >= n; // 942 rooms are 100 %
  const level = (n) => (m) => m.u32(0x97be8) >= n;
  const ending = (...variants) => (m) => m.u32(0x3c734) === 9 && variants.includes(m.u32(0x978b4));
  const BAT = 0, WOLF = 4, MIST = 7, BOOTS = 12, CARDS = [18, 19, 20, 21, 22], VLAD = [25, 26, 27, 28, 29];
  const BOSSES = Array.from({ length: 21 }, (_, i) => i + 1).filter((i) => i !== 14); // 14 is saving Richter
  const list = [
    { id: "prologue", name: "What Is a Man?", text: "Defeat Dracula in the prologue.", icon: "wine", prologue: true, when: (m) => inGame(m) && beaten(0)(m) },
    { id: "robbed", name: "Easy Come, Easy Go", text: "Lose everything to Death.", icon: "hand-coins", when: flag(0x35) },
    { id: "slogra-gaibon", name: "Two Against One", text: "Defeat Slogra and Gaibon.", icon: "swords", when: beaten(6) },
    { id: "librarian", name: "Library Card", text: "Meet the Master Librarian.", icon: "book-open", when: flag(0x72) },
    { id: "castle-map", name: "Tourist", text: "Buy the castle map.", icon: "map", when: flag(0x73) },
    { id: "wolf", name: "Off the Leash", text: "Find the Soul of Wolf.", icon: "dog", when: relic(WOLF) },
    { id: "mist", name: "Vanishing Act", text: "Find the Form of Mist.", icon: "cloud-fog", when: relic(MIST) },
    { id: "bat", name: "Night Flight", text: "Find the Soul of Bat.", icon: "bird", when: relic(BAT) },
    { id: "all-forms", name: "Shapeshifter", text: "Have wolf, mist and bat.", icon: "moon", when: every(relic(BAT), relic(WOLF), relic(MIST)) },
    { id: "gravity-boots", name: "What Goes Up", text: "Find the Gravity Boots.", icon: "footprints", when: relic(BOOTS) },
    { id: "familiar", name: "Good Company", text: "Find a familiar card.", icon: "ghost", when: some(...CARDS.map(relic)) },
    { id: "ferryman", name: "Row, Row", text: "Meet the ferryman.", icon: "ship", when: some(flag(0xc8), flag(0xc9)) },
    { id: "armchair", name: "Do Not Disturb", text: "Knock something out of the Librarian's chair.", icon: "armchair", when: flag(0x74) },
    { id: "jewel-room", name: "Every Shape and Size", text: "Open the room of the Jewel Sword.", icon: "gem", when: flag(0x3a) },
    { id: "doppelganger", name: "Mirror Match", text: "Defeat Doppleganger10.", icon: "users", when: beaten(2) },
    { id: "hippogryph", name: "Grounded", text: "Defeat Hippogryph.", icon: "feather", when: beaten(7) },
    { id: "scylla", name: "Bad Plumbing", text: "Defeat Scylla.", icon: "droplet", when: beaten(5) },
    { id: "minotaur-werewolf", name: "Champion of the Colosseum", text: "Defeat Minotaur and Werewolf.", icon: "trophy", when: beaten(4) },
    { id: "olrox", name: "Dinner Is Over", text: "Defeat Olrox.", icon: "crown", when: beaten(1) },
    { id: "granfaloon", name: "Peeling the Onion", text: "Defeat Granfaloon.", icon: "skull", when: beaten(3) },
    { id: "succubus", name: "Wake Up", text: "Defeat Succubus.", icon: "eye-off", when: beaten(9) },
    { id: "holy-glasses", name: "Seeing Clearly", text: "Get the Holy Glasses.", icon: "glasses", hidden: true, when: item(0x97a55) },
    { id: "save-richter", name: "Not Himself", text: "Free Richter.", icon: "handshake", hidden: true, when: beaten(14) },
    { id: "inverted", name: "Upside Down", text: "Open the Inverted Castle.", icon: "rotate-ccw", hidden: true, when: flag(0x96) },
    { id: "trio", name: "Old Heroes", text: "Defeat the false Trevor, Grant and Sypha.", icon: "shield", hidden: true, when: beaten(11) },
    { id: "beelzebub", name: "Lord of the Flies", text: "Defeat Beelzebub.", icon: "bug", hidden: true, when: beaten(8) },
    { id: "death", name: "I'll Take Those Back", text: "Defeat Death.", icon: "badge-check", hidden: true, when: beaten(12) },
    { id: "galamoth", name: "The Bigger They Are", text: "Defeat Galamoth.", icon: "zap", hidden: true, when: beaten(21) },
    { id: "vlad", name: "Family Heirlooms", text: "Collect all five relics of Vlad.", icon: "heart", hidden: true, when: every(...VLAD.map(relic)) },
    { id: "all-bosses", name: "Pest Control", text: "Defeat every boss of both castles.", icon: "target", when: every(...BOSSES.map(beaten)) },
    { id: "crissaegrim", name: "Overkill", text: "Find the Crissaegrim.", icon: "sword", hidden: true, when: item(0x97a2e) },
    { id: "gold", name: "Old Money", text: "Hold 100,000 gold.", icon: "coins", when: (m) => m.u32(0x97bf0) >= 100_000 },
    { id: "kills-1000", name: "Night Shift", text: "Defeat 1,000 enemies.", icon: "flame", when: (m) => m.u32(0x97bf4) >= 1000 },
    { id: "level-25", name: "Coming of Age", text: "Reach level 25.", icon: "trending-up", when: level(25) },
    { id: "level-50", name: "Four Hundred Years Old", text: "Reach level 50.", icon: "star", when: level(50) },
    { id: "map-50", name: "Getting Around", text: "Explore 50 % of the castle.", icon: "compass", when: rooms(471) },
    { id: "map-100", name: "Is That All?", text: "Explore 100 % of the castle.", icon: "map-pinned", when: rooms(942) },
    { id: "map-196", name: "Every Last Corner", text: "Explore 196 % of the castle.", icon: "castle", hidden: true, when: rooms(1847) },
    { id: "ending", name: "A Night to Remember", text: "See an ending.", icon: "flag", prologue: true, when: ending(1, 2, 3, 4, 5) },
    { id: "best-ending", name: "Symphony of the Night", text: "See the best ending.", icon: "music", hidden: true, prologue: true, when: ending(5) },
  ];
  return {
    title: /^castlevania\b.*symphony of the night/i,
    playing: (m) => inGame(m) || m.u32(0x3c734) === 9,
    clock: (m) => ((m.u32(0x97c30) * 60 + m.u32(0x97c34)) * 60 + m.u32(0x97c38)) * 60 + m.u32(0x97c3c),
    list: list.map(({ prologue, ...one }) => prologue ? one : { ...one, when: alucard(one.when) }),
  };
})();

const SETS = [grandia, thousandArms, symphony];
const OTHER_REGION = /\((europe|japan|germany|france|italy|spain|e|j)\b/i; // the addresses are for the US discs

/** The achievements of a game, or null. */
export const achievementsOf = (system, title) =>
  system === "ps1" && !OTHER_REGION.test(title) && SETS.find((set) => set.title.test(title)) || null;

// Lucide icons (ISC), only the ones used here and on the profile page.
const ICONS = {
  "alert": '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  "anvil": '<path d="M7 10H6a4 4 0 0 1-4-4 1 1 0 0 1 1-1h4"/><path d="M7 5a1 1 0 0 1 1-1h13a1 1 0 0 1 1 1 7 7 0 0 1-7 7H8a1 1 0 0 1-1-1z"/><path d="M9 12v5"/><path d="M15 12v5"/><path d="M5 20a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3 1 1 0 0 1-1 1H6a1 1 0 0 1-1-1"/>',
  "armchair": '<path d="M19 9V6a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v3"/><path d="M3 16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5a2 2 0 0 0-4 0v1.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5V11a2 2 0 0 0-4 0z"/><path d="M5 18v2"/><path d="M19 18v2"/>',
  "arrow-left": '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  "axe": '<path d="m14 12-8.5 8.5a2.12 2.12 0 1 1-3-3L11 9"/><path d="M15 13 9 7l4-4 6 6h3a8 8 0 0 1-7 7z"/>',
  "backpack": '<path d="M4 10a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M8 10h8"/><path d="M8 18h8"/><path d="M8 22v-6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v6"/><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/>',
  "badge-check": '<path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"/><path d="m9 12 2 2 4-4"/>',
  "bird": '<path d="M16 7h.01"/><path d="M3.4 18H12a8 8 0 0 0 8-8V7a4 4 0 0 0-7.28-2.3L2 20"/><path d="m20 7 2 .5-2 .5"/><path d="M10 18v3"/><path d="M14 17.75V21"/><path d="M7 18a6 6 0 0 0 3.84-10.61"/>',
  "book-open": '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
  "bug": '<path d="m8 2 1.88 1.88"/><path d="M14.12 3.88 16 2"/><path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6"/><path d="M12 20v-9"/><path d="M6.53 9C4.6 8.8 3 7.1 3 5"/><path d="M6 13H2"/><path d="M3 21c0-2.1 1.7-3.9 3.8-4"/><path d="M20.97 5c0 2.1-1.6 3.8-3.5 4"/><path d="M22 13h-4"/><path d="M17.2 17c2.1.1 3.8 1.9 3.8 4"/>',
  "castle": '<path d="M22 20v-9H2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2Z"/><path d="M18 11V4H6v7"/><path d="M15 22v-4a3 3 0 0 0-3-3a3 3 0 0 0-3 3v4"/><path d="M22 11V9"/><path d="M2 11V9"/><path d="M6 4V2"/><path d="M18 4V2"/><path d="M10 4V2"/><path d="M14 4V2"/>',
  "chevron-down": '<path d="m6 9 6 6 6-6"/>',
  "circle-dollar-sign": '<circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 18V6"/>',
  "cloud-fog": '<path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="M16 17H7"/><path d="M17 21H9"/>',
  "coins": '<circle cx="8" cy="8" r="6"/><path d="M18.09 10.37A6 6 0 1 1 10.34 18"/><path d="M7 6h1v4"/><path d="m16.71 13.88.7.71-2.82 2.82"/>',
  "compass": '<path d="m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z"/><circle cx="12" cy="12" r="10"/>',
  "crown": '<path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z"/><path d="M5 21h14"/>',
  "dog": '<path d="M11.25 16.25h1.5L12 17z"/><path d="M16 14v.5"/><path d="M4.42 11.247A13.152 13.152 0 0 0 4 14.556C4 18.728 7.582 21 12 21s8-2.272 8-6.444a11.702 11.702 0 0 0-.493-3.309"/><path d="M8 14v.5"/><path d="M8.5 8.5c-.384 1.05-1.083 2.028-2.344 2.5-1.931.722-3.576-.297-3.656-1-.113-.994 1.177-6.53 4-7 1.923-.321 3.651.845 3.651 2.235A7.497 7.497 0 0 1 14 5.277c0-1.39 1.844-2.598 3.767-2.277 2.823.47 4.113 6.006 4 7-.08.703-1.725 1.722-3.656 1-1.261-.472-1.855-1.45-2.239-2.5"/>',
  "droplet": '<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>',
  "egg": '<path d="M12 22c6.23-.05 7.87-5.57 7.5-10-.36-4.34-3.95-9.96-7.5-10-3.55.04-7.14 5.66-7.5 10-.37 4.43 1.27 9.95 7.5 10z"/>',
  "eye-off": '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
  "feather": '<path d="M12.67 19a2 2 0 0 0 1.416-.588l6.154-6.172a6 6 0 0 0-8.49-8.49L5.586 9.914A2 2 0 0 0 5 11.328V18a1 1 0 0 0 1 1z"/><path d="M16 8 2 22"/><path d="M17.5 15H9"/>',
  "flag": '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/>',
  "flame": '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  "flask-conical": '<path d="M14 2v6a2 2 0 0 0 .245.96l5.51 10.08A2 2 0 0 1 18 22H6a2 2 0 0 1-1.755-2.96l5.51-10.08A2 2 0 0 0 10 8V2"/><path d="M6.453 15h11.094"/><path d="M8.5 2h7"/>',
  "footprints": '<path d="M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z"/><path d="M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z"/><path d="M16 17h4"/><path d="M4 13h4"/>',
  "gamepad-2": '<line x1="6" x2="10" y1="11" y2="11"/><line x1="8" x2="8" y1="9" y2="13"/><line x1="15" x2="15.01" y1="12" y2="12"/><line x1="18" x2="18.01" y1="10" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z"/>',
  "gem": '<path d="M6 3h12l4 6-10 13L2 9Z"/><path d="M11 3 8 9l4 13 4-13-3-6"/><path d="M2 9h20"/>',
  "ghost": '<path d="M9 10h.01"/><path d="M15 10h.01"/><path d="M12 2a8 8 0 0 0-8 8v12l3-3 2.5 2.5L12 19l2.5 2.5L17 19l3 3V10a8 8 0 0 0-8-8z"/>',
  "glasses": '<circle cx="6" cy="15" r="4"/><circle cx="18" cy="15" r="4"/><path d="M14 15a2 2 0 0 0-2-2 2 2 0 0 0-2 2"/><path d="M2.5 13 5 7c.7-1.3 1.4-2 3-2"/><path d="M21.5 13 19 7c-.7-1.3-1.5-2-3-2"/>',
  "hammer": '<path d="m15 12-8.373 8.373a1 1 0 1 1-3-3L12 9"/><path d="m18 15 4-4"/><path d="m21.5 11.5-1.914-1.914A2 2 0 0 1 19 8.172V7l-2.26-2.26a6 6 0 0 0-4.202-1.756L9 2.96l.92.82A6.18 6.18 0 0 1 12 8.4V10l2 2h1.172a2 2 0 0 1 1.414.586L18.5 14.5"/>',
  "hand-coins": '<path d="M11 15h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 17"/><path d="m7 21 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9"/><path d="m2 16 6 6"/><circle cx="16" cy="9" r="2.9"/><circle cx="6" cy="5" r="3"/>',
  "handshake": '<path d="m11 17 2 2a1 1 0 1 0 3-3"/><path d="m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4"/><path d="m21 3 1 11h-2"/><path d="M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3"/><path d="M3 4h8"/>',
  "heart": '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
  "key": '<path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/><path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/>',
  "leaf": '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>',
  "map": '<path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z"/><path d="M15 5.764v15"/><path d="M9 3.236v15"/>',
  "map-pinned": '<path d="M18 8c0 3.613-3.869 7.429-5.393 8.795a1 1 0 0 1-1.214 0C9.87 15.429 6 11.613 6 8a6 6 0 0 1 12 0"/><circle cx="12" cy="8" r="2"/><path d="M8.714 14h-3.71a1 1 0 0 0-.948.683l-2.004 6A1 1 0 0 0 3 22h18a1 1 0 0 0 .948-1.316l-2-6a1 1 0 0 0-.949-.684h-3.712"/>',
  "medal": '<path d="M7.21 15 2.66 7.14a2 2 0 0 1 .13-2.2L4.4 2.8A2 2 0 0 1 6 2h12a2 2 0 0 1 1.6.8l1.6 2.14a2 2 0 0 1 .14 2.2L16.79 15"/><path d="M11 12 5.12 2.2"/><path d="m13 12 5.88-9.8"/><path d="M8 7h8"/><circle cx="12" cy="17" r="5"/><path d="M12 18v-2h-.5"/>',
  "moon": '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  "mountain": '<path d="m8 3 4 8 5-5 5 15H2L8 3z"/>',
  "music": '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  "play": '<polygon points="6 3 20 12 6 21 6 3"/>',
  "rocket": '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
  "rotate-ccw": '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  "shield": '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  "ship": '<path d="M12 10.189V14"/><path d="M12 2v3"/><path d="M19 13V7a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v6"/><path d="M19.38 20A11.6 11.6 0 0 0 21 14l-8.188-3.639a2 2 0 0 0-1.624 0L3 14a11.6 11.6 0 0 0 2.81 7.76"/><path d="M2 21c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1s1.2 1 2.5 1c2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/>',
  "shirt": '<path d="M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z"/>',
  "skull": '<path d="m12.5 17-.5-1-.5 1h1z"/><path d="M15 22a1 1 0 0 0 1-1v-1a2 2 0 0 0 1.56-3.25 8 8 0 1 0-11.12 0A2 2 0 0 0 8 20v1a1 1 0 0 0 1 1z"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="12" r="1"/>',
  "sparkles": '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/><path d="M4 17v2"/><path d="M5 18H3"/>',
  "star": '<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/>',
  "sun": '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  "sword": '<polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5"/><line x1="13" x2="19" y1="19" y2="13"/><line x1="16" x2="20" y1="16" y2="20"/><line x1="19" x2="21" y1="21" y2="19"/>',
  "swords": '<polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5"/><line x1="13" x2="19" y1="19" y2="13"/><line x1="16" x2="20" y1="16" y2="20"/><line x1="19" x2="21" y1="21" y2="19"/><polyline points="14.5 6.5 18 3 21 3 21 6 17.5 9.5"/><line x1="5" x2="9" y1="14" y2="18"/><line x1="7" x2="4" y1="17" y2="20"/><line x1="3" x2="5" y1="19" y2="21"/>',
  "target": '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  "trending-up": '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
  "trophy": '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
  "users": '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  "wand-sparkles": '<path d="m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72"/><path d="m14 7 3 3"/><path d="M5 6v4"/><path d="M19 14v4"/><path d="M10 2v2"/><path d="M7 8H3"/><path d="M21 16h-4"/><path d="M11 3H9"/>',
  "wine": '<path d="M8 22h8"/><path d="M7 10h10"/><path d="M12 15v7"/><path d="M12 15a5 5 0 0 0 5-5c0-2-.5-4-2-8H9c-1.5 4-2 6-2 8a5 5 0 0 0 5 5Z"/>',
  "x": '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  "zap": '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
};

export function icon(name) {
  const box = document.createElement("template");
  box.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ICONS.trophy}</svg>`;
  return box.content.firstChild;
}
