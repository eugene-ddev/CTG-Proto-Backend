// Пошаговый бой — перенос логики клиента Unity без Phaser:
//   ArenaBattleProcessor (очерёдность ходов, лимит), Character (BeginTurn, TakeDamage),
//   Abilities (AutoUse, кулдауны, TryUseSlot), AttackAbility (урон, крит), Stats (регенерация,
//   крит/уворот, −1 за разбитый куб), Block/Durability, Effects (горение/яд/щит, обновление длительности при повторе).
// Фокус атаки выбирает столбик и основной куб. Схема оружия определяет досягаемость и куда идёт остаток урона.
// Отличия от клиента (docs/battle-rework.md, этап 1): урон удара фиксированный (без разброса min–max);
// крит, уворот и распространение горения — марбл-бэги (core/bag.ts), а не чистый рандом.
// Порядок шариков в мешках — от seed-а: один seed и одни входные данные дают один исход.
import { COMBAT, EFFECTS, equipmentAbility, getBlueprint, weaponPerk } from '../data/catalog';
import { artifactCharges, artifactRadius, artifactTargetLimit } from '../data/artifacts';
import { STATS, type Ability, type ArtifactEffect, type ArtifactSettings, type CharacterBlueprint, type EffectId, type EquipmentItem, type Stat, type Vec3, type WeaponPattern, type WeaponPerk } from '../data/types';
import { DAMAGE_LEVEL, armorAbsorb, artifactSettingsOf, characterStats, critChance, damageCondition, damageScaling, dodgeChance } from './character';
import { createRng, type Rng } from './rng';
import { bypassFor, chainDepth, spreadCells } from './spread';
import { createBag, drawBag, type MarbleBag } from './bag';

export const MAX_TURNS = 200;
/** Прочность куба (config/combat.json → blockDurability). */
export const BLOCK_DURABILITY = COMBAT.blockDurability;
export const CRIT_MULTIPLIER = 2;
/** Базовый реген стамины (без доли от максимума) — combat.json → stamina.regenBase. */
export const STAMINA_REGEN = 2;
/** Пороги характеристик (config/combat.json → statThresholds, battle-rework этап 2). */
export const THRESHOLDS = COMBAT.statThresholds;
/** Порядок по умолчанию, в котором бьются блоки противника (InitialTargetBlocksDistribution). */
export const DEFAULT_TARGET: Stat[] = ['Armor', 'Strength', 'Dexterity', 'Stamina', 'Intelligence', 'Luck'];

/**
 * Удар пустой рукой — базовая атака персонажей Sandbox Arena (2, кулдаун 1, 1 стамина).
 * В клиенте без оружия урон сейчас 0; в прототипе кулак бьёт, чтобы бойца без снаряжения
 * можно было вывести на арену.
 */
export const FIST: Ability = { type: 'Attack', cooldown: 1, staminaCost: 1, manaCost: 0, range: 0.5, damage: 20, effects: [] };

export type Side = 'player' | 'enemy';

export interface BattleBlock {
  index: number;
  stat: Stat;
  pos: Vec3;
  hp: number;
  maxHp: number;
  alive: boolean;
}

export interface BattleSlot {
  type: 'Hand' | 'Artifact';
  isLeftHand: boolean;
  item: EquipmentItem | null;
  /** Способность слота: оружие/артефакт; пустая рука — кулак; пустой артефакт — null. */
  ability: Ability | null;
  /** Осталось своих ходов до готовности. 0 — готова. */
  cooldown: number;
  artifact?: {
    effect: ArtifactEffect;
    settings: ArtifactSettings;
    threshold: number;
    charges: number;
    spent: boolean;
    remaining: number;
  };
}

export interface ActiveEffect {
  id: EffectId;
  /** Блок-носитель; null — эффект на бойце (щит). */
  block: number | null;
  remaining: number;
  sinceLast: number;
  durabilityBefore?: { maxHp: number; hpReduction: number };
}

/** Какую долю очка характеристики куб сейчас не даёт: 1 — разбит, 1 − statMultiplier — отравлен, 0 — цел. */
function statLoss(f: Fighter, index: number): number {
  if (!f.blocks[index].alive) return 1;
  let loss = 0;
  for (const e of f.effects) {
    if (e.block !== index) continue;
    const def = EFFECTS[e.id];
    if (def.statMultiplier !== undefined) loss = Math.max(loss, 1 - def.statMultiplier);
  }
  return loss;
}

export interface Fighter {
  side: Side;
  name: string;
  blueprintId: string;
  /** Визуальный скин, не участвует в расчёте боя. */
  skinId?: string;
  blocks: BattleBlock[];
  /** Боевые характеристики: стартуют со характеристик персонажа, −1 за каждый разбитый куб (Stats.AdjustStats). */
  stats: Record<'Armor' | 'Strength' | 'Dexterity' | 'Luck', number>;
  /** Характеристики урона на входе в бой — от них скейлинг и штраф за потерянные очки (AbilitiesUtility: baseStat). */
  entryStats: Record<'Strength' | 'Dexterity', number>;
  maxStamina: number;
  stamina: number;
  maxMana: number;
  mana: number;
  slots: BattleSlot[];
  /** Порядок характеристик, в котором этот боец бьёт блоки противника. */
  target: Stat[];
  effects: ActiveEffect[];
  /**
   * Столбики вдоль оси атаки (+Z — перёд): индексы блоков от переднего к заднему.
   * Столбики упорядочены по X, затем по Y — это и есть фиксированный порядок при равенстве.
   */
  columns: number[][];
  /** Столбик каждого блока и индекс куба по координатам «x,y,z» — для схем удара. */
  colOf: number[];
  blockAt: Map<string, number>;
  /** Кубов каждой характеристики в чертеже бойца и сколько из них разбито (с учётом разбитых до боя). */
  cubeTotals: Record<Stat, number>;
  cubeBroken: Record<Stat, number>;
  /** Сколько очка характеристики уже снято за каждый куб (разбит — 1, отравлен — доля). */
  statLost: number[];
  /** Характеристики, отключённые порогом (в порядке отключения). */
  disabled: Stat[];
  /** Марбл-бэги бойца: крит и оглушение (его удары), уворот (удары по нему). */
  bags: Record<'crit' | 'dodge' | 'stun', MarbleBag>;
  /** Оглушён: пропускает свой следующий ход (булава ур. 2–3, этап 8). */
  stunned: boolean;
  aliveBlocks: number;
  revivalHp: number;
}

type DamageSource = 'attack' | 'reflect' | EffectId;
type SkipReason = 'blocked' | 'stamina' | 'mana' | 'cooldown' | 'nothing' | 'stunned';

export type BattleEvent =
  | { t: 'turn'; turn: number; side: Side }
  | { t: 'attack'; side: Side; slot: number; weapon: string; block: number; damage: number; crit: boolean; outcome: 'hit' | 'evade' | 'shield'; absorbed: number }
  | { t: 'damage'; side: Side; block: number; damage: number; spread: boolean; source: DamageSource; boost?: number }
  | { t: 'break'; side: Side; block: number; stat: Stat }
  | { t: 'heal'; side: Side; block: number; hp: number; restored: boolean }
  | { t: 'disable'; side: Side; stat: Stat }
  | { t: 'enable'; side: Side; stat: Stat }
  | { t: 'stun'; side: Side }
  | { t: 'effect'; side: Side; effect: EffectId; block: number | null; refreshed: boolean; source?: 'artifact' }
  | { t: 'expire'; side: Side; effect: EffectId; block: number | null }
  | { t: 'artifact'; side: Side; slot: number; item: string; area?: { center: number; radius: number; cubes: number } }
  | { t: 'artifactCharge'; side: Side; slot: number; remaining: number }
  | { t: 'artifactExpire'; side: Side; slot: number; item: string }
  | { t: 'artifactTransfer'; kind: 'lifesteal' | 'reflect'; from: Side; fromBlock: number; toBlock: number }
  | { t: 'skip'; side: Side; reason: SkipReason }
  | { t: 'end'; winner: Side; reason: 'death' | 'turns' };

export interface BattleState {
  seed: number;
  rng: Rng;
  turn: number;
  next: Side;
  player: Fighter;
  enemy: Fighter;
  over: { winner: Side; reason: 'death' | 'turns' } | null;
  log: BattleEvent[];
}

/** Что нужно, чтобы вывести бойца на арену. */
export interface FighterInput {
  name: string;
  blueprintId: string;
  /** Визуальный скин; на расчёт боя не влияет. */
  skinId?: string;
  blockStats: readonly Stat[];
  brokenBlocks?: readonly number[];
  /** Предметы по слотам чертежа (null — пусто). */
  equipment: ReadonlyArray<EquipmentItem | null>;
  target?: readonly Stat[];
  artifactSettings?: Partial<Record<number, ArtifactSettings>>;
}

const key = (p: Vec3) => p.map((v) => Math.round(v)).join(',');

export function createFighter(side: Side, input: FighterInput): Fighter {
  const bp = getBlueprint(input.blueprintId) as CharacterBlueprint;
  const broken = new Set(input.brokenBlocks ?? []);
  const st = characterStats(bp, input.blockStats, [...broken]);
  const byPos = new Map(bp.blocks.map((b, i) => [key(b.pos), i]));
  const blocks: BattleBlock[] = bp.blocks.map((b, i) => {
    const alive = !broken.has(i);
    return { index: i, stat: input.blockStats[i], pos: b.pos, hp: alive ? BLOCK_DURABILITY : 0, maxHp: BLOCK_DURABILITY, alive };
  });
  const cubeTotals = Object.fromEntries(STATS.map((s) => [s, 0])) as Record<Stat, number>;
  const cubeBroken = { ...cubeTotals };
  blocks.forEach((blk) => {
    cubeTotals[blk.stat]++;
    if (!blk.alive) cubeBroken[blk.stat]++;
  });
  // столбики вдоль +Z: ключ — (x, y), внутри — от переднего (больший z) к заднему
  const byColumn = new Map<string, number[]>();
  blocks.forEach((blk) => {
    const k = `${Math.round(blk.pos[0])},${Math.round(blk.pos[1])}`;
    if (!byColumn.has(k)) byColumn.set(k, []);
    byColumn.get(k)!.push(blk.index);
  });
  // Кулак используется одной рукой, если оружия нет в обеих.
  const handIdx = bp.slots.map((s, i) => (s.type === 'Hand' ? i : -1)).filter((i) => i >= 0);
  const fistAt = handIdx.some((i) => input.equipment[i]) ? -1 : handIdx[0] ?? -1;
  const slots = bp.slots.flatMap((s, i): BattleSlot[] => {
    if (s.type !== 'Hand' && s.type !== 'Artifact') return [];
    const item = input.equipment[i] ?? null;
    const effect = s.type === 'Artifact' ? item?.artifact : undefined;
    const settings = effect ? artifactSettingsOf(input, i) : undefined;
    const ability = item ? equipmentAbility(item, settings?.trigger) : i === fistAt ? FIST : null;
    const slot: BattleSlot = { type: s.type, isLeftHand: s.isLeftHand, item, ability, cooldown: 0 };
    if (item && effect && settings) {
      const total = cubeTotals[settings.stat];
      const broken = cubeBroken[settings.stat];
      const threshold = settings.trigger === 'first' ? 1 : settings.trigger === 'half' ? Math.ceil(total / 2) : total;
      slot.artifact = { effect, settings, threshold, charges: artifactCharges(effect.kind, item.itemLevel), spent: broken >= threshold, remaining: 0 };
    }
    return [slot];
  });
  const sortedCols = [...byColumn.entries()].sort(([a], [b]) => {
    const [ax, ay] = a.split(',').map(Number), [bx, by] = b.split(',').map(Number);
    return ax - bx || ay - by;
  });
  const columns = sortedCols.map(([, idx]) => idx.sort((i, j) => blocks[j].pos[2] - blocks[i].pos[2]));
  const colOf: number[] = [];
  columns.forEach((col, c) => col.forEach((i) => (colOf[i] = c)));
  return {
    side,
    name: input.name,
    blueprintId: bp.id,
    skinId: input.skinId,
    blocks,
    stats: { Armor: st.current.Armor, Strength: st.current.Strength, Dexterity: st.current.Dexterity, Luck: st.current.Luck },
    entryStats: { Strength: st.current.Strength, Dexterity: st.current.Dexterity },
    maxStamina: st.maxStamina,
    stamina: st.maxStamina,
    maxMana: st.maxMana,
    mana: st.maxMana,
    slots,
    target: normalizeTarget(input.target),
    effects: [],
    columns,
    colOf,
    blockAt: byPos,
    cubeTotals,
    cubeBroken,
    statLost: blocks.map((blk) => (blk.alive ? 0 : 1)),
    // разбитые до боя кубы тоже считаются: вышел покалеченным — характеристика может быть отключена с первого хода;
    // характеристика без единого куба в сборке отключена с самого начала — иначе силовое оружие без кубов Силы било бы без штрафа
    disabled: THRESHOLDS.stats.filter((s) => cubeTotals[s] === 0 || overThreshold(cubeBroken[s], cubeTotals[s])),
    bags: { crit: createBag(COMBAT.bagSize), dodge: createBag(COMBAT.bagSize), stun: createBag(COMBAT.bagSize) },
    stunned: false,
    aliveBlocks: blocks.filter((b) => b.alive).length,
    revivalHp: 0,
  };
}

/** Все 6 характеристик без повторов: заданный порядок, недостающие — по умолчанию (TargetBlocksDistributionUtility.Normalize). */
export function normalizeTarget(source?: readonly Stat[]): Stat[] {
  const out: Stat[] = [];
  for (const s of source ?? []) if (DEFAULT_TARGET.includes(s) && !out.includes(s)) out.push(s);
  for (const s of DEFAULT_TARGET) if (!out.includes(s)) out.push(s);
  return out;
}

export function createBattle(seed: number, player: FighterInput, enemy: FighterInput, firstTurn: Side = 'player'): BattleState {
  return {
    seed,
    rng: createRng(seed),
    turn: 0,
    next: firstTurn,
    player: createFighter('player', player),
    enemy: createFighter('enemy', enemy),
    over: null,
    log: [],
  };
}

const other = (b: BattleState, f: Fighter) => (f.side === 'player' ? b.enemy : b.player);
const fighter = (b: BattleState, side: Side) => (side === 'player' ? b.player : b.enemy);

// ───────────── характеристики ─────────────

/** Отключена ли характеристика порогом. */
export const isDisabled = (f: Pick<Fighter, 'disabled'>, stat: Stat) => f.disabled.includes(stat);

/** Есть ли у бойца хотя бы один живой куб характеристики. */
export const hasAliveCube = (f: Pick<Fighter, 'cubeTotals' | 'cubeBroken'>, stat: Stat) => f.cubeTotals[stat] - f.cubeBroken[stat] > 0;

/** Крит — только при живом кубе Силы, уворот — Ловкости; без них шанс 0 и мешок не тянется. */
export const critOf = (f: Fighter) => (isDisabled(f, 'Luck') || !hasAliveCube(f, 'Strength') ? 0 : critChance(f.stats.Luck, f.stats.Strength));
export const dodgeOf = (f: Fighter) => (isDisabled(f, 'Dexterity') || !hasAliveCube(f, 'Dexterity') ? 0 : dodgeChance(f.stats.Luck, f.stats.Dexterity));

const overThreshold = (broken: number, total: number) => total > 0 && broken > THRESHOLDS.share * total;

/**
 * Сколько ещё кубов характеристики разбить, чтобы она отключилась: 0 — уже отключена;
 * null — у характеристики нет порога или у бойца нет её кубов (такая характеристика отключена с начала боя).
 */
export function cubesToDisable(f: Pick<Fighter, 'cubeTotals' | 'cubeBroken' | 'disabled'>, stat: Stat): number | null {
  const total = f.cubeTotals[stat];
  if (!THRESHOLDS.stats.includes(stat) || total <= 0) return null;
  if (isDisabled(f, stat)) return 0;
  return Math.max(0, Math.floor(THRESHOLDS.share * total) + 1 - f.cubeBroken[stat]);
}

/** Реген стамины за ход по максимуму выносливости (combat.json → stamina). */
export const staminaRegenFor = (maxStamina: number) => COMBAT.stamina.regenBase + COMBAT.stamina.regenShare * maxStamina;
/**
 * Реген стамины за ход: regenBase + regenShare × максимум (0.0.70: чем больше кубов Выносливости, тем больше
 * восстанавливается; при regenShare = 1 — вся каждый ход). При отключённой Выносливости — THRESHOLDS.staminaRegen.
 */
export const staminaRegenOf = (f: Pick<Fighter, 'maxStamina' | 'disabled'>) =>
  isDisabled(f, 'Stamina') ? THRESHOLDS.staminaRegen : staminaRegenFor(f.maxStamina);

/** После разбитого куба: характеристика перешла порог — отключить (одно событие на характеристику за бой). */
function checkThreshold(b: BattleState, f: Fighter, stat: Stat) {
  if (isDisabled(f, stat) || !THRESHOLDS.stats.includes(stat)) return;
  if (!overThreshold(f.cubeBroken[stat], f.cubeTotals[stat])) return;
  f.disabled.push(stat);
  b.log.push({ t: 'disable', side: f.side, stat });
}

/** Попытка из мешка бойца: при шансе 10% — ровно 1 срабатывание на каждые 10 попыток (заменяет лимит серии Stats.Roll). */
const roll = (b: BattleState, chance: number, f: Fighter, bag: keyof Fighter['bags']) => drawBag(f.bags[bag], chance, b.rng);

/**
 * Привести характеристику к состоянию куба: разбитый снимает 1 очко своей характеристики, отравленный — долю (statMultiplier),
 * после окончания яда доля возвращается. Макс. стамина/мана — так же,
 * текущая — не выше максимума.
 */
function syncStat(f: Fighter, index: number) {
  const loss = statLoss(f, index);
  const amount = loss - f.statLost[index];
  if (Math.abs(amount) < 1e-9) return;
  f.statLost[index] = loss;
  const stat = f.blocks[index].stat;
  const dec = (v: number) => (v - amount < 0.01 ? 0 : v - amount);
  if (stat === 'Stamina') {
    f.maxStamina = dec(f.maxStamina);
    f.stamina = Math.min(f.stamina, f.maxStamina);
  } else if (stat === 'Intelligence') {
    f.maxMana = dec(f.maxMana);
    f.mana = Math.min(f.mana, f.maxMana);
  } else f.stats[stat] = dec(f.stats[stat]);
}

// ───────────── урон по блокам ─────────────

/**
 * Урон в прочность блока. Возвращает остаток сверх прочности — куда он идёт, решает вызывающий
 * (удар — в следующий куб раскопки; эффекты — пропадает). В клиенте остаток делится между соседями.
 */
export function damageBlock(b: BattleState, f: Fighter, index: number, value: number, source: DamageSource, spread = false, boost = 1): number {
  const blk = f.blocks[index];
  if (!blk.alive || value <= 0 || (source === 'attack' && hasCubeShield(f, blk.stat))) return 0;
  const taken = Math.min(value, blk.hp);
  blk.hp = Math.max(blk.hp - value, 0);
  b.log.push({ t: 'damage', side: f.side, block: index, damage: source === 'reflect' ? taken : value, spread, source, ...(boost > 1 ? { boost } : {}) });
  if (blk.hp <= 0) {
    blk.alive = false;
    f.aliveBlocks--;
    f.cubeBroken[blk.stat]++;
    syncStat(f, index);
    b.log.push({ t: 'break', side: f.side, block: index, stat: blk.stat });
    checkThreshold(b, f, blk.stat);
  }
  return value - taken;
}

const hasShield = (f: Fighter) => f.effects.some((e) => e.id === 'shield');

function hasCubeShield(f: Fighter, stat: Stat): boolean {
  return activeArtifactSlot(f, 'shield', stat) >= 0;
}

/** При совпадении эффектов работает самый сильный из заряженных артефактов. */
function activeArtifactSlot(f: Fighter, kind: Exclude<ArtifactEffect['kind'], 'inflict'>, stat?: Stat): number {
  let slot = -1;
  let strength = 0;
  for (const [i, { artifact }] of f.slots.entries()) {
    if (!artifact || artifact.remaining <= 0 || artifact.effect.kind !== kind || (stat !== undefined && artifact.settings.stat !== stat)) continue;
    const effect = artifact.effect;
    const value = 'fraction' in effect ? effect.fraction : effect.kind === 'damageBoost' ? effect.multiplier : 1;
    if (value > strength) {
      slot = i;
      strength = value;
    }
  }
  return slot;
}

function spendArtifactCharge(b: BattleState, owner: Fighter, slot: number) {
  const { artifact, item } = owner.slots[slot];
  if (!artifact || !item || artifact.remaining <= 0) return;
  artifact.remaining--;
  if (artifact.remaining === 0) b.log.push({ t: 'artifactExpire', side: owner.side, slot, item: item.name });
  else b.log.push({ t: 'artifactCharge', side: owner.side, slot, remaining: artifact.remaining });
}

function distanceSquared([x, y, z]: Vec3, [bx, by, bz]: Vec3): number {
  return (bx - x) ** 2 + (by - y) ** 2 + (bz - z) ** 2;
}

function elementalArea(owner: Fighter, enemy: Fighter, level: number) {
  const focus = targetBlock(owner, enemy);
  if (focus === null) return null;
  const attackTargets = new Set([focus]);
  for (const slot of owner.slots) {
    if (slot.type !== 'Hand' || !slot.ability) continue;
    const target = targetBlock(owner, enemy, patternOf(slot));
    if (target !== null) attackTargets.add(target);
  }
  const alive = enemy.blocks.filter((block) => block.alive);
  const outsideFocus = alive.filter(({ index }) => !attackTargets.has(index));
  const candidates = outsideFocus.length ? outsideFocus : alive;
  const focusPos = enemy.blocks[focus].pos;
  const center = candidates.reduce((farthest, block) =>
    distanceSquared(block.pos, focusPos) > distanceSquared(farthest.pos, focusPos) ? block : farthest,
  );
  const radius = artifactRadius(level);
  const targets = candidates
    .map(({ index, pos }) => ({ index, distance: distanceSquared(pos, center.pos) }))
    .filter(({ distance }) => distance <= radius ** 2)
    .sort((a, b) => a.distance - b.distance || a.index - b.index)
    .slice(0, artifactTargetLimit(level))
    .map(({ index }) => index);
  return { center: center.index, radius, targets };
}

function activateArtifact(b: BattleState, f: Fighter, slot: number): 'artifact' | SkipReason {
  const { artifact, ability, item } = f.slots[slot];
  if (!artifact || !ability || !item || !f.aliveBlocks) return 'nothing';
  if (isDisabled(f, 'Intelligence')) return 'blocked';
  if (f.mana < ability.manaCost) return 'mana';
  const { effect } = artifact;
  const enemy = other(b, f);
  const zone = effect.kind === 'inflict' ? elementalArea(f, enemy, item.itemLevel) : null;
  if (effect.kind === 'inflict' && !zone) return 'nothing';
  f.mana -= ability.manaCost;
  artifact.spent = true;
  artifact.remaining = artifact.charges;
  const area = zone ? { center: zone.center, radius: zone.radius, cubes: zone.targets.length } : undefined;
  b.log.push({ t: 'artifact', side: f.side, slot, item: item.name, ...(area ? { area } : {}) });
  if (effect.kind === 'inflict' && zone) {
    for (const block of zone.targets) applyEffect(b, enemy, effect.element, block, 'artifact');
  }
  return 'artifact';
}

function triggerArtifacts(b: BattleState, f: Fighter) {
  f.slots.forEach(({ artifact }, slot) => {
    if (!artifact || artifact.spent || f.cubeBroken[artifact.settings.stat] < artifact.threshold) return;
    artifact.spent = true;
    activateArtifact(b, f, slot);
  });
}

function chargedMirror(owner: Fighter) {
  const slot = activeArtifactSlot(owner, 'reflect');
  const effect = owner.slots[slot]?.artifact?.effect;
  return effect?.kind === 'reflect' ? { slot, fraction: effect.fraction } : undefined;
}

function reflectDamage(b: BattleState, owner: Fighter, target: Fighter, block: number, damage: number, slot: number) {
  while (damage > 0) {
    const hit = targetBlock(owner, target);
    if (hit === null) return;
    b.log.push({ t: 'artifactTransfer', kind: 'reflect', from: owner.side, fromBlock: block, toBlock: hit });
    spendArtifactCharge(b, owner, slot);

    const mirror = owner.aliveBlocks > 0 ? chargedMirror(target) : undefined;
    const bounced = damage * (mirror?.fraction ?? 0);
    let remaining = damage - bounced;
    let index: number | null = hit;
    while (index !== null && remaining > 0) {
      remaining = damageBlock(b, target, index, remaining, 'reflect');
      index = remaining > 0 ? targetBlock(owner, target) : null;
    }

    if (!mirror) return;
    [owner, target] = [target, owner];
    block = hit;
    damage = bounced;
    slot = mirror.slot;
  }
}

function stealLife(b: BattleState, f: Fighter, from: Fighter, fromBlock: number, damage: number) {
  if (damage <= 0 || f.aliveBlocks === 0) return;
  const slot = activeArtifactSlot(f, 'lifesteal');
  const effect = f.slots[slot]?.artifact?.effect;
  if (effect?.kind !== 'lifesteal') return;
  const destination = f.blocks.find((blk) => blk.alive && blk.hp < blk.maxHp)?.index
    ?? f.blocks.find((blk) => !blk.alive)?.index;
  if (destination === undefined) return;
  let hp = damage * effect.fraction;
  b.log.push({ t: 'artifactTransfer', kind: 'lifesteal', from: from.side, fromBlock, toBlock: destination });
  for (const blk of f.blocks) {
    if (hp <= 1e-6) break;
    if (!blk.alive || blk.hp >= blk.maxHp) continue;
    const amount = Math.min(blk.maxHp - blk.hp, hp);
    blk.hp += amount;
    hp -= amount;
    b.log.push({ t: 'heal', side: f.side, block: blk.index, hp: amount, restored: false });
  }
  spendArtifactCharge(b, f, slot);
  if (hp <= 1e-6 || f.aliveBlocks === f.blocks.length) return;
  f.revivalHp += hp;
  for (const blk of f.blocks) {
    if (f.revivalHp + 1e-6 < BLOCK_DURABILITY) break;
    if (blk.alive) continue;
    for (let i = f.effects.length - 1; i >= 0; i--) {
      if (f.effects[i].block === blk.index) removeEffect(b, f, i);
    }
    f.revivalHp = Math.max(0, f.revivalHp - BLOCK_DURABILITY);
    blk.alive = true;
    blk.hp = blk.maxHp;
    f.aliveBlocks++;
    f.cubeBroken[blk.stat]--;
    syncStat(f, blk.index);
    b.log.push({ t: 'heal', side: f.side, block: blk.index, hp: blk.hp, restored: true });
    if (isDisabled(f, blk.stat) && !overThreshold(f.cubeBroken[blk.stat], f.cubeTotals[blk.stat])) {
      f.disabled = f.disabled.filter((stat) => stat !== blk.stat);
      b.log.push({ t: 'enable', side: f.side, stat: blk.stat });
    }
  }
  if (f.aliveBlocks === f.blocks.length) f.revivalHp = 0;
}

// ───────────── эффекты ─────────────

/** Повтор равной или большей силы обновляет эффект на блоке. */
export function applyEffect(b: BattleState, f: Fighter, id: EffectId, block: number | null, source?: 'artifact') {
  const def = EFFECTS[id];
  if (!def) return;
  if (block !== null && !f.blocks[block]?.alive) return;
  const { duration } = def;
  const existing = f.effects.find((e) => e.id === id && e.block === block);
  if (existing) {
    existing.remaining = duration;
    b.log.push({ t: 'effect', side: f.side, effect: id, block, refreshed: true, ...(source ? { source } : {}) });
    return;
  }
  const effect: ActiveEffect = { id, block, remaining: duration, sinceLast: 0 };
  if (def.durabilityCap !== undefined && block !== null) {
    const blk = f.blocks[block];
    const hp = Math.min(blk.hp, def.durabilityCap);
    effect.durabilityBefore = { maxHp: blk.maxHp, hpReduction: blk.hp - hp };
    blk.maxHp = Math.min(blk.maxHp, def.durabilityCap);
    blk.hp = hp;
  }
  f.effects.push(effect);
  if (block !== null) syncStat(f, block);
  b.log.push({ t: 'effect', side: f.side, effect: id, block, refreshed: false, ...(source ? { source } : {}) });
}

function removeEffect(b: BattleState, f: Fighter, k: number) {
  const e = f.effects[k];
  f.effects.splice(k, 1);
  if (e.durabilityBefore && e.block !== null) {
    const blk = f.blocks[e.block];
    blk.maxHp = e.durabilityBefore.maxHp;
    if (blk.alive) blk.hp = Math.min(blk.hp + e.durabilityBefore.hpReduction, blk.maxHp);
  }
  if (e.block !== null) syncStat(f, e.block);
  b.log.push({ t: 'expire', side: f.side, effect: e.id, block: e.block });
}

/** Нанести урон эффекта и вернуть true, если одна из сторон потеряла последний куб. */
function dealEffectDamage(b: BattleState, f: Fighter, block: number, damage: number, effect: EffectId): boolean {
  const source = other(b, f);
  const mirror = source.aliveBlocks > 0 ? chargedMirror(f) : undefined;
  const reflected = damage * (mirror?.fraction ?? 0);
  damageBlock(b, f, block, damage - reflected, effect);
  if (mirror) reflectDamage(b, f, source, block, reflected, mirror.slot);
  triggerArtifacts(b, f);
  triggerArtifacts(b, source);
  return f.aliveBlocks === 0 || source.aliveBlocks === 0;
}

/** Продвинуть эффекты, которые были на бойце перед началом хода. */
function advanceEffects(b: BattleState, f: Fighter) {
  for (const e of [...f.effects].reverse()) {
    const k = f.effects.indexOf(e);
    if (k < 0) continue;
    const def = EFFECTS[e.id];
    if (e.block !== null && !f.blocks[e.block].alive) {
      removeEffect(b, f, k);
      continue;
    }
    const damagePerTick = def.damagePerTick ?? 0;
    if (damagePerTick > 0 && e.block !== null) {
      e.sinceLast++;
      const interval = Math.max(1, def.interval ?? 1);
      while (e.sinceLast >= interval && e.remaining > 0) {
        e.sinceLast -= interval;
        if (dealEffectDamage(b, f, e.block, damagePerTick, e.id)) return;
        if (!f.blocks[e.block].alive || !f.effects.includes(e)) break;
      }
    }
    e.remaining--;
    if (e.remaining <= 0 || (e.block !== null && !f.blocks[e.block].alive)) {
      const idx = f.effects.indexOf(e);
      if (idx < 0) continue;
      removeEffect(b, f, idx);
      if (def.damageOnExpire && e.block !== null && f.blocks[e.block].alive &&
        dealEffectDamage(b, f, e.block, def.damageOnExpire, e.id)) return;
    }
  }
}

// ───────────── способности ─────────────

/** Главная цель раскопки: первая характеристика приоритета, у которой у цели есть живые кубы. */
export function digGoal(order: readonly Stat[], target: Pick<Fighter, 'blocks'>, alive: (i: number) => boolean = (i) => target.blocks[i].alive): Stat | null {
  return order.find((s) => target.blocks.some((x) => x.stat === s && alive(x.index))) ?? null;
}

/**
 * Куб, по которому придёт удар. Копьё может миновать несколько живых кубов до целевой характеристики.
 * 1. Главная цель — первая характеристика приоритета, у которой есть живые кубы.
 * 2. Столбик, где до ближайшего куба этой характеристики меньше всего живых кубов спереди.
 * 3. Ничья — столбик, чей передний куб выше в приоритете; дальше — порядок столбиков (X, затем Y).
 */
export function digTarget(order: readonly Stat[], target: Pick<Fighter, 'blocks' | 'columns'>, alive: (i: number) => boolean = (i) => target.blocks[i].alive, bypass = 0): number | null {
  const goal = digGoal(order, target, alive);
  if (!goal) return null;
  let best: { hit: number; cost: number; rank: number } | null = null;
  for (const col of target.columns) {
    let front = -1;
    let cost = 0;
    let goalBlock = -1;
    for (const i of col) {
      if (!alive(i)) continue;
      if (front < 0) front = i;
      if (target.blocks[i].stat === goal) {
        goalBlock = i;
        break;
      }
      cost++;
    }
    if (goalBlock < 0) continue;
    const rank = order.indexOf(target.blocks[front].stat);
    if (!best || cost < best.cost || (cost === best.cost && rank < best.rank)) {
      best = { hit: cost <= bypass ? goalBlock : front, cost, rank };
    }
  }
  return best?.hit ?? null;
}

/** Куб, по которому сейчас ударит атакующий. */
export const targetBlock = (attacker: Pick<Fighter, 'target'>, target: Fighter, pattern: WeaponPattern = 'carry'): number | null =>
  digTarget(attacker.target, target, undefined, bypassFor(pattern));

/**
 * Предпросмотр основных целей, если каждый удар ломает куб.
 */
export function digPreview(order: readonly Stat[], target: Fighter, n: number, pattern: WeaponPattern = 'carry'): number[] {
  const alive = target.blocks.map((x) => x.alive);
  const out: number[] = [];
  while (out.length < n) {
    const i = digTarget(order, target, (k) => alive[k], bypassFor(pattern));
    if (i === null) break;
    out.push(i);
    alive[i] = false;
  }
  return out;
}

/**
 * Множитель урона слота от характеристики: скейлинг по характеристике на входе в бой и уровню предмета,
 * штраф −2.5% за каждое очко, потерянное с начала боя (пол 30%). Без скалирующей характеристики (кулак) — только уровень.
 */
function slotMultiplier(f: Fighter, slot: BattleSlot): number {
  const s = slot.item?.scalingStat;
  // урон от уровня оружия не растёт (этап 8): у оружия в формуле всегда DAMAGE_LEVEL, у кулака — 0
  const level = slot.item ? DAMAGE_LEVEL : 0;
  if (s !== 'Strength' && s !== 'Dexterity') return damageScaling(1, level);
  const disabled = s === 'Strength' && isDisabled(f, 'Strength') ? THRESHOLDS.strengthWeaponMultiplier : 1;
  return damageScaling(f.entryStats[s], level) * damageCondition(f.entryStats[s], f.stats[s]) * disabled;
}

/** Урон удара слота при текущих характеристиках — без крита, брони и приоритета (для подсказок). */
export function slotDamageValue(f: Fighter, slot: BattleSlot): number {
  const a = slot.ability;
  if (!a || a.type === 'ApplyEffect') return 0;
  return a.damage * slotMultiplier(f, slot) * (perkOf(slot.item).damageMultiplier ?? 1);
}

const canPay = (f: Fighter, a: Ability) => f.stamina >= a.staminaCost && f.mana >= a.manaCost;

/** Свойства уровня оружия из общего конфига. */
export function perkOf(item: Pick<EquipmentItem, 'id' | 'itemLevel'> | null | undefined): WeaponPerk {
  return weaponPerk(item);
}

/** Схема удара слота: у оружия — своя, у кулака и оружия без схемы — carry. */
export const patternOf = (slot: Pick<BattleSlot, 'item'>): WeaponPattern => slot.item?.pattern ?? 'carry';

/** Остаток идёт цепочкой вглубь либо делится по точным смещениям от куба-цели. */
function applyOverflow(actor: Fighter, target: Fighter, i: number, rest: number, pattern: WeaponPattern, perk: WeaponPerk, hit: (index: number, damage: number, spread: boolean) => number) {
  if (rest <= 1e-6) return;
  if (pattern === 'carry') {
    while (rest > 1e-6) {
      const next = targetBlock(actor, target);
      if (next === null) return;
      rest = hit(next, rest, true);
    }
    return;
  }

  const [x, y, z] = target.blocks[i].pos.map(Math.round);
  const depth = chainDepth(pattern, perk);
  if (depth > 0) {
    for (const next of target.columns[target.colOf[i]]) {
      const delta = z - Math.round(target.blocks[next].pos[2]);
      if (delta > depth || rest <= 1e-6) break;
      if (delta > 0 && target.blocks[next].alive) rest = hit(next, rest, true);
    }
    return;
  }

  const cells = spreadCells(pattern, perk).flatMap(({ d: [dx, dy, dz], extra }) => {
    const index = target.blockAt.get(`${x + dx},${y + dy},${z + dz}`);
    return index !== undefined && target.blocks[index].alive ? [{ index, extra }] : [];
  });
  const baseCount = cells.reduce((count, cell) => count + Number(!cell.extra), 0);
  const share = rest / Math.max(1, baseCount);
  const extraShare = perk.extraShare ?? COMBAT.weaponLevels.extraShare;
  for (const { index, extra } of cells) hit(index, extra ? share * extraShare : share, true);
}

/** Куб, на который ляжет эффект удара: цель, если уцелела; иначе задетый остатком живой куб; иначе следующий по фокусу. */
function effectCarrier(b: BattleState, actor: Fighter, target: Fighter, block: number, logFrom: number, pattern: WeaponPattern): number | null {
  if (target.blocks[block].alive) return block;
  for (let k = logFrom; k < b.log.length; k++) {
    const e = b.log[k];
    if (e.t === 'damage' && e.side === target.side && target.blocks[e.block].alive) return e.block;
  }
  if (pattern === 'pierce') return null; // Эффект копья остаётся на задетых кубах.
  return target.aliveBlocks > 0 ? targetBlock(actor, target, pattern) : null;
}

function attack(b: BattleState, actor: Fighter, target: Fighter, slotIndex: number): boolean {
  const slot = actor.slots[slotIndex];
  const a = slot.ability!;
  const pattern = patternOf(slot);
  if (targetBlock(actor, target, pattern) === null) return false;
  actor.stamina -= a.staminaCost;
  actor.mana -= a.manaCost;
  const perk = perkOf(slot.item);
  const weapon = slot.item?.name ?? 'Кулак';
  // Уворот проверяется на первом ударе и прерывает всю серию. У каждого укола свой крит и цель.
  for (let h = 0; h < Math.max(1, perk.hits ?? a.hits ?? 1); h++) {
    const block = targetBlock(actor, target, pattern);
    if (block === null || b.over) break;
    const stat = target.blocks[block].stat;
    const rune = slot.item?.kind === 'weapon' ? activeArtifactSlot(actor, 'damageBoost') : -1;
    const effect = actor.slots[rune]?.artifact?.effect;
    const factor = effect?.kind === 'damageBoost' ? Math.max(1, effect.multiplier) : 1;
    const crit = roll(b, critOf(actor), actor, 'crit');
    let damage = slotDamageValue(actor, slot) * (crit ? perk.critMultiplier ?? CRIT_MULTIPLIER : 1);
    const wholeShield = hasShield(target);
    const shield = wholeShield ? -1 : activeArtifactSlot(target, 'shield', stat);
    if (wholeShield || shield >= 0) {
      b.log.push({ t: 'attack', side: actor.side, slot: slotIndex, weapon, block, damage: 0, crit, outcome: 'shield', absorbed: damage * factor });
      if (shield >= 0 && damage > 0) spendArtifactCharge(b, target, shield);
    } else if (h === 0 && roll(b, dodgeOf(target), target, 'dodge')) {
      b.log.push({ t: 'attack', side: actor.side, slot: slotIndex, weapon, block, damage: 0, crit, outcome: 'evade', absorbed: 0 });
      break;
    } else {
      let absorbed = 0;
      if (!crit && target.stats.Armor > 0) {
        const ignore = perk.armorIgnore ?? (pattern === 'precise' ? COMBAT.patterns.precise.armorIgnore : 0);
        absorbed = damage * armorAbsorb(target.stats.Armor) * (1 - ignore);
        damage -= absorbed;
      }
      const mirror = chargedMirror(target);
      const reflected = damage * (mirror?.fraction ?? 0);
      const directDamage = (damage - reflected) * factor;
      b.log.push({ t: 'attack', side: actor.side, slot: slotIndex, weapon, block, damage: directDamage, crit, outcome: 'hit', absorbed: absorbed * factor });
      const from = b.log.length;
      const usedShields = new Set<number>();
      const hit = (index: number, value: number, spread: boolean) => {
        const blk = target.blocks[index];
        const shield = activeArtifactSlot(target, 'shield', blk.stat);
        if (shield >= 0 && value > 0) {
          usedShields.add(shield);
          return 0;
        }
        return damageBlock(b, target, index, value * factor, 'attack', spread, factor) / factor;
      };
      applyOverflow(actor, target, block, hit(block, damage - reflected, false), pattern, perk, hit);
      if (a.effects.length) {
        // эффект ложится на куб-цель; если удар его разбил — на уцелевший куб, задетый остатком,
        // иначе — на следующий куб по фокусу атаки (иначе сильное оружие никогда не поджигало бы)
        const carrier = effectCarrier(b, actor, target, block, from, pattern);
        if (carrier !== null && !hasCubeShield(target, target.blocks[carrier].stat)) {
          for (const id of a.effects) applyEffect(b, target, id, carrier);
        }
      }
      // булава ур. 2–3: оглушение — из мешка атакующего; оглушённый пропускает свой следующий ход
      if (perk.stun && !target.stunned && roll(b, perk.stun, actor, 'stun')) {
        target.stunned = true;
        b.log.push({ t: 'stun', side: target.side });
      }
      for (const used of usedShields) spendArtifactCharge(b, target, used);
      if (factor > 1 && directDamage > 0) spendArtifactCharge(b, actor, rune);
      stealLife(b, actor, target, block, directDamage);
      if (mirror) reflectDamage(b, target, actor, block, reflected * factor, mirror.slot);
      triggerArtifacts(b, target);
      triggerArtifacts(b, actor);
    }
    if (actor.aliveBlocks === 0 || target.aliveBlocks === 0) break;
  }
  slot.cooldown = a.cooldown;
  return true;
}

/**
 * Ход бойца: бьют ВСЕ готовые руки по порядку слотов — у каждой свой кулдаун, стамина и мана списываются за каждый
 * удар (0.0.54, решение Евгения: раньше, как в Abilities.AutoUse клиента, била только первая готовая рука,
 * вторая была запасной). Рука без стамины пропускается, следующая — пробует.
 */
function autoUse(b: BattleState, actor: Fighter, target: Fighter): 'attack' | SkipReason {
  if (hasShield(actor)) return 'blocked'; // щит: ActionBlocked
  let sawCooldown = false;
  let sawStamina = false;
  let hit = false;
  for (let i = 0; i < actor.slots.length; i++) {
    if (b.over || actor.aliveBlocks === 0 || target.aliveBlocks === 0) break;
    const slot = actor.slots[i];
    if (!slot.ability || slot.type === 'Artifact') continue;
    if (slot.cooldown > 0) {
      sawCooldown = true;
      continue;
    }
    if (!canPay(actor, slot.ability)) {
      sawStamina = true;
      continue;
    }
    if (attack(b, actor, target, i)) hit = true;
  }
  if (hit) return 'attack';
  return sawStamina ? 'stamina' : sawCooldown ? 'cooldown' : 'nothing';
}

/** Выбранный слот в тестовом бою. Триггер артефакта можно проверить вручную. */
function manualUse(b: BattleState, actor: Fighter, target: Fighter, index: number): 'attack' | 'artifact' | SkipReason {
  const slot = actor.slots[index];
  if (!slot?.ability || slot.artifact?.spent) return 'nothing';
  if (slot.type === 'Artifact') return activateArtifact(b, actor, index);
  if (hasShield(actor)) return 'blocked';
  if (slot.cooldown > 0) return 'cooldown';
  if (actor.stamina < slot.ability.staminaCost) return 'stamina';
  if (actor.mana < slot.ability.manaCost) return 'mana';
  return attack(b, actor, target, index) ? 'attack' : 'nothing';
}

// ───────────── ход ─────────────

function checkDeath(b: BattleState): boolean {
  if (b.over) return true;
  const dead = b.player.aliveBlocks <= 0 ? b.player : b.enemy.aliveBlocks <= 0 ? b.enemy : null;
  if (!dead) return false;
  b.over = { winner: dead.side === 'player' ? 'enemy' : 'player', reason: 'death' };
  b.log.push({ t: 'end', ...b.over });
  return true;
}

/**
 * Один ход того, чья очередь (ArenaBattleProcessor.RunTurn):
 * Эффекты, кулдауны, регенерация выносливости и атаки. Мана расходуется на весь бой.
 * Возвращает события этого хода. В тестовом бою можно выбрать сторону и слот (null — ход без атаки).
 */
export function step(b: BattleState, manual?: { side: Side; slot: number | null }): BattleEvent[] {
  const from = b.log.length;
  if (b.over) return [];
  if (b.turn >= MAX_TURNS) {
    // лимит ходов: побеждает тот, у кого больше живых блоков; ничья — игроку
    b.over = { winner: b.player.aliveBlocks >= b.enemy.aliveBlocks ? 'player' : 'enemy', reason: 'turns' };
    b.log.push({ t: 'end', ...b.over });
    return b.log.slice(from);
  }
  const actor = fighter(b, manual?.side ?? b.next);
  const target = other(b, actor);
  b.turn++;
  b.log.push({ t: 'turn', turn: b.turn, side: actor.side });
  advanceEffects(b, actor);
  for (const s of actor.slots) s.cooldown = Math.max(0, s.cooldown - 1);
  actor.stamina = Math.min(actor.maxStamina, actor.stamina + staminaRegenOf(actor));
  if (!checkDeath(b)) {
    if (actor.stunned) {
      actor.stunned = false; // оглушение — ровно один пропущенный ход
      b.log.push({ t: 'skip', side: actor.side, reason: 'stunned' });
    } else if (manual?.slot !== null) {
      const r = manual ? manualUse(b, actor, target, manual.slot) : autoUse(b, actor, target);
      if (r !== 'artifact' && r !== 'attack') b.log.push({ t: 'skip', side: actor.side, reason: r });
    }
    checkDeath(b);
  }
  b.next = target.side;
  return b.log.slice(from);
}

/** Прогнать бой до конца (тесты, автобой). */
export function runToEnd(b: BattleState): BattleState {
  while (!b.over) step(b);
  return b;
}
