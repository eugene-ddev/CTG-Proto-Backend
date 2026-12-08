import type { ArtifactEffect, ArtifactSettings, BlockGeometry, EquipmentItem, ItemBlueprint, Vec3 } from './types';

export const ARTIFACT_MANA_COST: Record<ArtifactSettings['trigger'], number> = { first: 5, half: 3, all: 1 };
const ARTIFACT_CHARGES = [2, 4, 6] as const;
const RUNE_CHARGES = [4, 6, 8] as const;
export const ARTIFACT_TARGET_LIMITS = [3, 8, 16] as const;
export const ARTIFACT_RADII = [1, 2, 3] as const;
export const MAX_ARTIFACT_LEVEL = ARTIFACT_TARGET_LIMITS.length;
export const ARTIFACT_UPGRADE_RESOURCE = 'jewelerKit';
export const ARTIFACT_UPGRADE_COSTS = [2, 3] as const;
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
  levels: [string[], string[], string[]];
  palette: Record<string, string>;
}

function model(rows: string[], palette: Record<string, string>): BlockGeometry[] {
  const center = Math.floor(rows[0].length / 2);
  const top = Math.max(2, rows.length - 3);
  return rows.flatMap((row, y) => [...row].flatMap((cell, x) => {
    if (cell === '.') return [];
    const rot: Vec3 = cell === '/' ? [0, 0, 180] : [0, 0, 0];
    return [{ shape: cell === '/' || cell === '\\' ? 'triangle' : 'cube', pos: [x - center, top - y, 0], rot, color: palette[cell] }];
  }));
}

const artifacts: ArtifactModel[] = [
  {
    id: 'reflectionArtifact', blueprintId: 'bp-reflection', name: 'Зеркало отражения',
    description: 'Защищает все свои кубы и перенаправляет противнику долю входящего урона до ограничения прочностью куба. Активные Зеркала отбивают урон друг другу, расходуя заряд за каждый отскок.',
    effect: { kind: 'reflect', fraction: 0.5 },
    levels: [['.g.', 'gsg', 'gtg', '.g.'], ['..g..', '.gsg.', 'gsssg', 'gstsg', '.gsg.', '..g..'], ['..d..', '.gdg.', 'gsssg', 'gtdtg', 'gsssg', '.gdg.', '..g..']],
    palette: { g: '#c49f52', s: '#cae5ed', t: '#85aebe', d: '#fae7a0' },
  },
  {
    id: 'lifestealArtifact', blueprintId: 'bp-lifesteal', name: 'Сердце вампира',
    description: 'Восстанавливает прочность своих кубов при любом попадании по противнику. Лечение считается от урона атаки до ограничения прочностью цели. Избыток восстанавливает разбитые кубы.',
    effect: { kind: 'lifesteal', fraction: 0.8 },
    levels: [['r.r', 'rpr', '.r.'], ['.r.r.', 'rprpr', 'rpppr', '.rpr.', '..r..'], ['g...g', 'grprg', 'rpwpr', 'rwpwr', '.rpr.', '..g..']],
    palette: { r: '#b72c55', p: '#f67885', w: '#ffd4d7', g: '#eac46c' },
  },
  {
    id: 'doubleDamageArtifact', blueprintId: 'bp-double-damage', name: 'Руна сокрушения',
    description: 'Усиливает урон оружия по всем типам кубов противника. Каждое усиленное попадание расходует один заряд.',
    effect: { kind: 'damageBoost', multiplier: 4 },
    levels: [['../', '.yp', '/p.', 'y..'], ['..//.', '..yy.', '.yp..', './p..', '.yy..', 'yy...'], ['...g/', '..gg.', '.gy..', '.ggg.', '..gp.', '.gg..', '/g...']],
    palette: { '/': '#f7dc75', y: '#edb52e', p: '#dc7830', g: '#fff1a7' },
  },
  {
    id: 'poisonArtifact', blueprintId: 'bp-poison-artifact', name: 'Фиал яда',
    description: 'Отравляет живые кубы противника в дальней зоне вне текущих целей оружия.',
    effect: { kind: 'inflict', element: 'poison' },
    levels: [['.k.', '.l.', 'lpl', 'gpg', '.g.'], ['..k..', '..l..', '.lll.', 'lpppl', 'gpppg', '.ggg.'], ['..d..', '..k..', '.ldl.', 'lpdpl', 'gdpdg', 'gpppg', '.ddd.']],
    palette: { k: '#8e693d', l: '#9cdbad', p: '#9ade34', g: '#477d42', d: '#eac46c' },
  },
  {
    id: 'burnArtifact', blueprintId: 'bp-burn-artifact', name: 'Факел пламени',
    description: 'Поджигает живые кубы противника в дальней зоне вне текущих целей оружия.',
    effect: { kind: 'inflict', element: 'burn' },
    levels: [['..h', 'fhh', '.ff', '.b.', '.b.'], ['...h.', '..hfh', '.ffh.', '.fff.', '..b..', '..b..'], ['..h..', '.hwh.', 'hwwfh', '.fff.', '.dfd.', '..b..', '..d..']],
    palette: { h: '#ffd65c', f: '#e95222', b: '#75401f', w: '#fff1bf', d: '#cb9c44' },
  },
  {
    id: 'freezeArtifact', blueprintId: 'bp-freeze-artifact', name: 'Кристалл мороза',
    description: 'Замораживает живые кубы противника в дальней зоне вне текущих целей оружия.',
    effect: { kind: 'inflict', element: 'freeze' },
    levels: [['../', '.ic', '.cs', 'bcb', '.b.'], ['..i/.', '.cic.', 'ccscc', '.csb.', '..b..'], ['..i..', '.cic.', 'cisic', 'icsci', '.bcb.', '..d..']],
    palette: { '/': '#e1f9ff', i: '#a7eaff', c: '#76d2f6', s: '#daffff', b: '#3f89c6', d: '#f2d58b' },
  },
];

export const ARTIFACT_ITEMS: EquipmentItem[] = artifacts.map(({ id, blueprintId, name, description, effect }) => ({
  id, blueprintId, name, description, kind: 'artifact', slot: 'Artifact',
  scalingStat: 'Intelligence', minStatRequired: 0, itemLevel: 1, gemSlots: 0,
  artifact: effect,
  ability: { type: 'ApplyEffect', cooldown: 0, staminaCost: 0, manaCost: ARTIFACT_MANA_COST.first, range: 0, damage: 0, effects: [] },
}));

export const ARTIFACT_BLUEPRINTS: ItemBlueprint[] = artifacts.map(({ id, blueprintId, name, levels: [base, ...upgrades], palette }) => ({
  id: blueprintId, kind: 'artifact', name, itemId: id, blocks: model(base, palette), levelBlocks: upgrades.map((rows) => model(rows, palette)), modelScale: 0.6,
}));
