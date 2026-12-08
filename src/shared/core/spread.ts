// Общая схема для боя, подсказок и отчёта симулятора.
import { COMBAT } from '../data/catalog';
import type { Vec3, WeaponPattern, WeaponPerk } from '../data/types';

export interface SpreadCell {
  /** Смещение от цели: X — вбок, Y — вверх, отрицательный Z — вглубь. */
  d: Vec3;
  kind: 'chain' | 'share' | 'next';
  extra?: true;
}

export const bypassFor = (pattern: WeaponPattern) => pattern === 'pierce' ? COMBAT.patterns.pierce.bypass : 0;

export function chainDepth(pattern: WeaponPattern, perk: WeaponPerk): number {
  if (pattern !== 'precise' && pattern !== 'pierce') return 0;
  const depth = perk.depth ?? (pattern === 'precise' ? 'all' : COMBAT.patterns.pierce.depth);
  return depth === 'all' ? Infinity : depth;
}

const share = (x: number, y: number, z: number, extra = false): SpreadCell =>
  ({ d: [x, y, z], kind: 'share', ...(extra ? { extra: true } : {}) });

export function spreadCells(pattern: WeaponPattern, perk: WeaponPerk = {}): SpreadCell[] {
  switch (pattern) {
    case 'precise':
    case 'pierce': {
      const depth = chainDepth(pattern, perk);
      return Array.from({ length: depth === Infinity ? 3 : depth }, (_, i) => ({ d: [0, 0, -i - 1], kind: 'chain' }));
    }
    case 'carry':
      return [{ d: [0, 0, -1], kind: 'next' }];
    case 'split':
    case 'sweep': {
      const horizontal = pattern === 'sweep';
      const cell = (offset: number, z: number) => share(horizontal ? offset : 0, horizontal ? 0 : offset, z, z < 0);
      const out = [cell(-1, 0), cell(1, 0)];
      for (let z = 1; z <= (perk.behind ?? 0); z++) out.push(cell(-1, -z), cell(0, -z), cell(1, -z));
      return out;
    }
    case 'cleave':
    case 'crush': {
      const out: SpreadCell[] = [];
      for (let offset = 1; offset <= (perk.radius ?? 1); offset++) {
        const extra = offset > 1;
        out.push(share(-offset, 0, 0, extra), share(offset, 0, 0, extra));
        if (pattern === 'crush') out.push(share(0, -offset, 0, extra), share(0, offset, 0, extra));
      }
      if (pattern === 'crush' && perk.behind) out.push(share(0, 0, -1, true));
      return out;
    }
  }
}
