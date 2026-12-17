// Действия игрока — единственный способ изменить состояние. Клиент исполняет действие сразу (store.act) и
// отправляет его на сервер; сервер исполняет то же действие над состоянием из базы (RPC player/act) и сверяет итог.
// Аргументы — только данные (JSON). Время и случайность — из ctx, чтобы обе стороны получили одно и то же.
// Новое изменение состояния = новая строка здесь; сцены состояние напрямую не меняют.
import { getBlueprint, getItem, hasBlueprint, hasItem, maxStackOf } from '../data/catalog';
import type { ArtifactSettings, ItemKind, Stat } from '../data/types';
import {
  drinkPotion, drinkPotionAt, endRun, equipFromBag, lootClose, lootDrop, lootTake, startFight, startRun, stowToBag,
  stowToBagCell, surrenderRun,
} from './arena';
import {
  discardFromBag, disassembleCharacter, equip, moveConsumable, moveEquipped, moveInBag, putConsumable, putInBag, renameCharacter, setArtifactSettings, setCharacterSkin, setCharacterTarget, takeAllFromBag, takeConsumable, takeFromBag, unequip,
  type SlotRef,
} from './character';
import { withClock } from './clock';
import { completeCraft, disassembleItem, disassembleMany, unlockBlueprint } from './craft';
import { applyTarget, type CraftTarget } from './craftTarget';
import { applyCharacterEdit } from './edit';
import { resolveFight, type FightInputs } from './fight';
import { acknowledgeWelcome, chooseStarter } from './firstEntry';
import { isOnboardingBattleActive, onboardingActions } from './onboarding';
import { initializePractice, noteManualCraft, notePracticeFight, noteTrophyTransfer, practiceActions } from './onboardingPractice';
import { applyPreset, clearPreset, savePreset } from './preset';
import { CUBE_ID, addCubes, addItem, moveInventory, sortInventory, type InventoryEntry, type PlayerState } from './state';
import { addGemCell, insertGem, removeGem, upgradePotion, upgradeRucksack, upgradeWeapon, type KitTarget, type UpgradeTarget } from './upgrade';

export interface ActionCtx {
  /** Время действия, мс (часы сервера; клиент присылает свою оценку). */
  now: number;
  /** Случайное зерно действия (uint32). */
  seed: number;
}

const blueprintOf = (itemId: string) => {
  const bpId = getItem(itemId).blueprintId;
  return bpId ? getBlueprint(bpId) : undefined;
};

const KIND_ORDER: ItemKind[] = ['resource', 'weapon', 'artifact', 'gem', 'potion', 'bag'];
/** Порядок «Сортировать»: по типу, затем по имени, полные стопки раньше. Сравнение имён — по кодам символов: одинаково в браузере и на сервере. */
function byKindAndName(a: InventoryEntry, b: InventoryEntry): number {
  const ia = getItem(a.itemId), ib = getItem(b.itemId);
  return KIND_ORDER.indexOf(ia.kind) - KIND_ORDER.indexOf(ib.kind) || (ia.name < ib.name ? -1 : ia.name > ib.name ? 1 : 0) || b.count - a.count;
}

export interface CraftArgs {
  blueprintId: string;
  /** Подтверждение ручной сборки. */
  manual: boolean;
  variantKey?: string;
  /** У персонажа: характеристика каждого блока. */
  blockStats?: Stat[];
}

type S = PlayerState;
type R = PlayerState | null;

export const ACTIONS = {
  ...onboardingActions,
  ...practiceActions,
  acknowledgeWelcome: (s: S): R => acknowledgeWelcome(s),
  chooseStarter: (s: S, _c: ActionCtx, take: boolean): R => chooseStarter(s, take),
  seePreparation: (s: S): R => s.arenaRun?.opp && !s.preparationSeen ? { ...s, preparationSeen: true } : s,
  // ── сборка и чертежи ──
  craft: (s: S, _c: ActionCtx, a: CraftArgs): R => {
    if (!hasBlueprint(a.blueprintId)) return null;
    const r = completeCraft(s, getBlueprint(a.blueprintId), { ...a, maxStack: maxStackOf });
    return r ? noteManualCraft(r.state, a.blueprintId) : null;
  },
  craftToTarget: (s: S, _c: ActionCtx, target: CraftTarget, itemId: string, entryUid?: string | null): R => applyTarget(s, target, itemId, entryUid),
  unlockBlueprint: (s: S, _c: ActionCtx, blueprintId: string): R => hasBlueprint(blueprintId) ? unlockBlueprint(s, blueprintId) : null,
  disassembleItem: (s: S, _c: ActionCtx, entryUid: string): R => disassembleItem(s, entryUid, blueprintOf),
  disassembleMany: (s: S, _c: ActionCtx, entryUids: string[]): R => disassembleMany(s, entryUids, blueprintOf),

  // ── инвентарь ──
  moveInventory: (s: S, _c: ActionCtx, fromUid: string, toUid: string | null): R =>
    noteTrophyTransfer(s, moveInventory(s, fromUid, toUid, maxStackOf)),
  sortInventory: (s: S): R => sortInventory(s, byKindAndName),

  // ── персонаж ──
  setActiveCharacter: (s: S, _c: ActionCtx, charUid: string): R =>
    s.arenaRun || !s.characters.some((c) => c.uid === charUid) ? null : { ...s, lastArenaCharacterId: charUid },
  renameCharacter: (s: S, _c: ActionCtx, charUid: string, name: string): R => renameCharacter(s, charUid, name),
  setSkin: (s: S, _c: ActionCtx, charUid: string, skinId: string): R => setCharacterSkin(s, charUid, skinId),
  editCharacter: (s: S, _c: ActionCtx, charUid: string, cells: Array<Stat | null>): R => applyCharacterEdit(s, charUid, cells),
  disassembleCharacter: (s: S, _c: ActionCtx, charUid: string): R => disassembleCharacter(s, charUid),
  setTarget: (s: S, _c: ActionCtx, charUid: string, order: Stat[]): R => setCharacterTarget(s, charUid, order),
  setArtifactSettings: (s: S, _c: ActionCtx, charUid: string, slot: number, settings: ArtifactSettings): R => setArtifactSettings(s, charUid, slot, settings),
  drinkPotion: (s: S, _c: ActionCtx, charUid: string, stat: Stat, prefer?: number | null): R => drinkPotion(s, charUid, stat, prefer ?? undefined),
  drinkPotionAt: (s: S, _c: ActionCtx, charUid: string, cell: number): R => drinkPotionAt(s, charUid, cell),
  putConsumable: (s: S, _c: ActionCtx, charUid: string, cell: number, invUid: string): R => putConsumable(s, charUid, cell, invUid),
  takeConsumable: (s: S, _c: ActionCtx, charUid: string, cell: number): R => takeConsumable(s, charUid, cell),
  moveConsumable: (s: S, _c: ActionCtx, charUid: string, from: number, to: number): R => moveConsumable(s, charUid, from, to),

  // ── снаряжение и рюкзак ──
  equip: (s: S, _c: ActionCtx, charUid: string, slot: SlotRef, invUid: string): R => equip(s, charUid, slot, invUid),
  unequip: (s: S, _c: ActionCtx, charUid: string, slot: SlotRef): R => unequip(s, charUid, slot),
  moveEquipped: (s: S, _c: ActionCtx, charUid: string, from: number, to: number): R => moveEquipped(s, charUid, from, to),
  putInBag: (s: S, _c: ActionCtx, charUid: string, cell: number, invUid: string): R => noteTrophyTransfer(s, putInBag(s, charUid, cell, invUid)),
  takeFromBag: (s: S, _c: ActionCtx, charUid: string, cell: number): R => noteTrophyTransfer(s, takeFromBag(s, charUid, cell)),
  takeAllFromBag: (s: S, _c: ActionCtx, charUid: string): R => noteTrophyTransfer(s, takeAllFromBag(s, charUid)),
  moveInBag: (s: S, _c: ActionCtx, charUid: string, from: number, to: number): R => noteTrophyTransfer(s, moveInBag(s, charUid, from, to)),
  discardFromBag: (s: S, _c: ActionCtx, charUid: string, cell: number): R => discardFromBag(s, charUid, cell)?.state ?? null,
  equipFromBag: (s: S, _c: ActionCtx, charUid: string, cell: number, slot: number): R => equipFromBag(s, charUid, cell, slot),
  stowToBag: (s: S, _c: ActionCtx, charUid: string, slot: number): R => stowToBag(s, charUid, slot),
  stowToBagCell: (s: S, _c: ActionCtx, charUid: string, slot: number, cell: number): R => stowToBagCell(s, charUid, slot, cell),
  savePreset: (s: S, _c: ActionCtx, charUid: string, slot: number): R => savePreset(s, charUid, slot),
  clearPreset: (s: S, _c: ActionCtx, charUid: string, slot: number): R => clearPreset(s, charUid, slot),
  applyPreset: (s: S, _c: ActionCtx, charUid: string, slot: number): R => applyPreset(s, charUid, slot)?.state ?? null,

  // ── оружие ──
  upgradeWeapon: (s: S, _c: ActionCtx, target: UpgradeTarget): R => upgradeWeapon(s, target),
  upgradePotion: (s: S, _c: ActionCtx, target: KitTarget): R => upgradePotion(s, target),
  upgradeRucksack: (s: S, _c: ActionCtx, target: KitTarget): R => upgradeRucksack(s, target),
  addGemCell: (s: S, _c: ActionCtx, target: UpgradeTarget): R => addGemCell(s, target),
  /** Камень в ячейку: gemId null — вынуть; replace — в ячейке уже есть камень (он возвращается в инвентарь). */
  setGem: (s: S, _c: ActionCtx, target: UpgradeTarget, cell: number, gemId: string | null, replace: boolean): R => {
    const cleared = replace ? removeGem(s, target, cell) : s;
    return cleared && gemId ? insertGem(cleared, target, gemId) : cleared;
  },

  // ── серия арены ──
  // Противника (startRun) и зерно боя (startFight) выбирает сервер — см. SERVER_SEEDED. Итог боя не присылается:
  // finishFight получает только ввод игрока и пересчитывает бой (core/fight.ts).
  startRun: (s: S, ctx: ActionCtx, charUid: string, length?: number | null): R => startRun(s, charUid, ctx.seed, length),
  startFight: (s: S, ctx: ActionCtx): R => notePracticeFight(startFight(s, ctx.seed)),
  finishFight: (s: S, _c: ActionCtx, inputs: FightInputs): R => resolveFight(s, inputs ?? {})?.state ?? null,
  // из начатого боя серию не закрыть — только итогом боя (finishFight), иначе от поражения можно было бы уйти
  surrenderRun: (s: S): R => (s.arenaRun?.inBattle ? null : surrenderRun(s)?.state ?? null),
  endRun: (s: S): R => (s.arenaRun?.inBattle ? null : endRun(s)),
  lootTake: (s: S, _c: ActionCtx, index: number, cell?: number | null): R => lootTake(s, index, cell ?? undefined)?.state ?? null,
  lootDrop: (s: S, _c: ActionCtx, cell: number): R => lootDrop(s, cell),
  lootClose: (s: S): R => lootClose(s),

  // ── отладка (сервер исполняет только в режиме отладки) ──
  debugAddCubes: (s: S, _c: ActionCtx, amount: number): R => addCubes(s, Math.max(0, Math.min(10000, Math.floor(amount)))),
  debugAddResource: (s: S, _c: ActionCtx, itemId: string): R => {
    if (itemId === CUBE_ID || !hasItem(itemId)) return null;
    const item = getItem(itemId);
    return item.kind === 'resource' ? addItem(s, itemId, 1, item.maxStack) : null;
  },
} satisfies Record<string, (s: PlayerState, ctx: ActionCtx, ...args: never[]) => PlayerState | null>;

/**
 * Типы аргументов действий — сервер получает их от клиента как есть и обязан проверить до исполнения:
 * индекс «null» или «1.5» иначе записался бы в массив как свойство, мимо ячеек.
 * s — строка, i — целое ≥ 0, b — логическое, o — объект, a — массив, r — слот (целое ≥ 0 или 'rucksack');
 * «?» после типа — аргумент можно не передавать (undefined или null).
 */
export const ACTION_ARGS: Record<keyof typeof ACTIONS, string> = {
  onboardingBegin: '',
  onboardingStartFight: '',
  onboardingFinishFight: '',
  onboardingContinue: '',
  onboardingLootTake: 'i i?',
  onboardingLootClose: '',
  onboardingDrinkPotion: 's',
  onboardingSetFocus: 'a',
  onboardingEquip: 'i i',
  onboardingSetTrigger: 'i o',
  onboardingSkip: '',
  onboardingHints: 'b',
  onboardingSeenPanel: 's',
  onboardingInspectItem: 's',
  onboardingChooseBlueprint: 's',
  onboardingPrepareAssembly: 's',
  acknowledgeWelcome: '',
  chooseStarter: 'b',
  seePreparation: '',
  craft: 'o',
  craftToTarget: 'o s s?',
  unlockBlueprint: 's',
  disassembleItem: 's',
  disassembleMany: 'a',
  moveInventory: 's s?',
  sortInventory: '',
  setActiveCharacter: 's',
  renameCharacter: 's s',
  setSkin: 's s',
  editCharacter: 's a',
  disassembleCharacter: 's',
  setTarget: 's a',
  setArtifactSettings: 's i o',
  drinkPotion: 's s i?',
  drinkPotionAt: 's i',
  putConsumable: 's i s',
  takeConsumable: 's i',
  moveConsumable: 's i i',
  equip: 's r s',
  unequip: 's r',
  moveEquipped: 's i i',
  putInBag: 's i s',
  takeFromBag: 's i',
  takeAllFromBag: 's',
  moveInBag: 's i i',
  discardFromBag: 's i',
  equipFromBag: 's i i',
  stowToBag: 's i',
  stowToBagCell: 's i i',
  savePreset: 's i',
  clearPreset: 's i',
  applyPreset: 's i',
  upgradeWeapon: 'o',
  upgradePotion: 'o',
  upgradeRucksack: 'o',
  addGemCell: 'o',
  setGem: 'o i s? b',
  startRun: 's i?',
  startFight: '',
  finishFight: 'o',
  surrenderRun: '',
  endRun: '',
  lootTake: 'i i?',
  lootDrop: 'i',
  lootClose: '',
  debugAddCubes: 'i',
  debugAddResource: 's',
};

const isIndex = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0;

function argOk(type: string, v: unknown): boolean {
  if (type.charAt(type.length - 1) === '?') return v === undefined || v === null || argOk(type.slice(0, -1), v);
  switch (type) {
    case 's': return typeof v === 'string' && v.length <= 200;
    case 'i': return isIndex(v);
    case 'b': return typeof v === 'boolean';
    case 'o': return typeof v === 'object' && v !== null && !Array.isArray(v);
    case 'a': return Array.isArray(v) && v.length <= 1000;
    case 'r': return isIndex(v) || v === 'rucksack';
    default: return false;
  }
}

/** Подходят ли аргументы действию по типам; лишние аргументы — ошибка. */
export function argsValid(name: keyof typeof ACTIONS, args: readonly unknown[]): boolean {
  const types = ACTION_ARGS[name] ? ACTION_ARGS[name].split(' ') : [];
  if (args.length > types.length) return false;
  return types.every((type, i) => argOk(type, args[i]));
}

export type ActionName = keyof typeof ACTIONS;
export type ActionArgs<K extends ActionName> = (typeof ACTIONS)[K] extends (s: PlayerState, ctx: ActionCtx, ...args: infer A) => unknown ? A : never;

export const isAction = (name: string): name is ActionName => Object.prototype.hasOwnProperty.call(ACTIONS, name);
export const isDebugAction = (name: string) => name.indexOf('debug') === 0;
/**
 * Действия, зерно которых выбирает сервер (противник, бой): клиент их не предсказывает — ждёт ответ и берёт
 * состояние сервера (store.request). Иначе зерно можно было бы перебирать.
 */
export const isServerSeeded = (name: string) => name === 'startRun' || name === 'startFight';

/** Действие в очереди на сервер. */
export interface ActionCall {
  name: string;
  args: unknown[];
  now: number;
  seed: number;
}

/**
 * Исполнить действие. null — действие отклонено (нет такого, не выполнены условия, плохие аргументы);
 * то же состояние — действие ничего не изменило.
 */
export function applyAction(s: PlayerState, name: string, args: readonly unknown[], ctx: ActionCtx): PlayerState | null {
  if (!isAction(name)) return null;
  if (isOnboardingBattleActive(s) && !Object.prototype.hasOwnProperty.call(onboardingActions, name)) return null;
  // аргументы приходят и напрямую, и через JSON (сервер): там undefined в массиве становится null —
  // необязательные аргументы действия обязаны понимать оба значения одинаково (см. тест «через JSON»)
  if (!argsValid(name, args)) return null;
  const fn = ACTIONS[name] as (s: PlayerState, ctx: ActionCtx, ...args: unknown[]) => PlayerState | null;
  try {
    return withClock(ctx.now, () => fn(initializePractice(s), ctx, ...args));
  } catch {
    return null;
  }
}

/** JSON с ключами по алфавиту: порядок ключей после базы данных не сохраняется, отпечаток от него зависеть не должен. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`;
}

/** Отпечаток состояния: клиент и сервер сверяют итог действий (djb2 по JSON с упорядоченными ключами). */
export function stateHash(s: PlayerState): string {
  const text = canonical(s);
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}:${(h >>> 0).toString(16)}`;
}
