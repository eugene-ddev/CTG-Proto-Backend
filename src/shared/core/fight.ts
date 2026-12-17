// Бой серии по данным из состояния — одинаково считается в браузере (показ) и на сервере (итог).
// Противник и зерно боя лежат в arenaRun (их выбирает сервер), боец — в characters; от игрока в бой попадает
// только ход сдачи. Итог боя, включая артефакты, даёт серверный пересчёт.
import { OPPONENTS, getBlueprint, hasItem } from '../data/catalog';
import type { CharacterBlueprint, EquipmentItem } from '../data/types';
import { enemyLoot, finishFight, normalizeSnapshot, opponentDraws, type FighterSnapshot, type FightOutcome, type FightResult, type LootEntry, type RivalInfo } from './arena';
import { createBattle, step, type BattleState, type FighterInput } from './battle';
import { itemOf } from './character';
import { generateOpponent, playerWeaponLevel, type Opponent } from './opponent';
import { type CharacterState, type PlayerState } from './state';

/** Ввод игрока за бой. */
export interface FightInputs {
  /** Сдался или вышел после стольких ходов; нет — бой до конца. */
  stopAfter?: number;
}

/** Боец игрока для боя. */
export function fighterInputOf(c: CharacterState): FighterInput {
  return {
    name: c.name,
    blueprintId: c.blueprintId,
    skinId: c.skinId,
    blockStats: c.blockStats,
    brokenBlocks: c.brokenBlocks,
    equipment: c.equipment.map((e) => (e && hasItem(e.itemId) ? (itemOf(e) as EquipmentItem) : null)),
    target: c.target,
    artifactSettings: c.artifactSettings,
  };
}

/** Противник-игрок из снимка его бойца: кубы целые, оружие и приоритет атаки — как у хозяина. */
export function rivalOpponent(rival: RivalInfo, seed: number): Opponent {
  return snapshotOpponent(rival.snapshot, seed, rival.name, `player:${rival.userId}`);
}

function snapshotOpponent(snapshot: FighterSnapshot, seed: number, name: string, presetId: string): Opponent {
  const snap = normalizeSnapshot(snapshot);
  const equipment = snap.equipment.map((e) => (e && hasItem(e.itemId) ? (itemOf(e) as EquipmentItem) : null));
  return {
    name,
    blueprintId: snap.blueprintId,
    skinId: snap.skinId,
    blockStats: snap.blockStats,
    brokenBlocks: [],
    equipment,
    target: snap.target,
    artifactSettings: snap.artifactSettings,
    seed,
    presetId,
    weaponLevels: equipment.map((e) => (e && 'itemLevel' in e ? e.itemLevel : null)),
    rucksack: snap.rucksack === undefined ? 'pouch' : snap.rucksack,
    bag: snap.bag.filter((e) => hasItem(e.itemId) && e.count > 0),
  };
}

export interface FightSetup {
  char: CharacterState;
  me: FighterInput;
  opp: Opponent;
}

/** Боец серии и его противник (зафиксирован в arenaRun.opp). null — серии нет или противник ещё не выбран. */
export function fightSetup(s: PlayerState): FightSetup | null {
  const run = s.arenaRun;
  const char = run && s.characters.find((c) => c.uid === run.charUid);
  if (!run || !char || !run.opp) return null;
  const me = fighterInputOf(char);
  if (run.opp.player) return { char, me, opp: rivalOpponent(run.opp.player, run.opp.seed) };
  const bot = run.opp.scriptedBot;
  if (bot) return { char, me, opp: snapshotOpponent(bot, run.opp.seed, bot.charName, 'scripted') };
  const category = (getBlueprint(char.blueprintId) as CharacterBlueprint).category;
  const opp = generateOpponent(run.opp.seed, {
    level: run.opp.level ?? playerWeaponLevel(me.equipment),
    exactLevel: !!run.opp.exact,
    legacyGemDraws: run.opp.legacyGemDraws,
    category,
    player: me,
    cfg: { ...OPPONENTS, allowMana: run.opp.allowMana ?? false },
    draws: opponentDraws(run.opp),
  });
  return { char, me, opp };
}

/** Начатый бой: зерно выдано (startFight). null — бой не начат. */
export function createRunBattle(s: PlayerState): { setup: FightSetup; battle: BattleState } | null {
  const run = s.arenaRun;
  const setup = fightSetup(s);
  if (!run || !setup || !run.inBattle || run.battleSeed === undefined) return null;
  return { setup, battle: createBattle(run.battleSeed, setup.me, setup.opp, run.firstTurn) };
}

/** Пересчитать бой до победы, поражения или хода сдачи. */
export function replayFight(s: PlayerState, inputs: FightInputs): { setup: FightSetup; battle: BattleState; result: FightResult } | null {
  const made = createRunBattle(s);
  if (!made) return null;
  const b = made.battle;
  const stop = inputs.stopAfter === undefined ? Infinity : Math.max(0, Math.floor(inputs.stopAfter));
  let steps = 0;
  while (!b.over && steps < stop) {
    step(b);
    steps++;
  }
  // сдался или вышел до конца боя — поражение с теми кубами, что разбиты к этому ходу
  const win = !!b.over && b.over.winner === 'player' && steps <= stop;
  const result: FightResult = {
    win: b.over ? win : false,
    brokenBlocks: b.player.blocks.filter((x) => !x.alive).map((x) => x.index),
    enemyBroken: b.enemy.blocks.filter((x) => !x.alive).length,
    seed: b.seed,
  };
  return { setup: made.setup, battle: b, result };
}

export interface ResolvedFight extends FightOutcome {
  result: FightResult;
  turns: number;
  playerCubes: number;
  enemyCubes: number;
  /** Лут побеждённого (при победе) — лежит в состоянии, забирается действием lootTake. */
  loot: LootEntry[];
}

/** Итог начатого боя серии: пересчёт по вводу, последствия (finishFight), лут врага — в состояние. */
export function resolveFight(s: PlayerState, inputs: FightInputs): ResolvedFight | null {
  const played = replayFight(s, inputs);
  if (!played) return null;
  const out = finishFight(s, played.result);
  if (!out) return null;
  const loot = played.result.win ? enemyLoot(played.setup.opp.equipment, played.setup.opp.bag, played.battle.enemy.blocks.filter((block) => !block.alive).map((block) => block.stat)) : [];
  const state: PlayerState = { ...out.state, loot: played.result.win ? { charUid: played.setup.char.uid, entries: loot } : null };
  return { ...out, state, result: played.result, loot, turns: played.battle.turn,
    playerCubes: played.battle.player.aliveBlocks, enemyCubes: played.battle.enemy.aliveBlocks };
}
