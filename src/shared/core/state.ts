// Состояние игрока и операции над ним. Чистые функции без Phaser: на вход
// состояние, на выход новое состояние. Удобно тестировать и потом перенести на сервер.
import { COMBAT, getItem, hasItem, maxStackOf } from '../data/catalog';
import { MAX_ARTIFACT_LEVEL } from '../data/artifacts';
import { CUBE_TYPES, cubeItemId, cubeStacks, splitLegacyCubes, type CubeAmounts } from '../data/cubes';
import { resolveSkin } from '../data/skins';
import { STATS, type ArtifactSettings, type StartConfig, type Stat } from '../data/types';
import type { ArenaRun, LootEntry, PvpPending } from './arena';
import type { EquipmentPreset } from './preset';
import type { Bags } from './bag';
import type { OnboardingProfile } from './onboarding';

export const STATE_VERSION = 12;
export const CONSUMABLE_SLOTS = 6;

/** Ресурсы — предметы инвентаря (config/resources.json); стопка кубов — 500. */
export const CUBE_ID = 'cube';
export const CUBE_STACK = 500;
export const WHETSTONE_ID = 'whetstone';
export const PARCHMENT_ID = 'parchment';

const LEGACY_SHARD_ID = 'cubeShard';
const LEGACY_SHARDS_PER_CUBE = 6;
const LEGACY_RUCKSACKS = ['pouch', 'rucksack', 'rucksackLarge', 'rucksackHuge'];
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
 * снаряжение и имя меняются в окне «Персонажи», характеристики блоков — нет.
 */
export interface CharacterState {
  uid: string;
  name: string;
  blueprintId: string;
  /** Характеристика каждого блока по индексу блока в чертеже — задана при крафте. */
  blockStats: Stat[];
  /** Индексы разбитых блоков: на арене сами не чинятся (только зельем), вне арены — со временем. */
  brokenBlocks: number[];
  /** Снаряжение по слотам чертежа (руки, артефакты), null — пусто. */
  equipment: Array<EquippedItem | null>;
  /** Надетый подсумок или рюкзак. */
  rucksack: EquippedItem | null;
  /** Стопки расходуемых предметов по ячейкам. */
  consumables: Array<InventoryEntry | null>;
  /** Выбранный визуальный скин; нет — скин по умолчанию для чертежа. */
  skinId?: string;
  /** Порядок характеристик, в котором боец бьёт блоки противника (экран «Новый противник»). */
  target?: Stat[];
  /** Настройки артефактов по индексам слотов чертежа. */
  artifactSettings?: Partial<Record<number, ArtifactSettings>>;
  /** Содержимое надетого рюкзака по ячейкам (ресурсы стопками, снаряжение поштучно). */
  bag: Array<InventoryEntry | null>;
  /** С какого момента идёт восстановление разбитых кубов (мс); undefined — чинить нечего. */
  lobbySince?: number;
  /** Сохранённый пресет снаряжения (что надеть одной кнопкой). */
  preset?: EquipmentPreset;
  /** Ячейки пресетов (PRESET_SLOTS); null — пустая. Старый одиночный `preset` читается как ячейка 1. */
  presets?: Array<EquipmentPreset | null>;
}

export interface PlayerState {
  /** Прогресс старого сценария до обновления профиля. */
  onboarding?: OnboardingProfile;
  firstEntry?: 'welcome' | 'starter';
  preparationSeen?: boolean;
  botVictories?: number;
  version: number;
  /** Предметы инвентаря, включая стопки кубов. */
  inventory: InventoryEntry[];
  characters: CharacterState[];
  /** Чертежи, открытые игроку. На старте — все. */
  unlockedBlueprints: string[];
  /** Собранные чертежи. История используется обучением. */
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

export const emptyConsumables = (): CharacterState['consumables'] => Array.from({ length: CONSUMABLE_SLOTS }, () => null);
export const consumableAccepts = (itemId: string): boolean => hasItem(itemId) && getItem(itemId).kind === 'potion';
export const starterRucksack = (charUid: string): EquippedItem => ({ uid: `rucksack-${charUid}`, itemId: 'pouch' });

/** Перенести встроенные зелья и уровень рюкзака в ячейки снаряжения. */
export function normalizeCharacter(c: CharacterState): CharacterState {
  const legacy = c as CharacterState & {
    rucksackLevel?: number;
    potions?: Partial<Record<Stat, { level: number; charges: number }>>;
  };
  const { rucksack, rucksackLevel, potions, ...rest } = legacy;
  const legacyBag = LEGACY_RUCKSACKS[(rucksackLevel ?? 1) - 1];
  const equipped = rucksack === undefined
    ? { ...starterRucksack(c.uid), itemId: legacyBag ?? 'pouch' }
    : rucksack && LEGACY_RUCKSACKS.includes(rucksack.itemId) ? rucksack : null;
  const consumables = c.consumables ?? STATS.map((stat, index) => {
    const potion = potions?.[stat];
    if (!potion || !Number.isInteger(potion.charges) || potion.charges <= 0) return null;
    const itemId = `restore${stat}${potion.level === 2 ? 'Flask' : 'Vial'}`;
    return { uid: `legacy-potion-${c.uid}-${index}`, itemId, count: Math.min(maxStackOf(itemId), potion.charges) };
  });
  return {
    ...rest,
    rucksack: equipped,
    consumables,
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
    bag: preset.bag.map((e) => e && isShield(e) ? null : e),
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
function normalizeBeforeV11(input: PlayerState): PlayerState {
  if (input.version >= 11) return input;
  const { shards = 0, arenaRun, ...s } = retireMagicShield(input) as PlayerState & { shards?: number; arenaRun: (ArenaRun & { shards?: number }) | null };
  const oldRun = arenaRun && (({ shards: _shards, ...run }) => run)(arenaRun);
  const shardCount = shards + (arenaRun?.shards ?? 0) + itemCount(input, LEGACY_SHARD_ID);
  const inventory = s.inventory.filter((e) => e.itemId !== LEGACY_SHARD_ID);
  const onboarding = s.onboarding;
  const lesson = onboarding?.session;
  const migrated: PlayerState = {
    ...s,
    version: 11,
    arenaRun: oldRun,
    inventory: (s.version ?? 1) < 6 ? inventory.filter((e) => hasItem(e.itemId)) : inventory,
    ...(onboarding && lesson ? { onboarding: { ...onboarding, session: {
      ...lesson,
      ...(lesson.fighter ? { fighter: normalizeCharacter(lesson.fighter) } : {}),
    } } } : {}),
    characters: s.characters.map((character) => {
      const bag = Array.isArray(character.bag) ? character.bag.map((e) => e && migrateShardStack(e)) : [];
      const c = normalizeCharacter({ ...character, bag });
      const { skinId, ...original } = c;
      return skinId && !resolveSkin(c.blueprintId, skinId) ? original : c;
    }),
  };
  if (s.loot) {
    const entries = s.loot.entries.map(migrateShardStack).filter(e => e !== null);
    migrated.loot = { ...s.loot, entries };
  }
  let next = { ...migrated, inventory: migrated.inventory.map((entry) => {
    if (!consumableAccepts(entry.itemId) || entry.count <= maxStackOf(entry.itemId)) return entry;
    return { ...entry, count: maxStackOf(entry.itemId) };
  }) };
  for (const entry of migrated.inventory) {
    if (consumableAccepts(entry.itemId) && entry.count > maxStackOf(entry.itemId)) {
      next = addItem(next, entry.itemId, entry.count - maxStackOf(entry.itemId), maxStackOf(entry.itemId));
    }
  }
  for (const c of s.characters) {
    for (const entry of Array.isArray(c.bag) ? c.bag : []) {
      if (entry && consumableAccepts(entry.itemId)) next = addItem(next, entry.itemId, entry.count, maxStackOf(entry.itemId));
    }
  }
  return addItem(next, CUBE_ID, Math.floor(shardCount / LEGACY_SHARDS_PER_CUBE), CUBE_STACK);
}

type StoredGear = Pick<EquippedItem, 'itemId' | 'level' | 'cells' | 'gems'>;

export function limitGear<T extends StoredGear>(entry: T): T {
  if (!hasItem(entry.itemId)) return entry;
  const item = getItem(entry.itemId);
  if (item.kind === 'artifact' && (entry.level ?? 1) > MAX_ARTIFACT_LEVEL) return { ...entry, level: MAX_ARTIFACT_LEVEL };
  if (item.kind !== 'weapon') return entry;
  const max = COMBAT.gemCells.max;
  const gems = entry.gems?.slice(0, max);
  const oldCells = entry.cells ?? item.gemSlots;
  const cells = Math.min(max, Math.max(oldCells, gems?.length ?? 0));
  return cells !== oldCells || entry.gems?.length !== gems?.length ? { ...entry, cells, ...(gems ? { gems } : {}) } : entry;
}

export function expandLegacyLoot(entries: LootEntry[]): LootEntry[] {
  return entries.flatMap((entry) => entry.itemId === CUBE_ID
    ? cubeStacks(splitLegacyCubes(entry.count))
    : [limitGear(entry), ...(entry.gems ?? []).slice(COMBAT.gemCells.max).map((itemId) => ({ itemId, count: 1 }))]);
}

export function normalizeState(input: PlayerState): PlayerState {
  if (input.version >= STATE_VERSION) return input;
  const old = normalizeBeforeV11(input);
  let next: PlayerState = {
    ...old, version: STATE_VERSION,
    inventory: old.inventory.filter((e) => e.itemId !== CUBE_ID).map(limitGear),
  };
  next = addCubes(next, itemCount(old, CUBE_ID));
  const owned = <T extends StoredGear>(entry: T): T => {
    const limited = limitGear(entry);
    for (const id of (entry.gems ?? []).slice(limited.gems?.length ?? 0)) {
      if (hasItem(id)) next = addItem(next, id, 1, maxStackOf(id));
    }
    return limited;
  };
  for (const entry of old.inventory) owned(entry);
  const migrateCharacter = (c: CharacterState, onArena: boolean): CharacterState => {
    const bag = c.bag.map((e) => e?.itemId === CUBE_ID ? null : e && owned(e));
    const rucksack = c.rucksack && hasItem(c.rucksack.itemId) ? getItem(c.rucksack.itemId) : null;
    const capacity = rucksack?.kind === 'bag' ? rucksack.capacity : 0;
    for (const e of c.bag) if (e?.itemId === CUBE_ID) {
      for (const stack of cubeStacks(splitLegacyCubes(e.count))) {
        let count = stack.count;
        for (let i = 0; i < capacity && count > 0; i++) {
          const cell = bag[i];
          if (cell && cell.itemId !== stack.itemId) continue;
          const moved = Math.min(count, CUBE_STACK - (cell?.count ?? 0));
          if (moved <= 0) continue;
          if (cell) bag[i] = { ...cell, count: cell.count + moved };
          else {
            const [id, allocated] = uid(next, 'i');
            next = allocated;
            bag[i] = { itemId: stack.itemId, count: moved, uid: id };
          }
          count -= moved;
        }
        next = addItem(next, stack.itemId, count, CUBE_STACK);
      }
    }
    const cleanPreset = (preset: EquipmentPreset): EquipmentPreset => ({
      ...preset, bag: preset.bag.map((e) => e?.itemId === CUBE_ID ? null : e),
    });
    const { lobbySince: _legacy, ...rest } = c;
    return {
      ...rest, bag, brokenBlocks: onArena ? c.brokenBlocks : [],
      equipment: c.equipment.map((e) => e && owned(e)),
      ...(c.preset ? { preset: cleanPreset(c.preset) } : {}),
      ...(c.presets ? { presets: c.presets.map((preset) => preset && cleanPreset(preset)) } : {}),
    };
  };
  const characters = old.characters.map((c) => migrateCharacter(c, old.arenaRun?.charUid === c.uid));
  const session = old.onboarding?.session;
  const fighter = session?.fighter && migrateCharacter(session.fighter, !!session.run);
  return {
    ...next, characters,
    ...(old.arenaRun?.opp && !old.arenaRun.opp.player && !old.arenaRun.opp.scriptedBot
      ? { arenaRun: { ...old.arenaRun, opp: { ...old.arenaRun.opp, legacyGemDraws: true } } } : {}),
    ...(old.loot ? { loot: { ...old.loot, entries: expandLegacyLoot(old.loot.entries) } } : {}),
    ...(old.onboarding && session ? { onboarding: { ...old.onboarding, session: {
      ...session, ...(fighter ? { fighter } : {}),
      ...(session.loot ? { loot: { ...session.loot, entries: expandLegacyLoot(session.loot.entries) } } : {}),
      ...(session.result ? { result: { ...session.result, loot: expandLegacyLoot(session.result.loot) } } : {}),
    } } } : {}),
  };
}

/**
 * Состояние нового игрока. allItemIds — все предметы игры: с `start.allItems` каждый кладётся полной стопкой,
 * кроме перечисленных в `start.allItemsCounts` — их столько, сколько там указано (кубы — отдельно, `start.cubes`).
 */
export function createInitialState(start: StartConfig, allBlueprintIds: string[], maxStack: (itemId: string) => number, allItemIds: string[] = []): PlayerState {
  let s: PlayerState = {
    version: STATE_VERSION,
    inventory: [],
    onboarding: {
      scenarioVersion: 1,
      modules: { battle: 'pending', inventory: 'pending', blueprints: 'pending', craft: 'pending', assembly: 'pending' },
      hintsEnabled: true,
      seenPanels: [],
    },
    characters: [],
    unlockedBlueprints: start.unlockAllBlueprints ? [...allBlueprintIds] : (start.blueprints ?? []).filter((id) => allBlueprintIds.includes(id)),
    manuallyCrafted: [],
    lastArenaCharacterId: null,
    arenaRun: null,
    nextUid: 1,
    bags: {},
  };
  if (start.allItems && allItemIds.length) {
    // количество из start.allItemsCounts важнее полной стопки (точильные камни, пергамент, ювелирный набор — по 10)
    const counts = start.allItemsCounts ?? {};
    for (const itemId of allItemIds) {
      if (itemId !== CUBE_ID) s = addItem(s, itemId, counts[itemId] ?? maxStack(itemId), maxStack(itemId));
    }
    return s;
  }
  s = addCubes(s, start.cubes);
  for (const { itemId, count } of start.inventory) s = addItem(s, itemId, count, maxStack(itemId));
  return s;
}

export function uid(s: PlayerState, prefix: string): [string, PlayerState] {
  return [`${prefix}${s.nextUid}`, { ...s, nextUid: s.nextUid + 1 }];
}

/** Сколько штук предмета лежит в инвентаре (все стопки). */
export const itemCount = (s: Pick<PlayerState, 'inventory'>, itemId: string) => s.inventory.reduce((n, e) => (e.itemId === itemId ? n + e.count : n), 0);

/** Общее количество цветных кубов в инвентаре. */
export const cubeCount = (s: PlayerState) => CUBE_TYPES.reduce((sum, type) => sum + itemCount(s, cubeItemId(type)), 0);

export function grantCubes(s: PlayerState, amounts: CubeAmounts): PlayerState {
  return cubeStacks(amounts).reduce((state, { itemId, count }) => addItem(state, itemId, count, CUBE_STACK), s);
}

export function payCubes(s: PlayerState, amounts: CubeAmounts): PlayerState | null {
  let next = s;
  for (const { itemId, count } of cubeStacks(amounts)) {
    const paid = takeItems(next, itemId, count);
    if (!paid) return null;
    next = paid;
  }
  return next;
}

/** Начислить кубы по пропорциям стартового набора. */
export function addCubes(s: PlayerState, amount: number): PlayerState {
  return amount > 0 ? grantCubes(s, splitLegacyCubes(amount)) : s;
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
