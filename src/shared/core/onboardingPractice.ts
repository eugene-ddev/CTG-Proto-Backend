import { blueprintsByKind, getBlueprint, getItem } from '../data/catalog';
import type { CharacterBlueprint } from '../data/types';
import type { ActionCtx } from './actions';
import { characterStats, requirementGap } from './character';
import { UNLOCK_COST } from './craft';
import type { OnboardingProfile } from './onboarding';
import { createOnboardingBattleV1 } from './onboardingBattle';
import { PARCHMENT_ID, itemCount, type CharacterState, type EquippedItem, type InventoryEntry, type PlayerState } from './state';

type Module = Exclude<keyof OnboardingProfile['modules'], 'battle'>;
const modules: readonly Module[] = ['inventory', 'blueprints', 'craft', 'assembly'];
type Trophy = Pick<InventoryEntry, 'itemId' | 'uid'>;

export interface OnboardingPractice {
  charUid?: string;
  swordUid?: string;
  /** Только трофеи, взятые в серии. Для стакающегося набора uid следует за принявшей его стопкой. */
  trophies: Trophy[];
  blueprintId?: string;
  craftedUid?: string;
  assemblyPrepared?: boolean;
  /** Серверное зерно первого самостоятельного боя для разбора журнала. */
  fightSeed?: number;
}

export function practiceModuleActive(s: PlayerState, module: Module): boolean {
  const p = s.onboarding;
  return !!p && p.modules.battle === 'completed' && !p.session &&
    (p.modules[module] === 'pending' || p.modules[module] === 'inProgress');
}

function legacyWinner(s: PlayerState): CharacterState | undefined {
  const template = createOnboardingBattleV1().player;
  const candidates = s.characters.filter(c => c.blueprintId === template.blueprintId);
  return candidates.find(c => c.blockStats.length === template.blockStats.length &&
    c.blockStats.every((stat, i) => stat === template.blockStats[i])) ??
    candidates.find(c => c.name === template.name);
}

export function practiceFighter(s: PlayerState): CharacterState | undefined {
  const p = s.onboarding;
  if (p?.modules.battle !== 'completed') return undefined;
  const practice = p.practice;
  return practice ? s.characters.find(c => c.uid === practice.charUid) : legacyWinner(s);
}

export function practiceBlueprintId(s: PlayerState): string {
  const weapons = blueprintsByKind('weapon');
  const selected = s.onboarding?.practice?.blueprintId;
  if (selected && weapons.some(b => b.id === selected) && s.unlockedBlueprints.includes(selected)) return selected;
  if (weapons.some(b => b.id === 'bp-axe') &&
    (s.unlockedBlueprints.includes('bp-axe') || itemCount(s, PARCHMENT_ID) >= UNLOCK_COST)) return 'bp-axe';
  const c = practiceFighter(s);
  const stats = c && characterStats(getBlueprint(c.blueprintId) as CharacterBlueprint, c.blockStats);
  const open = weapons.filter(b => b.kind === 'weapon' && !b.craftLevel && s.unlockedBlueprints.includes(b.id) &&
    (!stats || !requirementGap(getItem(b.itemId), stats)));
  return (open.find(b => b.id !== 'bp-sword') ?? open[0])?.id ?? 'bp-sword';
}

/** У старого профиля не осталось истории переноса. Сначала ищем трофей в рюкзаке, затем в инвентаре. */
function initialPractice(c: CharacterState | undefined, previousInventory: InventoryEntry[]): OnboardingPractice {
  const v1 = createOnboardingBattleV1();
  const available = [...(c?.equipment ?? []), ...(c?.bag ?? []), ...previousInventory];
  const sword = available.find(e => e?.itemId === v1.swordGrant.itemId && e.cells) ??
    available.find(e => e?.itemId === v1.swordGrant.itemId);
  const trophies: Trophy[] = [];
  for (const itemId of [v1.finalTrophy, v1.firstTrophy]) {
    const e = c?.bag.find(entry => entry?.itemId === itemId) ?? previousInventory.find(entry => entry.itemId === itemId);
    if (e) trophies.push({ itemId, uid: e.uid });
  }
  return { ...(c ? { charUid: c.uid } : {}), ...(sword ? { swordUid: sword.uid } : {}), trophies };
}

function targetTrophy(s: PlayerState): Trophy | undefined {
  const c = practiceFighter(s);
  return s.onboarding?.practice?.trophies.find(t =>
    c?.bag.some(e => e?.uid === t.uid && e.itemId === t.itemId) ||
    s.inventory.some(e => e.uid === t.uid && e.itemId === t.itemId));
}

export const practiceTrophyId = (s: PlayerState) => targetTrophy(s)?.itemId;

export function practiceTrophyCell(s: PlayerState): number {
  const target = targetTrophy(s);
  return target ? practiceFighter(s)?.bag.findIndex(e => e?.uid === target.uid && e.itemId === target.itemId) ?? -1 : -1;
}

/** UID нестакающегося трофея или именно та стопка ресурсов, в которую его перенесли. */
export function practiceInventoryEntry(s: PlayerState): InventoryEntry | undefined {
  const target = targetTrophy(s);
  return target && s.inventory.find(e => e.uid === target.uid && e.itemId === target.itemId);
}

export function practiceWeapons(s: PlayerState): { swordUid?: string; craftedUid?: string } {
  const c = practiceFighter(s);
  if (!c) return {};
  const all = [...c.equipment, ...s.inventory, ...c.bag].filter((e): e is EquippedItem => !!e);
  const p = s.onboarding?.practice;
  const swords = all.filter(e => e.itemId === 'rustySword' && e.uid !== p?.craftedUid);
  const sword = swords.find(e => e.uid === p?.swordUid) ?? swords.find(e => e.cells) ?? swords[0];
  const bp = getBlueprint(practiceBlueprintId(s));
  const alternatives = bp.kind === 'weapon' && s.manuallyCrafted.includes(bp.id) ?
    all.filter(e => e.itemId === bp.itemId && e.uid !== sword?.uid) : [];
  const crafted = alternatives.find(e => e.uid === p?.craftedUid) ?? alternatives[0];
  return { swordUid: sword?.uid, craftedUid: crafted?.uid };
}

export function practiceLoadoutReady(s: PlayerState): boolean {
  const c = practiceFighter(s);
  const { swordUid, craftedUid } = practiceWeapons(s);
  if (!c || !swordUid || !craftedUid) return false;
  const packedPair = (hand: string, bag: string) => c.equipment.some(e => e?.uid === hand) && c.bag.some(e => e?.uid === bag);
  return packedPair(swordUid, craftedUid) || packedPair(craftedUid, swordUid);
}

function record(s: PlayerState, practice: Partial<OnboardingPractice>, modules: Partial<OnboardingProfile['modules']>): PlayerState {
  const p = s.onboarding!;
  return { ...s, onboarding: { ...p, modules: { ...p.modules, ...modules }, practice: { ...p.practice!, ...practice } } };
}

/** Закрытие финального лута передаёт точного победителя. Старые завершённые профили восстанавливаются при чтении. */
export function initializePractice(s: PlayerState, winner?: CharacterState): PlayerState {
  const p = s.onboarding;
  if (!p || p.practice || p.modules.battle !== 'completed' || !modules.some(module => practiceModuleActive(s, module))) return s;
  const practice = initialPractice(winner ?? legacyWinner(s), winner ? [] : s.inventory);
  const next = { ...s, onboarding: { ...p, practice } };
  const id = practiceBlueprintId(next);
  const moved = practiceModuleActive(next, 'inventory') && !!practiceInventoryEntry(next);
  const crafted = practiceModuleActive(next, 'craft') && next.manuallyCrafted.includes(id);
  return record(next, crafted ? { blueprintId: id } : {},
    { ...(moved ? { inventory: 'inProgress' } : {}), ...(crafted ? { craft: 'completed' } : {}) });
}

/** Снаряжение сохраняет UID. При слиянии ресурса находим стек по реальному приросту в результате действия. */
export function noteTrophyTransfer(before: PlayerState, after: PlayerState | null): PlayerState | null {
  if (!after || !practiceModuleActive(before, 'inventory')) return after;
  const p = before.onboarding!.practice;
  if (!p) return after;
  const oldBag = practiceFighter(before)?.bag ?? [];
  const newBag = practiceFighter(after)?.bag ?? [];
  const trophies = p.trophies.map(t => {
    if (t.itemId !== 'jewelerKit' || newBag.some(e => e?.uid === t.uid) || after.inventory.some(e => e.uid === t.uid)) return t;
    if (!oldBag.some(e => e?.uid === t.uid) && !before.inventory.some(e => e.uid === t.uid)) return t;
    const increased = (entries: (InventoryEntry | null)[], old: (InventoryEntry | null)[]) =>
      entries.find(e => e?.itemId === t.itemId && e.count > (old.find(prior => prior?.uid === e.uid)?.count ?? 0));
    const to = increased(after.inventory, before.inventory) ?? increased(newBag, oldBag);
    return to ? { ...t, uid: to.uid } : t;
  });
  const changed = trophies.some((t, i) => t !== p.trophies[i]);
  const next = changed ? record(after, { trophies }, {}) : after;
  return next.onboarding!.modules.inventory === 'pending' && practiceInventoryEntry(next) ?
    record(next, {}, { inventory: 'inProgress' }) : next;
}

export function noteManualCraft(s: PlayerState, blueprintId: string): PlayerState {
  if (!practiceModuleActive(s, 'craft') || practiceBlueprintId(s) !== blueprintId) return s;
  // completeCraft добавляет новое нестакающееся оружие в конец инвентаря.
  return record(s, { blueprintId, craftedUid: s.inventory[s.inventory.length - 1].uid }, { craft: 'completed' });
}

function independentOpponent(s: PlayerState): boolean {
  const run = s.arenaRun;
  return !!run && run.charUid === practiceFighter(s)?.uid && run.mode === 'bots' && run.length === 1 &&
    run.fight === 1 && run.wins === 0 && !run.retriesUsed && !!run.opp && !run.opp.player && !run.opp.scriptedBot;
}

export function notePracticeFight(s: PlayerState | null): PlayerState | null {
  if (!s || !practiceModuleActive(s, 'assembly') || !s.onboarding!.practice?.assemblyPrepared ||
    !independentOpponent(s) || !practiceLoadoutReady(s)) return s;
  return record(s, { fightSeed: s.arenaRun!.battleSeed }, { assembly: 'completed' });
}

export const practiceActions = {
  onboardingInspectItem(s: PlayerState, _ctx: ActionCtx, invUid: string): PlayerState | null {
    if (practiceInventoryEntry(s)?.uid !== invUid) return null;
    if (s.onboarding?.modules.inventory === 'completed') return s;
    return practiceModuleActive(s, 'inventory') ? record(s, {}, { inventory: 'completed' }) : null;
  },
  onboardingChooseBlueprint(s: PlayerState, _ctx: ActionCtx, blueprintId: string): PlayerState | null {
    if (!s.unlockedBlueprints.includes(blueprintId) || blueprintId !== practiceBlueprintId(s)) return null;
    if (s.onboarding?.modules.blueprints === 'completed') return s;
    if (!practiceModuleActive(s, 'blueprints')) return null;
    const mastered = s.manuallyCrafted.includes(blueprintId);
    return record(s, { blueprintId }, { blueprints: 'completed',
      ...(practiceModuleActive(s, 'craft') ? { craft: mastered ? 'completed' : 'inProgress' } : {}) });
  },
  onboardingPrepareAssembly(s: PlayerState, _ctx: ActionCtx, charUid: string): PlayerState | null {
    if (!practiceModuleActive(s, 'assembly') || practiceFighter(s)?.uid !== charUid || !practiceLoadoutReady(s) ||
      (s.arenaRun && (s.arenaRun.inBattle || !independentOpponent(s)))) return null;
    return s.onboarding!.practice?.assemblyPrepared ? s : record(s, { assemblyPrepared: true }, { assembly: 'inProgress' });
  },
};
