// Типы данных прототипа. Имена и значения enum — как в C#-моделях клиента
// (Core/Service/Network/Models), чтобы конфиги и формулы переносились один в один.

/** CharacterBlockType: характеристика блока персонажа. */
export const STATS = ['Armor', 'Strength', 'Dexterity', 'Intelligence', 'Stamina', 'Luck'] as const;
export type Stat = (typeof STATS)[number];

export const ARTIFACT_TRIGGERS = ['first', 'half', 'all'] as const;
export interface ArtifactSettings {
  trigger: (typeof ARTIFACT_TRIGGERS)[number];
  stat: Stat;
}

export type ArtifactEffect =
  | { kind: 'shield' }
  | { kind: 'damageBoost'; multiplier: number }
  | { kind: 'reflect' | 'lifesteal'; fraction: number }
  | { kind: 'inflict'; element: Exclude<EffectId, 'shield'> };

/** EquipmentSlotType */
export type SlotType = 'Hand' | 'Artifact' | 'Pouch' | 'Rucksack';

/** AbilityType */
export type AbilityType = 'Attack' | 'ProjectileAttack' | 'ApplyEffect';

/** BlockShape */
export type CubeMaterial = 'leather' | 'copper' | 'glass' | 'steel' | 'wood' | 'gold' | 'fire' | 'poison' | 'ice' | 'magic';
export type CubeType = CubeMaterial | Stat;

export type BlockShape = 'cube' | 'triangle';

export type Vec3 = [x: number, y: number, z: number];

/** BlockGeometry: позиция в сетке и поворот (эйлеры Unity, градусы, порядок ZXY). */
export interface BlockGeometry {
  shape: BlockShape;
  pos: Vec3;
  rot: Vec3;
  /**
   * Поворот кватернионом [x, y, z, w] — точнее эйлеров (у предметов из префабов при X = ±90°
   * эйлеры неоднозначны). Если задан, рендер берёт его, а не rot.
   */
  quat?: [number, number, number, number];
  /** Цвет у предметов задаёт чертёж (дерево, металл, камень); у персонажа — характеристика при сборке. */
  color?: string;
  /** Цвет задаёт выбранный вариант (жидкость зелья — цвет характеристики). */
  tinted?: boolean;
  /** Непрозрачность 0..1 — стекло флаконов 0.7. Прозрачный блок не закрывает грани соседей. */
  opacity?: number;
  cubeMaterial?: CubeType;
  /** Равномерный масштаб, если блок меньше единичного (нож). */
  scale?: number;
}

export type BlueprintKind = 'character' | 'weapon' | 'gem' | 'artifact' | 'bag' | 'potion';

interface BlueprintBase {
  id: string;
  kind: BlueprintKind;
  name: string;
  blocks: BlockGeometry[];
}

export interface CharacterBlueprintSlot {
  type: SlotType;
  pos: Vec3;
  isLeftHand: boolean;
  /** Масштаб предмета в слоте относительно персонажа (в чертежах клиента 0.8). */
  scale?: number;
}

/** BlueprintTemplateModel */
export interface CharacterBlueprint extends BlueprintBase {
  kind: 'character';
  /** CharacterCategory, 1–9: категория N ≈ 10·(N+1) кубов. */
  category: number;
  /** Очков характеристик на весь чертёж (бэкенд): очков за куб = statsPoints / кубов. */
  statsPoints: number;
  baseStats: Record<Stat, number>;
  slots: CharacterBlueprintSlot[];
}

export interface ItemBlueprint extends BlueprintBase {
  kind: 'weapon' | 'artifact' | 'bag';
  itemId: string;
  /** Масштаб корня префаба предмета (щит — 0.5). */
  modelScale?: number;
  /** Модели оружия на ур. 2 и 3 (улучшенное, сияющее); blocks — ур. 1. Собираются в tools/models.py. */
  levelBlocks?: BlockGeometry[][];
  craftLevel?: number;
}

/** Модель предмета для показа в слоте персонажа. */
export interface ItemModel {
  blocks: BlockGeometry[];
  scale: number;
  kind: 'weapon' | 'artifact' | 'bag';
}

export interface BlueprintVariant {
  key: string;
  label: string;
  itemId: string;
  /** Цвет перекрашиваемых (tinted) блоков. */
  tint: string;
}

/**
 * Чертёж с выбором варианта при крафте: флакон зелья (характеристика) или камень (стихия).
 * Каждый вариант — свой предмет. Позже выбор может потребовать отдельный ресурс цвета.
 */
export interface VariantBlueprint extends BlueprintBase {
  kind: 'potion' | 'gem';
  /** Что выбирается: «Характеристика», «Стихия». */
  variantLabel: string;
  variants: BlueprintVariant[];
  /** У флаконов: сколько кубов чинит. */
  restoreAmount?: number;
}

export type Blueprint = CharacterBlueprint | ItemBlueprint | VariantBlueprint;

/** AbilityBaseModel. Кулдаун — в своих ходах. */
export interface Ability {
  type: AbilityType;
  cooldown: number;
  staminaCost: number;
  manaCost: number;
  range: number;
  /** Урон удара на 1-м уровне, без разброса (до скейлинга характеристикой и уровнем). */
  damage: number;
  /** Ударов за одно использование (кинжал — 2); стамина и кулдаун — один раз. По умолчанию 1. */
  hits?: number;
  effects: EffectId[];
}

export type EffectId = 'burn' | 'poison' | 'freeze' | 'shield';

interface ItemBase {
  id: string;
  name: string;
  description: string;
  /** Чертёж, по которому предмет крафтится. */
  blueprintId?: string;
}

/** WeaponModel / ArtifactModel */
/**
 * Схема остатка урона: carry — по фокусу атаки, precise и pierce — вглубь,
 * cleave — горизонталь, split — вертикальные ряды, sweep — горизонтальные ряды, crush — крест.
 */
export type WeaponPattern = 'carry' | 'precise' | 'cleave' | 'pierce' | 'split' | 'sweep' | 'crush';

/**
 * Свойства уровня оружия (этап 8) — поверх схемы удара; ур. 3 содержит и свойства ур. 2.
 * armorIgnore — доля брони, которая не действует (1 — вся); critMultiplier — множитель крита;
 * depth — глубина цепочки за целью, radius — размах по плоскости цели, behind — число рядов за целью;
 * stun — шанс оглушить (марбл-бэг): противник пропускает ход;
 * extraShare — доля урона в клетки от свойств уровня (по умолчанию weaponLevels.extraShare); hits — ударов за ход;
 * damageMultiplier — множитель урона удара; staminaCost — расход выносливости за применение.
 */
export interface WeaponPerk {
  armorIgnore?: number;
  critMultiplier?: number;
  depth?: number | 'all';
  radius?: number;
  extraShare?: number;
  hits?: number;
  damageMultiplier?: number;
  staminaCost?: number;
  behind?: number;
  stun?: number;
}

export interface EquipmentItem extends ItemBase {
  kind: 'weapon' | 'artifact';
  slot: 'Hand' | 'Artifact';
  /** Схема удара (оружие); нет — carry. */
  pattern?: WeaponPattern;
  scalingStat: Stat;
  minStatRequired: number;
  itemLevel: number;
  gemSlots: number;
  /** Камни, вставленные в этот экземпляр (id предметов-камней); их эффекты уже в ability.effects. */
  gems?: string[];
  ability: Ability;
  artifact?: ArtifactEffect;
}

/** GemModel */
export interface GemItem extends ItemBase {
  kind: 'gem';
  effects: EffectId[];
  /** Цвет камня (перекрашиваемых блоков чертежа). */
  tint: string;
}

/** Rucksack / Pouch */
export interface BagItem extends ItemBase {
  kind: 'bag';
  slot: 'Rucksack' | 'Pouch';
  capacity: number;
  unused: boolean;
}

/** Зелье восстановления: чинит разбитые блоки своей характеристики. */
export interface PotionItem extends ItemBase {
  kind: 'potion';
  restoreStat: Stat;
  restoreAmount: number;
  maxStack: number;
  /** Цвет жидкости = цвет куба характеристики. */
  tint: string;
}

/** Ресурсы лежат стопками. */
export interface ResourceItem extends ItemBase {
  kind: 'resource';
  /** Какой значок рисовать (у ресурсов нет чертежа). */
  icon: 'cube' | 'whetstone' | 'parchment' | 'jeweler' | 'alchemist' | 'leatherworker';
  cubeType?: CubeType;
  opacity?: number;
  tint: string;
  maxStack: number;
}

export type Item = EquipmentItem | GemItem | BagItem | PotionItem | ResourceItem;
export type ItemKind = Item['kind'];

export interface EffectDef {
  kind: 'Burn' | 'Poison' | 'Freeze' | 'Shield';
  name: string;
  damageType?: 'Fire' | 'Poison' | 'Ice';
  duration: number;
  interval?: number;
  damagePerTick?: number;
  statMultiplier?: number;
  durabilityCap?: number;
  damageOnExpire?: number;
  maxStacks?: number;
}

export interface StartConfig {
  cubes: number;
  unlockAllBlueprints: boolean;
  /** Чертежи, открытые с начала игры (если не unlockAllBlueprints); остальные открываются пергаментом. */
  blueprints?: string[];
  inventory: Array<{ itemId: string; count: number }>;
  /**
   * Новый игрок получает все предметы игры, каждого — полную стопку (пока идёт разработка); для предметов из
   * `allItemsCounts` — указанное там количество. Кубы — отдельно, `cubes`. Без allItems — набор из `inventory`.
   */
  allItems?: boolean;
  allItemsCounts?: Record<string, number>;
}

/** Настройки боя (config/combat.json). */
export interface CombatConfig {
  /** Прочность куба в бою (как в клиенте — 10; остаток урона уходит в следующий куб раскопки). */
  blockDurability: number;
  /** Предметы вне ротации (0.0.73): боты их не получают, чертежей в списке нет; собранные — работают. */
  outOfRotation?: string[];
  /** Чертежи, которых нет в списке «Чертежи» и которые нельзя собрать (камни — только из наград серии). */
  hiddenBlueprints?: string[];
  /** Шариков в марбл-бэге (крит, уворот, распространение горения): шанс 10% → 1 из bagSize. */
  bagSize: number;
  /**
   * Раскладка характеристик слоями спереди назад: autoBuild — порядок по умолчанию; bots — варианты для ботов
   * (бот берёт один). Характеристики, которых нет в списке, — в глубину, в порядке STATS.
   */
  layout: { autoBuild: Stat[]; bots: Stat[][] };
  /** Уровни оружия (этап 8): максимум, цена в точильных камнях (до ур. 2, до ур. 3) и свойства уровней по предметам. */
  /** extraShare — какую долю от доли клетки ур. 1 получает клетка, добавленная свойством уровня (0.0.76). */
  weaponLevels: { max: number; cost: number[]; extraShare: number; perks: Record<string, WeaponPerk[]> };
  /** Ячейки камней в оружии: максимум и предмет, который тратится на одну ячейку (ювелирный набор). */
  gemCells: { max: number; itemId: string };
  /** Встроенные зелья и рюкзак персонажа: один набор тратится на следующий уровень. */
  /** Реген выносливости за ход: regenBase + regenShare × максимум (1 — вся восстанавливается каждый ход, 0.0.70). */
  stamina: { regenBase: number; regenShare: number };
  /** Параметры схем удара. */
  patterns: { precise: { armorIgnore: number }; pierce: { depth: number; bypass: number } };
  /** Пороги характеристик: разбито больше share кубов характеристики — её функция отключается до конца боя. */
  statThresholds: StatThresholdConfig;
}

/**
 * Что отключается при пороге: Ловкость — уворот, Удача — крит, Интеллект — артефакты,
 * Выносливость — реген стамины падает до staminaRegen, Сила — урон силового оружия ×strengthWeaponMultiplier.
 */
export interface StatThresholdConfig {
  /** Доля разбитых кубов характеристики, после которой (строго больше) характеристика отключается. */
  share: number;
  /** Характеристики, у которых есть порог. */
  stats: Stat[];
  strengthWeaponMultiplier: number;
  staminaRegen: number;
}

/** Настройки генерации ботов арены (config/opponents.json). */
export interface OpponentsConfig {
  /** Выдавать ботам платные артефакты и кубы Интеллекта для них. */
  allowMana?: boolean;
  /** Уровень оружия бота = уровень оружия игрока минус 0…это значение (никогда не выше, чем у игрока). */
  weaponLevelSpread: number;
  minWeaponLevel: number;
  maxWeaponLevel: number;
  /** Уровни оружия, на которых открываются слоты камней (1, 2, 3 слота). */
  /** Шанс занять каждый слот артефакта. */
  artifactChance: number;
  /** Максимум артефактов у одного бота. */
  maxArtifacts: number;
  /** Доля кубов [min, max]: main — характеристика оружия (Сила или Ловкость), остальное — по имени характеристики. */
  statShares: { main: [number, number] } & Partial<Record<Stat, [number, number]>>;
  /** Шанс заполнить встроенный рюкзак бота запасным оружием. */
  rucksackChance: number;
  /** Сколько ячеек рюкзака проверяется на запасное оружие [min, max], в пределах вместимости. */
  bagItems: [number, number];
  /** Шанс положить запасное оружие в каждую проверяемую ячейку. */
  spareWeaponChance: number;
}

export const SERIES_LENGTHS = [1, 3, 5] as const;
export type SeriesLength = typeof SERIES_LENGTHS[number];

/** Серия арены (config/arena.json). */
export interface ArenaConfig {
  /** Длина новой серии по умолчанию. */
  defaultSeriesLength: SeriesLength;
  /** Повторов проигранного боя на всю серию; кончились — поражение (по loss могут пропасть оружие и содержимое рюкзака). */
  retries: number;
  /**
   * Что происходит при поражении в серии: keep — всё остаётся у бойца, drop — пропадают оружие в руках и
   * содержимое рюкзака. Сам встроенный рюкзак и его уровень остаются.
   */
  loss?: { bots: 'keep' | 'drop'; players: 'keep' | 'drop' };
  /** Награда защитнику, отбившему нападение игрока: кубы и один вариант из reward.drops. */
  defenseReward?: { cubes: number };
  reward: {
    byLength: Record<SeriesLength, { cubes: number; dropRolls: number }>;
    /** Варианты для каждого броска по весу: предмет и количество [min, max]. */
    drops: Array<{ itemId: string; count: [number, number]; weight: number }>;
  };
}
