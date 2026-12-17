// Крафт и разборка. Чистые функции над PlayerState.
import { blueprintPrerequisite, getBlueprint, getItem, inRotation, itemBlueprint, maxStackOf } from '../data/catalog';
import { CUBES, countCubes, cubeEntries, essenceCube, scaleCubes, type CubeAmounts } from '../data/cubes';
import { STATS, type Blueprint, type Stat } from '../data/types';
import { PARCHMENT_ID, addItem, grantCubes, itemCount, emptyConsumables, removeItem, payCubes, starterRucksack, takeItems, uid, type CharacterState, type InventoryEntry, type PlayerState } from './state';
import { returnGems } from './upgrade';

export const craftCost = (bp: Blueprint) => bp.blocks.length;

export function craftRecipe(bp: Blueprint, variantKey?: string, blockStats?: readonly Stat[]): CubeAmounts | null {
  if (bp.kind === 'character') {
    if (!blockStats || blockStats.length !== bp.blocks.length || Array.from(blockStats).some((stat) => !STATS.includes(stat))) return null;
    return countCubes(blockStats);
  }
  if (bp.kind === 'gem') {
    const essence = essenceCube(variantKey);
    return essence ? { [essence]: bp.blocks.length } : null;
  }
  if (bp.kind === 'potion') {
    const variant = bp.variants.find((v) => v.key === variantKey);
    if (!variant) return null;
    const potion = getItem(variant.itemId);
    if (potion.kind !== 'potion') return null;
    return countCubes(bp.blocks.map((block) => block.tinted ? potion.restoreStat : 'glass'));
  }
  const materials = bp.blocks.map((block) => block.cubeMaterial);
  if (materials.some((material) => !material)) return null;
  return countCubes(materials as NonNullable<(typeof materials)[number]>[]);
}

export function maxCraftCount(s: PlayerState, recipe: CubeAmounts | null): number {
  const entries = recipe ? cubeEntries(recipe) : [];
  return entries.length ? Math.min(...entries.map(([type, count]) => Math.floor(itemCount(s, CUBES[type].id) / count))) : 0;
}

export function craftShortage(s: PlayerState, recipe: CubeAmounts, count = 1): string {
  return cubeEntries(recipe).flatMap(([type, needed]) => {
    const missing = needed * count - itemCount(s, CUBES[type].id);
    return missing > 0 ? [`${CUBES[type].name} ×${missing}`] : [];
  }).join(', ');
}

/** Разборка возвращает половину кубов, с округлением вниз. */
export const disassemblyRefund = (blocks: number) => Math.floor(blocks / 2);

export const craftYield = (bp: Blueprint) => bp.kind === 'potion' ? maxStackOf(bp.variants[0].itemId) : 1;

/** Камни дают фиксированный возврат. У зелий возврат пропорционален остатку стака. */
export function itemRefund(bp: Blueprint, count: number): number {
  if (bp.kind === 'gem') return 4 * count;
  return bp.kind === 'potion' ? disassemblyRefund(craftCost(bp) * count / craftYield(bp)) : disassemblyRefund(craftCost(bp)) * count;
}

export type CraftResult = { kind: 'character'; blueprintId: string; charUid?: string } | { kind: 'item'; itemId: string; level?: number; entryUid?: string };

/** Что получится из чертежа. У зелий и камней нужен выбранный вариант. */
export function craftResult(bp: Blueprint, variantKey?: string): CraftResult | null {
  if (bp.kind === 'character') return { kind: 'character', blueprintId: bp.id };
  if ('variants' in bp) {
    const v = bp.variants.find((x) => x.key === variantKey);
    return v ? { kind: 'item', itemId: v.itemId } : null;
  }
  return { kind: 'item', itemId: bp.itemId, ...(bp.craftLevel ? { level: bp.craftLevel } : {}) };
}

export interface CompleteCraftOpts {
  variantKey?: string;
  /** Старые запросы с manual: false отклоняются. */
  manual: boolean;
  /** Сколько штук кладётся в стопку. */
  maxStack: (itemId: string) => number;
  /** У персонажа: характеристика каждого блока по индексу в чертеже. */
  blockStats?: Stat[];
}

/**
 * Завершить крафт: списать кубы целиком и выдать результат. Пока сборка не закончена,
 * кубы не тратятся — выход из сцены посередине ничего не стоит.
 * null — не хватает кубов, чертёж закрыт или не выбран вариант.
 */
/** Почему completeCraft вернёт null — текст для игрока; null, если собрать можно. */
export function craftFailure(s: PlayerState, bp: Blueprint, opts: CompleteCraftOpts): string | null {
  if (!inRotation(bp)) return 'Этот чертёж недоступен для сборки.';
  if (!s.unlockedBlueprints.includes(bp.id)) return 'Чертёж не открыт.';
  const result = craftResult(bp, opts.variantKey);
  if (!result) return 'Не выбран вариант (характеристика или стихия).';
  if (opts.manual !== true) return 'Собери модель вручную.';
  const recipe = craftRecipe(bp, opts.variantKey, opts.blockStats);
  if (!recipe) return result.kind === 'character' ? 'Не у всех кубов назначена характеристика.' : 'Состав чертежа недоступен.';
  const shortage = craftShortage(s, recipe);
  return shortage ? `Не хватает: ${shortage}` : null;
}

export function completeCraft(s: PlayerState, bp: Blueprint, opts: CompleteCraftOpts): { state: PlayerState; result: CraftResult } | null {
  if (opts.manual !== true || !inRotation(bp) || !s.unlockedBlueprints.includes(bp.id)) return null;
  const result = craftResult(bp, opts.variantKey);
  if (!result) return null;
  const recipe = craftRecipe(bp, opts.variantKey, opts.blockStats);
  if (!recipe) return null;
  let next = payCubes(s, recipe);
  if (!next) return null;
  let out: CraftResult = result;
  if (result.kind === 'character') {
    const stats = opts.blockStats!;
    const uid = `c${next.nextUid}`;
    const character: CharacterState = {
      uid,
      name: defaultCharacterName(next, bp),
      blueprintId: bp.id,
      blockStats: [...stats],
      brokenBlocks: [],
      equipment: bp.kind === 'character' ? bp.slots.map(() => null) : [],
      rucksack: starterRucksack(uid),
      consumables: emptyConsumables(),
      bag: [],
    };
    next = { ...next, characters: [...next.characters, character], nextUid: next.nextUid + 1 };
    out = { ...result, charUid: uid };
  } else if (bp.kind === 'potion' || result.level !== undefined) {
    const [id, allocated] = uid(next, 'i');
    next = { ...allocated, inventory: [...allocated.inventory, { uid: id, itemId: result.itemId, count: craftYield(bp), ...(result.level ? { level: result.level } : {}) }] };
    out = { ...result, entryUid: id };
  } else {
    const id = `i${next.nextUid}`;
    next = addItem(next, result.itemId, 1, opts.maxStack(result.itemId));
    out = { ...result, entryUid: id };
  }
  if (!next.manuallyCrafted.includes(bp.id)) next = { ...next, manuallyCrafted: [...next.manuallyCrafted, bp.id] };
  return { state: next, result: out };
}

export function itemRefundCubes(entry: Pick<InventoryEntry, 'itemId' | 'level' | 'count'>): CubeAmounts {
  const bp = itemBlueprint(entry.itemId, entry.level);
  if (!bp) return {};
  const key = 'variants' in bp ? bp.variants.find((variant) => variant.itemId === entry.itemId)?.key : undefined;
  if (bp.kind === 'gem') {
    const essence = essenceCube(key);
    return essence ? { [essence]: itemRefund(bp, entry.count) } : {};
  }
  const recipe = craftRecipe(bp, key);
  if (!recipe) return {};
  return bp.kind === 'potion' ? scaleCubes(recipe, entry.count / (2 * craftYield(bp)))
    : Object.fromEntries(cubeEntries(scaleCubes(recipe, 0.5)).map(([type, count]) => [type, count * entry.count]));
}

export function disassemblyCubesOf(s: PlayerState, entryUids: Iterable<string>): CubeAmounts {
  const ids = new Set(entryUids);
  const refund: CubeAmounts = {};
  for (const entry of s.inventory) if (ids.has(entry.uid)) {
    for (const [type, count] of cubeEntries(itemRefundCubes(entry))) refund[type] = (refund[type] ?? 0) + count;
  }
  return refund;
}

/** Разобрать одну штуку снаряжения или стопку зелий. */
export function disassembleItem(s: PlayerState, entryUid: string, blueprintOf: (itemId: string) => Blueprint | undefined): PlayerState | null {
  const entry = s.inventory.find((e) => e.uid === entryUid);
  if (!entry) return null;
  const bp = blueprintOf(entry.itemId);
  if (!bp) return null;
  // вставленные камни при разборке возвращаются в инвентарь
  const count = bp.kind === 'potion' ? entry.count : 1;
  const next = returnGems(removeItem(s, entryUid, count), entry.gems);
  return grantCubes(next, itemRefundCubes({ ...entry, count }));
}

/** Сколько кубов вернёт разборка записей целиком (стопки — все штуки); без чертежа — 0. */
export function disassemblyRefundOf(s: PlayerState, entryUids: Iterable<string>, blueprintOf: (itemId: string) => Blueprint | undefined): number {
  const ids = new Set(entryUids);
  return s.inventory.reduce((sum, e) => {
    const bp = ids.has(e.uid) ? blueprintOf(e.itemId) : undefined;
    return bp ? sum + itemRefund(bp, e.count) : sum;
  }, 0);
}

/** Разобрать несколько записей инвентаря целиком (стопки — все штуки). Без чертежа — пропускаются. null — разбирать нечего. */
export function disassembleMany(s: PlayerState, entryUids: Iterable<string>, blueprintOf: (itemId: string) => Blueprint | undefined): PlayerState | null {
  const ids = new Set([...entryUids].filter((uid) => {
    const e = s.inventory.find((x) => x.uid === uid);
    return !!e && !!blueprintOf(e.itemId);
  }));
  if (!ids.size) return null;
  const refund = disassemblyCubesOf(s, ids);
  let next: PlayerState = { ...s, inventory: s.inventory.filter((e) => !ids.has(e.uid)) };
  for (const e of s.inventory) if (ids.has(e.uid)) next = returnGems(next, e.gems);
  return grantCubes(next, refund);
}

/** Чистых пергаментов за открытие одного чертежа. */
export const UNLOCK_COST = 1;

export const isUnlocked = (s: PlayerState, blueprintId: string) => s.unlockedBlueprints.includes(blueprintId);

/** Ещё закрытый предшественник в группе. Уже открытые чертежи доступны и в старых сохранениях. */
export function missingBlueprintPrerequisite(s: PlayerState, bp: Blueprint): Blueprint | undefined {
  const previous = blueprintPrerequisite(bp);
  return previous && !isUnlocked(s, bp.id) && !isUnlocked(s, previous.id) ? previous : undefined;
}

/** Открыть чертёж за чистый пергамент, если открыт его предшественник. */
export function unlockBlueprint(s: PlayerState, blueprintId: string): PlayerState | null {
  const bp = getBlueprint(blueprintId);
  if (!inRotation(bp) || isUnlocked(s, blueprintId) || missingBlueprintPrerequisite(s, bp)) return null;
  const paid = takeItems(s, PARCHMENT_ID, UNLOCK_COST);
  return paid ? { ...paid, unlockedBlueprints: [...paid.unlockedBlueprints, blueprintId] } : null;
}

/** Имя по умолчанию: «Лобстер 1», «Лобстер 2»… — первое свободное. */
export function defaultCharacterName(s: PlayerState, bp: Blueprint): string {
  const taken = new Set(s.characters.map((c) => c.name));
  for (let n = 1; ; n++) if (!taken.has(`${bp.name} ${n}`)) return `${bp.name} ${n}`;
}
