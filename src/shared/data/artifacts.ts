import { CUBES } from './cubes';
import type { CubeType, ArtifactEffect, ArtifactSettings, BlockGeometry, EquipmentItem, ItemBlueprint, Vec3 } from './types';

export const ARTIFACT_MANA_COST: Record<ArtifactSettings['trigger'], number> = { first: 5, half: 3, all: 1 };
const ARTIFACT_CHARGES = [2] as const;
const RUNE_CHARGES = [4] as const;
export const ARTIFACT_TARGET_LIMITS = [3] as const;
export const ARTIFACT_RADII = [1] as const;
export const MAX_ARTIFACT_LEVEL = 1;
const levelIndex = (level: number) => Math.min(MAX_ARTIFACT_LEVEL, Math.max(1, level)) - 1;
export const artifactTargetLimit = (level: number) => ARTIFACT_TARGET_LIMITS[levelIndex(level)] ?? ARTIFACT_TARGET_LIMITS[0];
export const artifactRadius = (level: number) => ARTIFACT_RADII[levelIndex(level)] ?? ARTIFACT_RADII[0];
export function artifactCharges(kind: ArtifactEffect['kind'], level: number): number {
  if (kind === 'inflict') return 0;
  const charges = kind === 'damageBoost' ? RUNE_CHARGES : ARTIFACT_CHARGES;
  return charges[levelIndex(level)] ?? charges[0];
}

interface ArtifactModel {
  id: string;
  blueprintId: string;
  name: string;
  description: string;
  effect: ArtifactEffect;
  rows: string[];
}

function model(rows: string[]): BlockGeometry[] {
  const center = Math.floor(rows[0].length / 2);
  const top = Math.max(2, rows.length - 3);
  return rows.flatMap((row, y) => [...row].flatMap((cell, x) => {
    if (cell === '.') return [];
    const rot: Vec3 = cell === '/' ? [0, 0, 180] : [0, 0, 0];
    return [{ shape: cell === '/' || cell === '\\' ? 'triangle' : 'cube', pos: [x - center, top - y, 0], rot }];
  }));
}

const artifacts: ArtifactModel[] = [
  {
    id: 'reflectionArtifact', blueprintId: 'bp-reflection', name: 'Зеркало отражения',
    description: 'Защищает все свои кубы и перенаправляет противнику долю входящего урона до ограничения прочностью куба. Активные Зеркала отбивают урон друг другу, расходуя заряд за каждый отскок.',
    effect: { kind: 'reflect', fraction: 0.5 },
    rows: ['.g.', 'gsg', 'gtg', '.g.'],
  },
  {
    id: 'lifestealArtifact', blueprintId: 'bp-lifesteal', name: 'Сердце вампира',
    description: 'Восстанавливает прочность своих кубов при любом попадании по противнику. Лечение считается от урона атаки до ограничения прочностью цели. Избыток восстанавливает разбитые кубы.',
    effect: { kind: 'lifesteal', fraction: 0.8 },
    rows: ['r.r', 'rpr', '.r.'],
  },
  {
    id: 'doubleDamageArtifact', blueprintId: 'bp-double-damage', name: 'Руна сокрушения',
    description: 'Усиливает урон оружия по всем типам кубов противника. Каждое усиленное попадание расходует один заряд.',
    effect: { kind: 'damageBoost', multiplier: 4 },
    rows: ['../', '.yp', '/p.', 'y..'],
  },
  {
    id: 'poisonArtifact', blueprintId: 'bp-poison-artifact', name: 'Фиал яда',
    description: 'Отравляет живые кубы противника в дальней зоне вне текущих целей оружия.',
    effect: { kind: 'inflict', element: 'poison' },
    rows: ['.k.', '.l.', 'lpl', 'gpg', '.g.'],
  },
  {
    id: 'burnArtifact', blueprintId: 'bp-burn-artifact', name: 'Факел пламени',
    description: 'Поджигает живые кубы противника в дальней зоне вне текущих целей оружия.',
    effect: { kind: 'inflict', element: 'burn' },
    rows: ['..h', 'fhh', '.ff', '.b.', '.b.'],
  },
  {
    id: 'freezeArtifact', blueprintId: 'bp-freeze-artifact', name: 'Кристалл мороза',
    description: 'Замораживает живые кубы противника в дальней зоне вне текущих целей оружия.',
    effect: { kind: 'inflict', element: 'freeze' },
    rows: ['../', '.ic', '.cs', 'bcb', '.b.'],
  },
];

export const ARTIFACT_ITEMS: EquipmentItem[] = artifacts.map(({ id, blueprintId, name, description, effect }) => ({
  id, blueprintId, name, description, kind: 'artifact', slot: 'Artifact',
  scalingStat: 'Intelligence', minStatRequired: 0, itemLevel: 1, gemSlots: 0,
  artifact: effect,
  ability: { type: 'ApplyEffect', cooldown: 0, staminaCost: 0, manaCost: ARTIFACT_MANA_COST.first, range: 0, damage: 0, effects: [] },
}));

const materials: Record<string, [CubeType, readonly number[]]> = {
  reflectionArtifact: ['Armor', [2, 4, 5, 6]],
  lifestealArtifact: ['Strength', [2, 3, 4]],
  doubleDamageArtifact: ['Dexterity', [0, 1, 5]],
  poisonArtifact: ['poison', [3, 5, 6, 7, 8]],
  burnArtifact: ['fire', [0, 1, 2, 3]],
  freezeArtifact: ['ice', [0, 1, 2, 4, 6]],
};

export const ARTIFACT_BLUEPRINTS: ItemBlueprint[] = artifacts.map(({ id, blueprintId, name, rows }) => {
  const [material, cells] = materials[id];
  const blocks = model(rows).map((block, index) => {
    const cubeMaterial = cells.includes(index) ? material : 'magic';
    const { tint, opacity } = CUBES[cubeMaterial];
    return { ...block, color: tint, opacity, cubeMaterial };
  });
  return { id: blueprintId, kind: 'artifact', name, itemId: id, blocks, modelScale: 0.6 };
});
