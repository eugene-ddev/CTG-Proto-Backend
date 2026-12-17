import { maxStackOf } from '../data/catalog';
import type { ArtifactSettings, Stat } from '../data/types';
import type { ActionCtx } from './actions';
import {
  drinkPotion, equipFromBag, lootClose, lootTake, snapshotOf, startFight, takeLoot,
  type ArenaOpponent, type ArenaRun, type LootEntry, type SeriesReward,
} from './arena';
import { bagSlots, setArtifactSettings, setCharacterTarget } from './character';
import { resolveFight } from './fight';
import { createOnboardingBattleV1 } from './onboardingBattle';
import { initializePractice, type OnboardingPractice } from './onboardingPractice';
import { addItem, uid, type CharacterState, type PlayerState } from './state';

type Module = 'battle' | 'inventory' | 'blueprints' | 'craft' | 'assembly';
type ModuleStatus = 'pending' | 'inProgress' | 'completed' | 'skipped';
type Step = 'ready' | 'fighting' | 'result' | 'loot' | 'healArmor' | 'setFocus'
  | 'healIntelligence' | 'healDexterity' | 'equipSword' | 'equipArtifact' | 'setTrigger';

interface BattleResult {
  winner: 'player' | 'enemy';
  turns: number;
  playerCubes: number;
  enemyCubes: number;
  seed: number;
  loot: LootEntry[];
  reward?: SeriesReward;
  /** Состояние на входе для повтора анимации и просмотра событий после загрузки. */
  fighter: CharacterState;
  opponent: ArenaOpponent;
}

export interface OnboardingSession {
  /** Индекс запуска в attempts сценария, начиная с нуля. */
  attempt: number;
  step: Step;
  charUid: string;
  /** До финальной победы хранится здесь. После неё единственный экземпляр бойца лежит в ростере. */
  fighter?: CharacterState;
  run: ArenaRun | null;
  loot: NonNullable<PlayerState['loot']> | null;
  /** Для сравнения в результате реванша. Сбрасывается при переходе к следующему боту. */
  previousEnemyCubes?: number;
  result?: BattleResult;
}

export interface OnboardingProfile {
  scenarioVersion: 1;
  modules: Record<Module, ModuleStatus>;
  hintsEnabled: boolean;
  seenPanels: string[];
  session?: OnboardingSession;
  practice?: OnboardingPractice;
}

export const isOnboardingBattleActive = (s: PlayerState) => !!s.onboarding?.session;
export const ONBOARDING_SKIP_KIT = ['poisonArtifact', 'doubleDamageArtifact', 'jewelerKit'] as const;

const scenario = createOnboardingBattleV1;
function opponentAt(attempt: number): ArenaOpponent {
  const v1 = scenario();
  const encounter = v1.encounters[v1.attempts[attempt].encounter - 1];
  return { seed: encounter.seed, level: 1, scriptedBot: snapshotOf(encounter.opponent) };
}

function begin(s: PlayerState): PlayerState | null {
  const p = s.onboarding;
  if (!p || p.scenarioVersion !== 1 || p.modules.battle !== 'pending' || p.session || s.arenaRun || s.loot) return null;
  const [charUid, withId] = uid(s, 'c');
  const [swordUid, next] = uid(withId, 'i');
  const fighter = scenario().player;
  fighter.uid = charUid;
  fighter.equipment[0]!.uid = swordUid;
  const run: ArenaRun = { charUid, length: 3, mode: 'bots', fight: 1, wins: 0, inBattle: false, opp: opponentAt(0) };
  return { ...next, onboarding: { ...p, modules: { ...p.modules, battle: 'inProgress' },
    session: { attempt: 0, step: 'ready', charUid, fighter, run, loot: null } } };
}

interface Transition {
  game: PlayerState;
  step: Step | 'completed';
  attempt?: number;
  result?: BattleResult;
}

/** Штатные механики получают только учебного бойца, его серию и лут. Изменения коммитятся одним действием. */
function during<A extends unknown[]>(steps: readonly Step[],
  apply: (game: PlayerState, session: OnboardingSession, ...args: A) => Transition | null) {
  return (s: PlayerState, _ctx: ActionCtx, ...args: A): PlayerState | null => {
    const p = s.onboarding;
    const session = p?.session;
    if (!p || !session || p.scenarioVersion !== 1 || !steps.includes(session.step)) return null;
    const fighter = session.fighter ?? s.characters.find(c => c.uid === session.charUid);
    if (!fighter) return null;
    const game = { ...s, characters: [fighter], arenaRun: session.run, loot: session.loot };
    const update = apply(game, session, ...args);
    if (!update) return null;
    const { arenaRun: run, loot, characters: [after], inventory, bags, nextUid } = update.game;
    // У PvE закрытие серии и начисление штатной награды происходят вместе с финальной победой.
    let roster = s.characters;
    if (!run) roster = session.fighter ? [...roster, after] : roster.map(c => c.uid === after.uid ? after : c);
    const next = { ...s, characters: roster, inventory, bags, nextUid };
    if (update.step === 'completed') {
      const { session: _closed, ...profile } = p;
      return initializePractice({ ...next, onboarding: { ...profile, modules: { ...p.modules, battle: 'completed' } } }, after);
    }
    let previousEnemyCubes = session.previousEnemyCubes;
    if (update.attempt !== undefined) previousEnemyCubes = session.step === 'result' ? session.result?.enemyCubes : undefined;
    return { ...next, onboarding: { ...p, session: {
      attempt: update.attempt ?? session.attempt, step: update.step, charUid: after.uid, run, loot: loot ?? null,
      ...(previousEnemyCubes !== undefined ? { previousEnemyCubes } : {}),
      ...(run ? { fighter: after } : {}), ...(update.result ? { result: update.result } : {}),
    } } };
  };
}

const start = during(['ready'], (game) => {
  const opp = game.arenaRun?.opp;
  const started = opp?.scriptedBot && startFight(game, opp.seed);
  return started ? { game: started, step: 'fighting' } : null;
});

const finish = during(['fighting'], (game, session) => {
  const played = resolveFight(game, {});
  if (!played || !game.arenaRun?.opp) return null;
  const { win, seed } = played.result;
  // Несовместимый сценарий нельзя засчитать победой, списать сверхлимитный повтор или выдать бойца ошибочно.
  if (win !== [0, 2, 5].includes(session.attempt) || (!win && !played.retry)) return null;
  return { game: played.state, step: win ? 'loot' : 'result', result: {
    winner: win ? 'player' : 'enemy', turns: played.turns, playerCubes: played.playerCubes, enemyCubes: played.enemyCubes,
    seed, loot: played.loot, ...(played.reward ? { reward: played.reward } : {}),
    fighter: game.characters[0], opponent: game.arenaRun.opp,
  } };
});

function advance(game: PlayerState, session: OnboardingSession): Transition | null {
  const attempt = session.attempt + 1;
  const run = game.arenaRun;
  if (!run) return null;
  const v1 = scenario();
  // После поражения run содержит исходный снимок и seed. После победы нужен следующий бот.
  const next = run.opp ? game : { ...game, arenaRun: { ...run, opp: opponentAt(attempt) } };
  switch (attempt) {
    case 1: return { game: next, attempt, step: 'healArmor' };
    case 2: return { game: next, attempt, step: 'setFocus' };
    case 3: return { game: next, attempt, step: 'healIntelligence' };
    case 4:
    case 5: {
      const gift = attempt === 4 ? v1.swordGrant : v1.artifactGrant;
      const taken = takeLoot(next, session.charUid, gift);
      return taken && taken.left === 0 ? { game: taken.state, attempt, step: attempt === 4 ? 'equipSword' : 'equipArtifact' } : null;
    }
    default: return null;
  }
}

const take = during(['loot'], (game, session, index: number, cell?: number | null) => {
  const v1 = scenario();
  const trophy = session.attempt === 0 ? v1.firstTrophy : session.attempt === 5 ? v1.finalTrophy : null;
  if (game.loot?.entries[index]?.itemId !== trophy || !trophy) return null;
  const taken = lootTake(game, index, cell ?? undefined);
  return taken && taken.left === 0 ? { game: taken.state, step: 'loot', result: session.result } : null;
});

const close = during(['loot'], (game, session) => {
  if (session.attempt === 0 && !bagSlots(game.characters[0]).some(e => e?.itemId === scenario().firstTrophy)) return null;
  const closed = lootClose(game);
  return session.attempt === 5 ? { game: closed, step: 'completed' } : advance(closed, session);
});

const drink = during(['healArmor', 'healIntelligence', 'healDexterity'], (game, session, stat: Stat) => {
  const v1 = scenario();
  const expected = session.step === 'healArmor' ? v1.healAfterFirst[0] :
    v1.healAfterSecond[session.step === 'healIntelligence' ? 0 : 1];
  if (stat !== expected) return null;
  const healed = drinkPotion(game, session.charUid, stat);
  return healed ? { game: healed, step: session.step === 'healIntelligence' ? 'healDexterity' : 'ready' } : null;
});

const focus = during(['setFocus'], (game, session, order: Stat[]) => {
  const { focusStat } = scenario();
  const fighter = game.characters[0];
  const present = game.arenaRun?.opp?.scriptedBot?.blockStats;
  if (!fighter.target || !present) return null;
  // Тот же жест, что в полосе фокуса: поднимаем одну видимую характеристику, отсутствующие остаются на своих местах.
  const visible = fighter.target.filter(stat => present.includes(stat) && stat !== focusStat);
  visible.unshift(focusStat);
  let i = 0;
  const expected = fighter.target.map(stat => present.includes(stat) ? visible[i++] : stat);
  if (order.length !== expected.length || !expected.every((stat, index) => order[index] === stat)) return null;
  const changed = setCharacterTarget(game, session.charUid, order);
  return changed ? { game: changed, step: 'ready' } : null;
});

const equip = during(['equipSword', 'equipArtifact'], (game, session, cell: number, slot: number) => {
  const v1 = scenario();
  const isSword = session.step === 'equipSword';
  const gift = isSword ? v1.swordGrant : v1.artifactGrant;
  if (slot !== (isSword ? v1.swordSlot : v1.artifactSlot) || bagSlots(game.characters[0])[cell]?.itemId !== gift.itemId) return null;
  const equipped = equipFromBag(game, session.charUid, cell, slot);
  return equipped ? { game: equipped, step: isSword ? 'ready' : 'setTrigger' } : null;
});

const trigger = during(['setTrigger'], (game, session, slot: number, settings: ArtifactSettings) => {
  const { artifactSlot, artifactSettings } = scenario();
  if (slot !== artifactSlot || settings.stat !== artifactSettings.stat || settings.trigger !== artifactSettings.trigger) return null;
  const configured = setArtifactSettings(game, session.charUid, slot, artifactSettings);
  return configured ? { game: configured, step: 'ready' } : null;
});

function skip(s: PlayerState): PlayerState | null {
  const p = s.onboarding;
  if (!p) return null;
  const { session, ...profile } = p;
  const won = p.modules.battle === 'completed' || (session?.attempt === 5 && session.result?.winner === 'player');
  const modules = { ...p.modules };
  let next = s;
  if (!won && (modules.battle === 'pending' || modules.battle === 'inProgress')) {
    for (const id of ONBOARDING_SKIP_KIT) next = addItem(next, id, 1, maxStackOf(id));
  }
  if (won) modules.battle = 'completed';
  let changed = !!session;
  for (const module of Object.keys(modules) as Module[]) {
    if (modules[module] !== 'completed' && modules[module] !== 'skipped') {
      modules[module] = 'skipped';
      changed = true;
    }
  }
  return changed ? { ...next, onboarding: { ...profile, modules } } : s;
}

export const onboardingActions = {
  onboardingBegin: begin,
  onboardingStartFight: start,
  onboardingFinishFight: finish,
  onboardingContinue: during(['result'], advance),
  onboardingLootTake: take,
  onboardingLootClose: close,
  onboardingDrinkPotion: drink,
  onboardingSetFocus: focus,
  onboardingEquip: equip,
  onboardingSetTrigger: trigger,
  onboardingSkip: skip,
  onboardingHints: (s: PlayerState, _ctx: ActionCtx, enabled: boolean) => s.onboarding ?
    { ...s, onboarding: { ...s.onboarding, hintsEnabled: enabled } } : null,
  onboardingSeenPanel: (s: PlayerState, _ctx: ActionCtx, id: string) => {
    const p = s.onboarding;
    if (!p || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(id)) return null;
    if (p.seenPanels.includes(id)) return s;
    if (p.seenPanels.length >= 256) return null;
    return { ...s, onboarding: { ...p, seenPanels: [...p.seenPanels, id] } };
  },
};
