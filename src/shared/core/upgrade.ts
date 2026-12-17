// Прокачка оружия (doc mechanics.md, «Уровень снаряжения»; battle-rework этап 8):
// - 3 уровня; ур. 2 и 3 стоят по одному точильному камню (combat.json → weaponLevels.cost) и дают свойства удара, а не урон;
// - ячейки камней — отдельно: каждая стоит один ювелирный набор (combat.json → gemCells), максимум 1;
// - качается оружие в инвентаре и надетое; боец на арене (идёт серия) не качается — противник уже подобран под его оружие.
// - камни вставляются в свободные ячейки и вынимаются обратно в инвентарь; эффект камня добавляется к удару оружия
//   (itemOf в core/character.ts); два одинаковых камня в одно оружие не ставятся — эффект не складывается.
// Чистые функции над PlayerState.
import { COMBAT, getItem, hasItem, maxStackOf } from '../data/catalog';
import { WHETSTONE_ID, addItem, itemCount, takeItems, type PlayerState } from './state';

/** Где находится предмет для улучшения. */
export type UpgradeTarget = { kind: 'inv'; uid: string } | { kind: 'equip'; charUid: string; slot: number } | { kind: 'bag'; charUid: string; cell: number };

type Entry = { itemId: string; level?: number; cells?: number; gems?: string[] };

/** Изменить запись предмета там, где он лежит. */
function patchEntry(s: PlayerState, t: UpgradeTarget, fn: <T extends Entry>(e: T) => T): PlayerState {
  if (t.kind === 'inv') return { ...s, inventory: s.inventory.map((e) => (e.uid === t.uid ? fn(e) : e)) };
  return {
    ...s,
    characters: s.characters.map((c) => {
      if (c.uid !== t.charUid) return c;
      if (t.kind === 'equip') return { ...c, equipment: c.equipment.map((e, i) => (i === t.slot && e ? fn(e) : e)) };
      return { ...c, bag: c.bag.map((e, i) => (i === t.cell && e ? fn(e) : e)) };
    }),
  };
}

/** Камней, чтобы поднять оружие с уровня level на level + 1. */
export const upgradeCost = (level: number) => COMBAT.weaponLevels.cost[level - 1] ?? Infinity;
export const MAX_WEAPON_LEVEL = COMBAT.weaponLevels.max;
/** Ячеек камней в оружии — не больше. */
export const MAX_GEM_CELLS = COMBAT.gemCells.max;
/** Ювелирный набор: одна ячейка — один набор. */
export const JEWELER_ID = COMBAT.gemCells.itemId;

export interface UpgradeInfo {
  level: number;
  cost: number;
  resourceId: string;
  have: number;
  /** Можно качать прямо сейчас. */
  ok: boolean;
  /** Почему нельзя (для подписи); нет — можно или просто не хватает камней. */
  reason?: 'max' | 'arena' | 'notWeapon';
}

function entryOf(s: PlayerState, t: UpgradeTarget): Entry | null {
  if (t.kind === 'inv') return s.inventory.find((e) => e.uid === t.uid) ?? null;
  if (t.kind !== 'equip' && t.kind !== 'bag') return null;
  const index = t.kind === 'equip' ? t.slot : t.cell;
  if (!Number.isInteger(index) || index < 0) return null;
  const c = s.characters.find((x) => x.uid === t.charUid);
  return (t.kind === 'equip' ? c?.equipment[index] : c?.bag[index]) ?? null;
}

/** Уровень экземпляра: свой (лут, прокачка) или шаблона предмета. */
export function weaponLevelOf(e: { itemId: string; level?: number }): number {
  const it = getItem(e.itemId);
  return e.level ?? ('itemLevel' in it ? it.itemLevel : 1);
}

export function upgradeInfo(s: PlayerState, t: UpgradeTarget, expectedKind?: 'weapon' | 'artifact'): UpgradeInfo | null {
  const e = entryOf(s, t);
  if (!e || !hasItem(e.itemId)) return null;
  const level = weaponLevelOf(e);
  const kind = getItem(e.itemId).kind;
  const max = MAX_WEAPON_LEVEL;
  const cost = upgradeCost(level);
  const resourceId = WHETSTONE_ID;
  const have = itemCount(s, resourceId);
  let reason: UpgradeInfo['reason'];
  if (kind !== 'weapon' || expectedKind === 'artifact') reason = 'notWeapon';
  else if (level >= max) reason = 'max';
  else if (t.kind !== 'inv' && s.arenaRun?.charUid === t.charUid) reason = 'arena';
  return { level, cost, resourceId, have, ok: !reason && have >= cost, reason };
}

function upgradeLevel(s: PlayerState, t: UpgradeTarget, kind: 'weapon' | 'artifact'): PlayerState | null {
  const info = upgradeInfo(s, t, kind);
  if (!info?.ok) return null;
  const paid = takeItems(s, info.resourceId, info.cost);
  if (!paid) return null;
  const level = info.level + 1;
  return patchEntry(paid, t, (e) => ({ ...e, level }));
}

export const upgradeWeapon = (s: PlayerState, t: UpgradeTarget) => upgradeLevel(s, t, 'weapon');
export type KitTarget = { kind: 'inv'; uid: string } | { kind: 'rucksack'; charUid: string } | { kind: 'consumable'; charUid: string; cell: number };
type KitKind = 'potion' | 'bag';
const rucksackTiers = ['pouch', 'rucksack', 'rucksackLarge', 'rucksackHuge'];
const potionTiers = ['Vial', 'Flask', 'Bottle'];

export function kitUpgradeInfo(s: PlayerState, target: KitTarget, kind: KitKind) {
  if (target.kind !== 'inv' && target.kind !== 'rucksack' && target.kind !== 'consumable') return null;
  const resourceId = kind === 'potion' ? 'alchemistKit' : 'leatherworkerKit';
  const character = target.kind !== 'inv' ? s.characters.find((c) => c.uid === target.charUid) : undefined;
  const entry = target.kind === 'inv' ? entryOf(s, target)
    : target.kind === 'rucksack' ? character?.rucksack
    : Number.isInteger(target.cell) && target.cell >= 0 ? character?.consumables[target.cell] : null;
  if (!entry || !hasItem(entry.itemId)) return null;
  const item = getItem(entry.itemId);
  if (item.kind !== kind || (kind === 'bag' && target.kind === 'consumable') || (kind === 'potion' && target.kind === 'rucksack')) return null;
  const tiers = item.kind === 'bag' ? rucksackTiers : potionTiers.map((tier) => `restore${item.restoreStat}${tier}`);
  const index = tiers.indexOf(item.id);
  if (index < 0 || !tiers[index + 1]) return null;
  const itemId = tiers[index + 1];
  const have = itemCount(s, resourceId);
  const locked = !!character && s.arenaRun?.charUid === character.uid;
  return { itemId, resourceId, have, locked, ok: have > 0 && !locked };
}

function upgradeWithKit(s: PlayerState, target: KitTarget, kind: KitKind): PlayerState | null {
  const info = kitUpgradeInfo(s, target, kind);
  if (!info?.ok) return null;
  const paid = takeItems(s, info.resourceId, 1);
  if (!paid) return null;
  if (target.kind === 'inv') return patchEntry(paid, target, (entry) => ({ ...entry, itemId: info.itemId }));
  return {
    ...paid, characters: paid.characters.map((c) => {
      if (c.uid !== target.charUid) return c;
      return target.kind === 'rucksack'
        ? { ...c, rucksack: c.rucksack && { ...c.rucksack, itemId: info.itemId } }
        : { ...c, consumables: c.consumables.map((entry, cell) => entry && cell === target.cell ? { ...entry, itemId: info.itemId } : entry) };
    }),
  };
}

export const upgradePotion = (s: PlayerState, target: KitTarget) => upgradeWithKit(s, target, 'potion');
export const upgradeRucksack = (s: PlayerState, target: KitTarget) => upgradeWithKit(s, target, 'bag');

// ───────────── ячейки камней (ювелирный набор) ─────────────

export interface CellInfo {
  /** Ячеек сейчас. */
  cells: number;
  max: number;
  /** Ювелирных наборов в инвентаре. */
  have: number;
  ok: boolean;
  reason?: 'max' | 'arena' | 'notWeapon';
}

/** Ячеек у экземпляра оружия: свои (ювелирный набор) или шаблона предмета. */
export function cellsOf(e: { itemId: string; cells?: number }): number {
  const it = getItem(e.itemId);
  return e.cells ?? ('gemSlots' in it ? it.gemSlots : 0);
}

export function cellInfo(s: PlayerState, t: UpgradeTarget): CellInfo | null {
  const e = entryOf(s, t);
  if (!e || !hasItem(e.itemId)) return null;
  const cells = cellsOf(e);
  const have = itemCount(s, JEWELER_ID);
  let reason: CellInfo['reason'];
  if (getItem(e.itemId).kind !== 'weapon') reason = 'notWeapon';
  else if (cells >= MAX_GEM_CELLS) reason = 'max';
  else if (t.kind !== 'inv' && s.arenaRun?.charUid === t.charUid) reason = 'arena';
  return { cells, max: MAX_GEM_CELLS, have, ok: !reason && have >= 1, reason };
}

/** Создать ячейку камня в оружии, потратив ювелирный набор. null — нельзя. */
export function addGemCell(s: PlayerState, t: UpgradeTarget): PlayerState | null {
  const info = cellInfo(s, t);
  if (!info?.ok) return null;
  const paid = takeItems(s, JEWELER_ID, 1);
  if (!paid) return null;
  const cells = info.cells + 1;
  return patchEntry(paid, t, (e) => ({ ...e, cells }));
}

// ───────────── камни в ячейках ─────────────

export interface GemInfo {
  /** Ячеек у оружия. */
  cells: number;
  /** Вставленные камни по порядку ячеек (id предметов). */
  gems: string[];
  /** Камни из инвентаря, которые можно вставить сейчас: id предмета и сколько штук. */
  available: Array<{ itemId: string; count: number }>;
  /** Почему нельзя менять камни; нет — можно. */
  reason?: 'arena' | 'notWeapon';
}

/** Запись оружия с новым набором камней. */
function withGems(s: PlayerState, t: UpgradeTarget, gems: string[]): PlayerState {
  return patchEntry(s, t, (e) => {
    const { gems: _old, ...rest } = e;
    return (gems.length ? { ...rest, gems } : rest) as typeof e;
  });
}

export function gemInfo(s: PlayerState, t: UpgradeTarget): GemInfo | null {
  const e = entryOf(s, t);
  if (!e || !hasItem(e.itemId)) return null;
  const gems = (e.gems ?? []).filter((id) => hasItem(id));
  let reason: GemInfo['reason'];
  if (getItem(e.itemId).kind !== 'weapon') reason = 'notWeapon';
  else if (t.kind !== 'inv' && s.arenaRun?.charUid === t.charUid) reason = 'arena';
  const counts = new Map<string, number>();
  for (const x of s.inventory) if (hasItem(x.itemId) && getItem(x.itemId).kind === 'gem' && !gems.includes(x.itemId)) counts.set(x.itemId, (counts.get(x.itemId) ?? 0) + x.count);
  return { cells: cellsOf(e), gems, available: [...counts].map(([itemId, count]) => ({ itemId, count })), reason };
}

/** Вставить камень из инвентаря в свободную ячейку оружия. null — нельзя. */
export function insertGem(s: PlayerState, t: UpgradeTarget, gemId: string): PlayerState | null {
  const info = gemInfo(s, t);
  if (!info || info.reason || info.gems.length >= info.cells) return null;
  if (!info.available.some((g) => g.itemId === gemId)) return null;
  const paid = takeItems(s, gemId, 1);
  return paid ? withGems(paid, t, [...info.gems, gemId]) : null;
}

/** Вынуть камень из ячейки обратно в инвентарь. null — нельзя. */
export function removeGem(s: PlayerState, t: UpgradeTarget, cell: number): PlayerState | null {
  const info = gemInfo(s, t);
  if (!info || info.reason) return null;
  const gemId = info.gems[cell];
  if (!gemId) return null;
  return addItem(withGems(s, t, info.gems.filter((_, i) => i !== cell)), gemId, 1, maxStackOf(gemId));
}

/** Вернуть в инвентарь камни оружия, которое уходит (разборка). */
export function returnGems(s: PlayerState, gems: readonly string[] | undefined): PlayerState {
  let next = s;
  for (const id of gems ?? []) if (hasItem(id)) next = addItem(next, id, 1, maxStackOf(id));
  return next;
}
