import { STATS, type CubeType, type ResourceItem, type Stat } from './types';

const appearance: Record<CubeType, readonly [string, string, number?]> = {
  Armor: ['брони', '#3a3a3a'],
  Strength: ['силы', '#d01c1c'],
  Dexterity: ['ловкости', '#f2c014'],
  Intelligence: ['интеллекта', '#1e74d0'],
  Stamina: ['выносливости', '#22d022'],
  Luck: ['удачи', '#f07818'],
  leather: ['кожи', '#70412a'],
  copper: ['меди', '#c99024'],
  glass: ['стекла', '#ffffff', 0.7],
  steel: ['стали', '#f2f2f2'],
  wood: ['дерева', '#a76231'],
  gold: ['золота', '#f8d65b'],
  fire: ['огня', '#ff781f', 0.7],
  poison: ['яда', '#8ddd36', 0.7],
  ice: ['льда', '#b0eaff', 0.7],
  magic: ['магии', '#4868ff', 0.7],
};

export type CubeAmounts = Partial<Record<CubeType, number>>;
export const CUBE_TYPES = Object.keys(appearance) as CubeType[];
export const cubeItemId = (type: CubeType) => `cube-${type}`;

export function essenceCube(effect?: string) {
  switch (effect) {
    case 'burn': return 'fire';
    case 'freeze': return 'ice';
    case 'poison': return 'poison';
    default: return undefined;
  }
}

export const CUBES = Object.fromEntries(CUBE_TYPES.map((cubeType) => {
  const [label, tint, opacity] = appearance[cubeType];
  return [cubeType, {
    id: cubeItemId(cubeType), kind: 'resource', name: `Куб ${label}`, icon: 'cube', cubeType, tint, opacity, maxStack: 500,
    description: STATS.includes(cubeType as Stat) ? 'Используется в сборке. Разбитые кубы врага можно забрать после победы.' : 'Используется в сборке. Выпадает за завершённую серию арены.',
  }];
})) as Record<CubeType, ResourceItem>;

export const START_CUBES: CubeAmounts = {
  Armor: 100, Strength: 100, Dexterity: 100, Intelligence: 100, Stamina: 100, Luck: 100,
  steel: 130, wood: 110, glass: 90, leather: 55, copper: 15,
};
export const REWARD_CUBE_WEIGHTS: Record<CubeType, number> = {
  Armor: 11, Strength: 11, Dexterity: 11, Intelligence: 11, Stamina: 11, Luck: 11,
  leather: 4, copper: 4, glass: 4, steel: 4, wood: 4,
  gold: 3, fire: 3, poison: 3, ice: 3, magic: 2,
};

export function cubeEntries(amounts: CubeAmounts): Array<[CubeType, number]> {
  return CUBE_TYPES.flatMap((type) => amounts[type] ? [[type, amounts[type]!]] : []);
}

export function countCubes(types: Iterable<CubeType>): CubeAmounts {
  const counts: CubeAmounts = {};
  for (const type of types) counts[type] = (counts[type] ?? 0) + 1;
  return counts;
}

export function scaleCubes(amounts: CubeAmounts, factor: number): CubeAmounts {
  const exact = cubeEntries(amounts).map(([type, count]) => ({ type, value: count * factor }));
  const total = Math.floor(exact.reduce((sum, e) => sum + e.value, 0) + 1e-9);
  exact.sort((a, b) => (b.value % 1) - (a.value % 1));
  const remainder = total - exact.reduce((sum, e) => sum + Math.floor(e.value), 0);
  return Object.fromEntries(exact.map(({ type, value }, i) => [type, Math.floor(value) + (i < remainder ? 1 : 0)]));
}

export const splitLegacyCubes = (count: number) => scaleCubes(START_CUBES, count / 1000);

export function cubeStacks(amounts: CubeAmounts): Array<{ itemId: string; count: number }> {
  return cubeEntries(amounts).map(([type, count]) => ({ itemId: cubeItemId(type), count }));
}

export const cubeList = (amounts: CubeAmounts) =>
  cubeEntries(amounts).map(([type, count]) => `${CUBES[type].name} ×${count}`).join(', ');
