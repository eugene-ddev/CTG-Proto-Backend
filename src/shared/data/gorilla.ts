import type { BlockGeometry, CharacterBlueprint, Vec3 } from './types';

const fur = '#38383b';
const ivory = '#f5f3eb';
const muzzle = '#ed3a30';

const cube = (pos: Vec3, rot: Vec3, color = fur): BlockGeometry => ({ shape: 'cube', pos, rot, color });
const segment = (pos: Vec3, rot: Vec3, color = fur): BlockGeometry => ({ shape: 'triangle', pos, rot, color });

// Перед модели — +Z. Детали идут в порядке сборки, шип каждой следующей детали входит в паз уже установленной.
export const GORILLA_BLOCKS: BlockGeometry[] = [
  cube([0, 1, 0], [0, 0, 180], ivory),
  cube([0, 2, 0], [0, 0, 180]),
  cube([0, 2, -1], [90, 0, 0]),
  cube([0, 1, -1], [0, 0, 0], ivory),
  segment([0, 2, -2], [-90, 0, 180]),
  segment([0, 1, -2], [0, 180, 0], ivory),
  ...[-1, 1].flatMap((x) => [
    cube([x, 2, 0], [0, 0, 90 * x]),
    segment([x, 1, 0], [0, 90 * x, 0], ivory),
    cube([x, 2, -1], [90, 0, 0]),
    segment([x, 1, -1], [0, 0, 0]),
    cube([x, 1, -2], [90, 0, 0]),
    cube([x, 0, -2], [0, 0, 0], ivory),
    segment([x, 2, -2], [180, 0, 0]),
    cube([x, 2, 1], [-90, 0, 0]),
    segment([2 * x, 2, 1], [-90, 0, 90 * x]),
    cube([2 * x, 1, 1], [0, 0, 0]),
    cube([2 * x, 0, 1], [0, 0, 0], ivory),
    segment([x, 1, 1], [0, 90 * x, 0], ivory),
    segment([x, 3, 1], [0, 90 * x, 180]),
    segment([x, 3, 0], [0, 90 * x, 180]),
  ]),
  cube([0, 2, 1], [-90, 0, 0]),
  cube([0, 1, 1], [0, 0, 0], ivory),
  cube([0, 3, 1], [0, 0, 180]),
  cube([0, 3, 2], [-90, 0, 0], muzzle),
  cube([0, 3, 0], [0, 0, 180]),
  segment([0, 3, -1], [-90, 0, 180]),
  segment([0, 4, 2], [0, 0, 180]),
  segment([0, 4, 1], [180, 0, 0]),
];

export const GORILLA_BLUEPRINT: CharacterBlueprint = {
  id: 'bp-gorilla',
  kind: 'character',
  name: 'Горилла',
  category: 3,
  statsPoints: 40,
  baseStats: { Armor: 0, Strength: 5, Dexterity: 5, Intelligence: 0, Stamina: 5, Luck: 0 },
  slots: [
    { type: 'Hand', pos: [-2.85, 1.15, 1.2], isLeftHand: true, scale: 0.8 },
    { type: 'Hand', pos: [2.85, 1.15, 1.2], isLeftHand: false, scale: 0.8 },
    { type: 'Artifact', pos: [0, 4.1, 0], isLeftHand: false, scale: 0.8 },
    { type: 'Artifact', pos: [0, 3.65, -1.25], isLeftHand: false, scale: 0.8 },
    { type: 'Artifact', pos: [0, 3, -2.35], isLeftHand: false, scale: 0.8 },
  ],
  blocks: GORILLA_BLOCKS.map(({ color: _color, ...block }) => block),
};
