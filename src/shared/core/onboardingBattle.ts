import { getBlueprint } from '../data/catalog';
import type { ArtifactSettings, CharacterBlueprint, Stat } from '../data/types';
import type { LootEntry } from './arena';
import { normalizeTarget, type BattleEvent, type Side } from './battle';
import { layeredStats } from './layout';
import { emptyConsumables, starterRucksack, type CharacterState } from './state';

type StatLayer = [stat: Stat, count: number];

type SideEvent = Extract<BattleEvent, { side: Side }>;
/** Метка указывает сторону и тип события, остальные поля уточняют нужный удар или эффект. */
type CueEvent<E extends SideEvent = SideEvent> = E extends SideEvent
  ? Pick<E, 't' | 'side'> & Partial<Omit<E, 't' | 'side'>> : never;

interface OnboardingAttempt {
  encounter: 1 | 2 | 3;
  changesBefore: readonly ('takeFirstTrophy' | 'drinkPotion' | 'setFocus' | 'equipSword' | 'equipArtifact' | 'setTrigger')[];
  cues: readonly { turn: number; event: CueEvent }[];
}

/** Кубы заданы слоями от переднего края Варана вглубь. Слоты совпадают с порядком в чертеже. */
function waran(uid: string, name: string, layers: StatLayer[], weapon?: string, focus?: Stat): CharacterState {
  const bp = getBlueprint('bp-waran') as CharacterBlueprint;
  const stats = layeredStats(bp.blocks, Object.fromEntries(layers), layers.map(([stat]) => stat));
  return {
    uid, name, blueprintId: bp.id,
    blockStats: bp.blocks.map((_, i) => stats.get(i)!),
    brokenBlocks: [],
    equipment: bp.slots.map((_, i) => i === 0 && weapon ? { uid: uid + '-weapon', itemId: weapon, level: 1 } : null),
    target: normalizeTarget(focus ? [focus] : []),
    bag: [], rucksack: starterRucksack(uid), consumables: emptyConsumables(),
  };
}

/** Снимки и выдачи учебной PvE-серии. Каждый вызов создаёт отдельные экземпляры для нового прохождения. */
export function createOnboardingBattleV1() {
  const player = waran('onboarding-waran', 'Варан', [
    ['Armor', 4], ['Stamina', 2], ['Strength', 3], ['Luck', 1], ['Dexterity', 7], ['Intelligence', 5],
  ], 'rustySword');
  (['Armor', 'Intelligence', 'Dexterity'] as const).forEach((stat, index) => {
    player.consumables[index] = { uid: `onboarding-potion-${stat}`, itemId: `restore${stat}Vial`, count: 2 };
  });
  const first = waran('onboarding-bot-1', 'Разведчик', [
    ['Armor', 3], ['Strength', 5], ['Dexterity', 6], ['Stamina', 5], ['Intelligence', 1], ['Luck', 2],
  ]);
  first.bag = [{ uid: 'onboarding-kit', itemId: 'jewelerKit', count: 1 }];
  const second = waran('onboarding-bot-2', 'Дровосек', [
    ['Intelligence', 4], ['Luck', 4], ['Stamina', 2], ['Armor', 6], ['Strength', 6],
  ], 'rustyAxe', 'Intelligence');
  const third = waran('onboarding-bot-3', 'Хранитель руны', [
    ['Luck', 3], ['Armor', 4], ['Stamina', 1], ['Strength', 3], ['Dexterity', 6], ['Intelligence', 5],
  ], 'rustyAxe', 'Strength');
  third.equipment[2] = { uid: 'onboarding-rune', itemId: 'doubleDamageArtifact', level: 1 };
  third.artifactSettings = { 2: { stat: 'Luck', trigger: 'first' } };

  return {
    version: 1 as const,
    player,
    encounters: [
      { seed: 17, opponent: first },
      { seed: 18869, opponent: second },
      { seed: 2897, opponent: third },
    ] as const,
    attempts: [
      { encounter: 1, changesBefore: [], cues: [
        { turn: 1, event: { t: 'attack', side: 'player', slot: 0 } },
      ] },
      { encounter: 2, changesBefore: ['takeFirstTrophy', 'drinkPotion'], cues: [
        { turn: 30, event: { t: 'attack', side: 'enemy', slot: 0, outcome: 'hit' } },
      ] },
      { encounter: 2, changesBefore: ['setFocus'], cues: [
        { turn: 29, event: { t: 'disable', side: 'enemy', stat: 'Strength' } },
      ] },
      { encounter: 3, changesBefore: ['drinkPotion'], cues: [
        { turn: 1, event: { t: 'artifact', side: 'enemy', slot: 2 } },
        { turn: 2, event: { t: 'damage', side: 'player', source: 'attack', boost: 4 } },
      ] },
      { encounter: 3, changesBefore: ['equipSword'], cues: [
        { turn: 1, event: { t: 'attack', side: 'player', slot: 0 } },
        { turn: 1, event: { t: 'effect', side: 'enemy', effect: 'burn' } },
      ] },
      { encounter: 3, changesBefore: ['equipArtifact', 'setTrigger'], cues: [
        { turn: 2, event: { t: 'artifact', side: 'player', slot: 2 } },
        { turn: 2, event: { t: 'effect', side: 'enemy', effect: 'poison', source: 'artifact' } },
      ] },
    ] as const satisfies readonly OnboardingAttempt[],
    // После победы сохраняются оставшиеся зелья и содержимое рюкзака.
    healAfterFirst: ['Armor'] satisfies Stat[],
    healAfterSecond: ['Intelligence', 'Dexterity'] satisfies Stat[],
    focusStat: 'Strength' as const,
    swordSlot: 0,
    artifactSlot: 2,
    swordGrant: { itemId: 'rustySword', count: 1, level: 1, cells: 1, gems: ['fireGem'] } satisfies LootEntry,
    artifactGrant: { itemId: 'poisonArtifact', count: 1, level: 1 } satisfies LootEntry,
    artifactSettings: { stat: 'Dexterity', trigger: 'half' } satisfies ArtifactSettings,
    firstTrophy: 'jewelerKit',
    finalTrophy: 'doubleDamageArtifact',
  };
}
