import { getBlueprint, hasItem, maxStackOf } from '../data/catalog';
import type { CharacterBlueprint } from '../data/types';
import { takeLoot } from './arena';
import { normalizeTarget } from './battle';
import { layeredStats } from './layout';
import { addItem, emptyConsumables, starterRucksack, uid, type CharacterState, type PlayerState } from './state';

export const STARTER_BLUEPRINT = 'bp-waran';

export function starterFighter(charUid = 'starter-preview', weaponUids: readonly string[] = ['starter-preview-sword', 'starter-preview-dagger']): CharacterState {
  const bp = getBlueprint(STARTER_BLUEPRINT) as CharacterBlueprint;
  const stats = layeredStats(bp.blocks, { Armor: 4, Stamina: 2, Strength: 3, Luck: 1, Dexterity: 7, Intelligence: 5 },
    ['Armor', 'Stamina', 'Luck', 'Strength', 'Dexterity', 'Intelligence']);
  const weapons = ['rustySword', 'rustyDagger'];
  return {
    uid: charUid, name: bp.name, blueprintId: bp.id,
    blockStats: bp.blocks.map((_, i) => stats.get(i)!),
    brokenBlocks: [],
    equipment: bp.slots.map((_, i) => weapons[i] ? { uid: weaponUids[i], itemId: weapons[i], level: 1 } : null),
    target: normalizeTarget(),
    bag: [], rucksack: starterRucksack(charUid), consumables: emptyConsumables(),
  };
}

export function retireTutorial(state: PlayerState): PlayerState {
  if (!state.onboarding) return state;
  const { onboarding, ...game } = state;
  const lesson = onboarding.session;
  if (onboarding.modules.battle === 'pending' && !game.characters.length && !game.arenaRun && !game.loot) {
    return { ...game, firstEntry: 'welcome' };
  }
  if (!lesson || !game.characters.some(c => c.uid === lesson.charUid)) return game;
  let next = game;
  for (const entry of lesson.loot?.entries ?? []) {
    if (!hasItem(entry.itemId)) continue;
    const stored = takeLoot(next, lesson.charUid, entry);
    if (stored) next = stored.state;
    const left = stored?.left ?? entry.count;
    if (!left) continue;
    if (entry.level === undefined && entry.cells === undefined && !entry.gems?.length) {
      next = addItem(next, entry.itemId, left, maxStackOf(entry.itemId));
    } else {
      next = { ...next, inventory: [...next.inventory, { ...entry, count: left, uid: `i${next.nextUid}` }], nextUid: next.nextUid + 1 };
    }
  }
  return next;
}

export function acknowledgeWelcome(state: PlayerState): PlayerState | null {
  return state.firstEntry === 'welcome' ? { ...state, firstEntry: 'starter' } : null;
}

export function chooseStarter(state: PlayerState, take: boolean): PlayerState | null {
  if (state.firstEntry !== 'starter' || state.characters.length || state.arenaRun || state.loot) return null;
  const { firstEntry: _choice, ...game } = state;
  if (!take) return game;
  const [charUid, withCharId] = uid(game, 'c');
  const [swordUid, withSwordId] = uid(withCharId, 'i');
  const [daggerUid, next] = uid(withSwordId, 'i');
  return { ...next, characters: [starterFighter(charUid, [swordUid, daggerUid])], lastArenaCharacterId: charUid };
}
