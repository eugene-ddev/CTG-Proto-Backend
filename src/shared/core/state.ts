// Состояние игрока и операции над ним. Чистые функции без Phaser: на вход
// состояние, на выход новое состояние. Удобно тестировать и потом перенести на сервер.
import { COMBAT, getItem, hasItem } from '../data/catalog';
import { resolveSkin } from '../data/skins';
import { STATS, type ArtifactSettings, type StartConfig, type Stat } from '../data/types';
import type { ArenaRun, LootEntry, PvpPending } from './arena';
import type { EquipmentPreset } from './preset';
import type { Bags } from './bag';

export const STATE_VERSION = 9;

/** Ресурсы — предметы инвентаря (config/resources.json); стопка кубов — 500. */
export const CUBE_ID = 'cube';
export const CUBE_STACK = 500;
export const WHETSTONE_ID = 'whetstone';
export const PARCHMENT_ID = 'parchment';

const LEGACY_SHARD_ID = 'cubeShard';
const LEGACY_SHARDS_PER_CUBE = 6;
export const RETIRED_SHIELD_ID = 'magicShieldArtifact';
const RETIRED_SHIELD_BLUEPRINT = 'bp-magic-shield';

/** Предмет в инвентаре. Ресурсы лежат стопкой (count), снаряжение — по одному. */
export interface InventoryEntry {
  uid: string;
  itemId: string;
  count: number;
  /** Уровень экземпляра снаряжения (лут с бота); нет — уровень шаблона предмета. */
  level?: number;
  /** Ячеек камней в этом экземпляре оружия (ювелирный набор, этап 8); нет — как у шаблона. */
  cells?: number;
  /** Камни, вставленные в ячейки этого оружия (id предметов-камней), по порядку ячеек. */
  gems?: string[];
}

/** Предмет, надетый на персонажа. Из инвентаря он уходит и возвращается при снятии. */
export interface EquippedItem {
  uid: string;
  itemId: string;
  level?: number;
  cells?: number;
  gems?: string[];
}

/**
 * Персонаж. Появляется сразу после крафта по чертежу — с именем по умолчанию и без снаряжения;
 * снаряжение и имя меняются в окне «Персонажи», статы блоков — нет.
 */
export interface CharacterPotion {
  /** 1 — малое зелье, 2 — флакон. */
  level: number;
  charges: number;
}

export interface CharacterState {
  uid: string;
  name: string;
  blueprintId: string;
  /** Стата каждого блока по индексу блока в чертеже — задана при крафте. */
  blockStats: Stat[];
  /** Индексы разбитых блоков: на арене сами не чинятся (только зельем), вне арены — со временем. */
  brokenBlocks: number[];
  /** Снаряжение по слотам чертежа (руки, артефакты), null — пусто. */
  equipment: Array<EquippedItem | null>;
  /** Постоянный рюкзак персонажа: уровень 1–4, вместимость — из characterUpgrades. */
  rucksackLevel: number;
  /** Встроенные зелья по статам; заряды восстанавливаются при возвращении в лобби. */
  potions: Record<Stat, CharacterPotion>;
  /** Выбранный визуальный скин; нет — скин по умолчанию для чертежа. */
  skinId?: string;
  /** Порядок стат, в котором боец бьёт блоки противника (экран «Новый противник»). */
  target?: Stat[];
  /** Настройки артефактов по индексам слотов чертежа. */
  artifactSettings?: Partial<Record<number, ArtifactSettings>>;
  /** Содержимое встроенного рюкзака по ячейкам (ресурсы стопками, снаряжение поштучно). */
  bag: Array<InventoryEntry | null>;
  /** С какого момента идёт восстановление разбитых кубов (мс); undefined — чинить нечего. */
  lobbySince?: number;
  /** Сохранённый пресет снаряжения (что надеть одной кнопкой). */
  preset?: EquipmentPreset;
  /** Ячейки пресетов (PRESET_SLOTS); null — пустая. Старый одиночный `preset` читается как ячейка 1. */
  presets?: Array<EquipmentPreset | null>;
}

export interface PlayerState {
  version: number;
  /** Предметы инвентаря, включая стопки кубов. */
  inventory: InventoryEntry[];
  characters: CharacterState[];
  /** Чертежи, открытые игроку. На старте — все. */
  unlockedBlueprints: string[];
  /** Чертежи, собранные вручную хотя бы раз: у них появляется «Автосборка». */
  manuallyCrafted: string[];
  lastArenaCharacterId: string | null;
  /** Идущая серия боёв арены (null — нет). */
  arenaRun: ArenaRun | null;
  /**
   * Итог последнего боя с игроком: по нему сервер меняет рейтинг обоим и пишет защитнику в журнал.
   * Сами рейтинг, счёт и журнал — не в состоянии, а в отдельной записи игрока (ArenaProfile): их меняют и чужие бои.
   */
  pvpPending?: PvpPending | null;
  /** Лут побеждённого противника, который можно забрать в рюкзак бойца (окно победы); null — нет. */
  loot?: { charUid: string; entries: LootEntry[] } | null;
  /** Архив Щита на время, когда он выведен из игры. */
  retiredMagicShield?: { items: InventoryEntry[]; unlocked: boolean; crafted: boolean };
  /** Счётчик для uid — детерминированно и без коллизий после загрузки. */
  nextUid: number;
  /** Марбл-бэги вне боя (награды, генерация ботов) — живут между боями и сериями (этап 6). */
  bags: Bags;
}

export function newCharacterPotions(): Record<Stat, CharacterPotion> {
  const first = COMBAT.characterUpgrades.potionLevels[0];
  return Object.fromEntries(STATS.map((stat) => [stat, { level: 1, charges: first.charges }])) as Record<Stat, CharacterPotion>;
}

export function refillCharacterPotions(c: CharacterState): CharacterState {
  const levels = COMBAT.characterUpgrades.potionLevels;
  return {
    ...c,
    potions: Object.fromEntries(STATS.map((stat) => {
      const p = c.potions[stat];
      return [stat, { ...p, charges: levels[p.level - 1].charges }];
    })) as Record<Stat, CharacterPotion>,
  };
}

export const potionItemId = (stat: Stat, level: number) => `restore${stat}${COMBAT.characterUpgrades.potionLevels[level - 1].itemSuffix}`;
export const potionItemOf = (c: CharacterState, stat: Stat) => getItem(potionItemId(stat, c.potions[stat].level));

/** Добавить поля встроенных зелий и рюкзака персонажу из старого сейва. */
export function normalizeCharacter(c: CharacterState): CharacterState {
  const legacy = c as CharacterState & { rucksack?: EquippedItem | null };
  const bags = COMBAT.characterUpgrades.rucksackLevels;
  const fromItem = legacy.rucksack ? bags.findIndex((b) => b.itemId === legacy.rucksack!.itemId) + 1 : 0;
  const rucksackLevel = Number.isInteger(c.rucksackLevel) && c.rucksackLevel >= 1 && c.rucksackLevel <= bags.length ? c.rucksackLevel : fromItem || 1;
  const potionLevels = COMBAT.characterUpgrades.potionLevels;
  const potions = Object.fromEntries(STATS.map((stat) => {
    const p = c.potions?.[stat];
    const level = p && Number.isInteger(p.level) && p.level >= 1 && p.level <= potionLevels.length ? p.level : 1;
    const max = potionLevels[level - 1].charges;
    const charges = p && Number.isInteger(p.charges) ? Math.max(0, Math.min(max, p.charges)) : max;
    return [stat, { level, charges }];
  })) as Record<Stat, CharacterPotion>;
  const { rucksack: _old, ...rest } = legacy;
  return {
    ...rest,
    rucksackLevel,
    potions,
    bag: (c.bag ?? []).map((e) => e && hasItem(e.itemId) && getItem(e.itemId).kind !== 'potion' && getItem(e.itemId).kind !== 'bag' ? e : null),
  };
}

/** Заменить старую стопку по курсу обмена, сохранив её место в рюкзаке или луте. */
function migrateShardStack<T extends { itemId: string; count: number }>(entry: T): T | null {
  if (entry.itemId !== LEGACY_SHARD_ID) return entry;
  const count = Math.floor(entry.count / LEGACY_SHARDS_PER_CUBE);
  return count > 0 ? { ...entry, itemId: CUBE_ID, count } : null;
}

function retireMagicShield(s: PlayerState): PlayerState {
  const isShield = (e: { itemId: string } | null) => e?.itemId === RETIRED_SHIELD_ID;
  const archive = s.retiredMagicShield;
  const items = [...(archive?.items ?? []), ...s.inventory.filter(isShield)];
  const unlocked = !!archive?.unlocked || s.unlockedBlueprints.includes(RETIRED_SHIELD_BLUEPRINT);
  const crafted = !!archive?.crafted || s.manuallyCrafted.includes(RETIRED_SHIELD_BLUEPRINT);
  const cleanPreset = (preset: EquipmentPreset): EquipmentPreset => ({
    equipment: preset.equipment.map((id) => id === RETIRED_SHIELD_ID ? null : id),
    bag: preset.bag.map((e) => isShield(e) ? null : e),
  });
  const characters = s.characters.map((c) => ({
    ...c,
    equipment: c.equipment.map((e) => {
      if (!e || !isShield(e)) return e;
      items.push({ ...e, count: 1 });
      return null;
    }),
    bag: (Array.isArray(c.bag) ? c.bag : []).map((e) => {
      if (!e || !isShield(e)) return e;
      items.push(e);
      return null;
    }),
    ...(c.preset ? { preset: cleanPreset(c.preset) } : {}),
    ...(c.presets ? { presets: c.presets.map((p) => p && cleanPreset(p)) } : {}),
  }));
  return {
    ...s,
    characters,
    inventory: s.inventory.filter((e) => !isShield(e)),
    unlockedBlueprints: s.unlockedBlueprints.filter((id) => id !== RETIRED_SHIELD_BLUEPRINT),
    manuallyCrafted: s.manuallyCrafted.filter((id) => id !== RETIRED_SHIELD_BLUEPRINT),
    ...(s.loot ? { loot: { ...s.loot, entries: s.loot.entries.filter((e) => !isShield(e)) } } : {}),
    ...(items.length || unlocked || crafted ? { retiredMagicShield: { items, unlocked, crafted } } : {}),
  };
}

/** Миграция общая для клиента и сервера; актуальное состояние возвращается тем же объектом. */
export function normalizeState(input: PlayerState): PlayerState {
  if (input.version >= STATE_VERSION) return input;
  const { shards = 0, arenaRun, ...s } = retireMagicShield(input) as PlayerState & { shards?: number; arenaRun: (ArenaRun & { shards?: number }) | null };
  const oldRun = arenaRun && (({ shards: _shards, ...run }) => run)(arenaRun);
  const shardCount = shards + (arenaRun?.shards ?? 0) + itemCount(input, LEGACY_SHARD_ID);
  const inventory = s.inventory.filter((e) => e.itemId !== LEGACY_SHARD_ID);
  const needsEquipmentMigration = (s.version ?? 1) < 6;
  const migrated: PlayerState = {
    ...s,
    version: STATE_VERSION,
    arenaRun: oldRun,
    inventory: needsEquipmentMigration ? inventory.filter((e) => hasItem(e.itemId) && getItem(e.itemId).kind !== 'potion' && getItem(e.itemId).kind !== 'bag') : inventory,
    characters: s.characters.map((character) => {
      const bag = Array.isArray(character.bag) ? character.bag.map((e) => e && migrateShardStack(e)) : [];
      const c = needsEquipmentMigration ? normalizeCharacter({ ...character, bag }) : { ...character, bag };
      const { skinId, ...original } = c;
      return skinId && !resolveSkin(c.blueprintId, skinId) ? original : c;
    }),
  };
  if (s.loot) {
    const entries = s.loot.entries.map(migrateShardStack).filter((e) => e !== null);
    migrated.loot = { ...s.loot, entries };
  }
  return addCubes(migrated, Math.floor(shardCount / LEGACY_SHARDS_PER_CUBE));
}

/**
 * Состояние нового игрока. allItemIds — все предметы игры: с `start.allItems` каждый кладётся полной стопкой,
 * кроме перечисленных в `start.allItemsCounts` — их столько, сколько там указано (кубы — отдельно, `start.cubes`).
 */
export function createInitialState(start: StartConfig, allBlueprintIds: string[], maxStack: (itemId: string) => number, allItemIds: string[] = []): PlayerState {
  let s: PlayerState = {
    version: STATE_VERSION,
    inventory: [],
    characters: [],
    unlockedBlueprints: start.unlockAllBlueprints ? [...allBlueprintIds] : (start.blueprints ?? []).filter((id) => allBlueprintIds.includes(id)),
    manuallyCrafted: [],
    lastArenaCharacterId: null,
    arenaRun: null,
    nextUid: 1,
    bags: {},
  };
  s = addCubes(s, start.cubes);
  if (start.allItems && allItemIds.length) {
    // количество из start.allItemsCounts важнее полной стопки (точильные камни, пергамент, ювелирный набор — по 10)
    const counts = start.allItemsCounts ?? {};
    for (const itemId of allItemIds) {
      const kind = hasItem(itemId) ? getItem(itemId).kind : null;
      if (itemId !== CUBE_ID && kind !== 'potion' && kind !== 'bag') s = addItem(s, itemId, counts[itemId] ?? maxStack(itemId), maxStack(itemId));
    }
    return s;
  }
  for (const { itemId, count } of start.inventory) {
    const kind = hasItem(itemId) ? getItem(itemId).kind : null;
    if (kind !== 'potion' && kind !== 'bag') s = addItem(s, itemId, count, maxStack(itemId));
  }
  return s;
}

export function uid(s: PlayerState, prefix: string): [string, PlayerState] {
  return [`${prefix}${s.nextUid}`, { ...s, nextUid: s.nextUid + 1 }];
}

/** Сколько штук предмета лежит в инвентаре (все стопки). */
export const itemCount = (s: PlayerState, itemId: string) => s.inventory.reduce((n, e) => (e.itemId === itemId ? n + e.count : n), 0);

/** Кубы — стопки «Куб» в инвентаре. */
export const cubeCount = (s: PlayerState) => itemCount(s, CUBE_ID);

/** Положить кубы в инвентарь (докладываются в неполные стопки). Отрицательное — списать сколько есть. */
export function addCubes(s: PlayerState, amount: number): PlayerState {
  if (amount < 0) return takeItems(s, CUBE_ID, Math.min(-amount, cubeCount(s))) ?? s;
  return amount > 0 ? addItem(s, CUBE_ID, amount, CUBE_STACK) : s;
}

/** Списать кубы из инвентаря. null — не хватает. */
export function spendCubes(s: PlayerState, amount: number): PlayerState | null {
  return takeItems(s, CUBE_ID, amount);
}

/** Забрать count штук предмета из инвентаря — сначала из неполных стопок. null — не хватает. */
export function takeItems(s: PlayerState, itemId: string, count: number): PlayerState | null {
  if (count <= 0) return s;
  if (itemCount(s, itemId) < count) return null;
  let left = count;
  const order = s.inventory.filter((e) => e.itemId === itemId).sort((a, b) => a.count - b.count).map((e) => e.uid);
  const take = new Map<string, number>();
  for (const u of order) {
    if (left <= 0) break;
    const e = s.inventory.find((x) => x.uid === u)!;
    const n = Math.min(e.count, left);
    take.set(u, n);
    left -= n;
  }
  return { ...s, inventory: s.inventory.map((e) => (take.has(e.uid) ? { ...e, count: e.count - take.get(e.uid)! } : e)).filter((e) => e.count > 0) };
}

/**
 * Положить предмет. Стакающиеся (maxStack > 1) докладываются в неполные стопки,
 * остаток — новыми стопками; нестакающиеся — по одной записи на штуку.
 */
export function addItem(s: PlayerState, itemId: string, count = 1, maxStack = 1): PlayerState {
  let next = { ...s, inventory: s.inventory.map((e) => ({ ...e })) };
  let left = count;
  if (maxStack > 1) {
    for (const e of next.inventory) {
      if (left <= 0) break;
      if (e.itemId !== itemId || e.count >= maxStack) continue;
      const put = Math.min(maxStack - e.count, left);
      e.count += put;
      left -= put;
    }
  }
  while (left > 0) {
    const put = Math.min(maxStack, left);
    let id: string;
    [id, next] = uid(next, 'i');
    next.inventory.push({ uid: id, itemId, count: put });
    left -= put;
  }
  return next;
}

/**
 * Перетащить запись инвентаря на место другой: тот же ресурс — докладывается до максимума стопки
 * (остаток остаётся), другое — меняются местами. toUid = null — в конец списка.
 */
export function moveInventory(s: PlayerState, fromUid: string, toUid: string | null, maxStack: (itemId: string) => number): PlayerState | null {
  const inv = [...s.inventory];
  const i = inv.findIndex((e) => e.uid === fromUid);
  if (i < 0 || fromUid === toUid) return null;
  if (toUid === null) {
    if (i === inv.length - 1) return null;
    const [e] = inv.splice(i, 1);
    return { ...s, inventory: [...inv, e] };
  }
  const j = inv.findIndex((e) => e.uid === toUid);
  if (j < 0) return null;
  const a = inv[i];
  const b = inv[j];
  const put = a.itemId === b.itemId ? Math.min(maxStack(a.itemId) - b.count, a.count) : 0;
  if (put > 0) {
    inv[j] = { ...b, count: b.count + put };
    if (a.count - put > 0) inv[i] = { ...a, count: a.count - put };
    else inv.splice(i, 1);
  } else {
    [inv[i], inv[j]] = [b, a];
  }
  return { ...s, inventory: inv };
}

/** Упорядочить инвентарь (кнопка «Сортировать»). */
export function sortInventory(s: PlayerState, cmp: (a: InventoryEntry, b: InventoryEntry) => number): PlayerState {
  return { ...s, inventory: [...s.inventory].sort(cmp) };
}

/** Убрать count штук из записи инвентаря. */
export function removeItem(s: PlayerState, entryUid: string, count = 1): PlayerState {
  return {
    ...s,
    inventory: s.inventory
      .map((e) => (e.uid === entryUid ? { ...e, count: e.count - count } : e))
      .filter((e) => e.count > 0),
  };
}

export function totalItemCount(s: PlayerState): number {
  return s.inventory.reduce((n, e) => n + e.count, 0);
}
