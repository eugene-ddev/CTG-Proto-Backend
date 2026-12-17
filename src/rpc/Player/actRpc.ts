import { protectedRpc } from '@lib/protectedRpc'
import { GRPCErrorCode, makeErrorResponse } from '@lib/response'
import { applyAction, isAction, isDebugAction, isServerSeeded, stateHash, type ActionCall } from '@shared/core/actions'
import { normalizeState } from '@shared/core/state'
import { retireTutorial } from '@shared/core/firstEntry'
import { readProfile } from '../../entities/Arena/profile'
import { readOrCreatePlayer, readPlayer, type IStoredPlayer } from '../../entities/Player/storage'
import { commitPlayer } from '../../entities/Player/commit'
import { readDevTools } from '../../entities/Player/devTools'

interface IActPayload {
  rev: number
  actions: ActionCall[]
}

const makeSeed = (nk: nkruntime.Nakama): number => parseInt(nk.uuidv4().replace(/-/g, '').slice(0, 8), 16) >>> 0

const MAX_ACTIONS = 200
const CLOCK_TOLERANCE_MS = 10000

export const actRpc = protectedRpc('player/act', (userId, payload, ctx, logger, nk) => {
  const input = JSON.parse(payload) as IActPayload
  if (typeof input.rev !== 'number' || !Array.isArray(input.actions) || !input.actions.length) {
    return makeErrorResponse('rev and actions are required', GRPCErrorCode.INVALID_ARGUMENT)
  }
  if (input.actions.length > MAX_ACTIONS) {
    return makeErrorResponse('Too many actions', GRPCErrorCode.INVALID_ARGUMENT)
  }

  const stored = readOrCreatePlayer(nk, userId)
  const currentState = retireTutorial(normalizeState(stored.record.state))
  const exitAction = input.actions.find((call) => call?.name === 'endRun' || call?.name === 'surrenderRun')
  const pvpExit = exitAction && currentState.arenaRun?.mode === 'players' ? currentState.arenaRun : undefined
  const conflict = (latest: IStoredPlayer) => {
    logger.info(`[player/act] Conflict user=${userId} client=${input.rev} server=${latest.record.rev}`)
    return JSON.stringify({ ok: false, reason: 'conflict', state: retireTutorial(normalizeState(latest.record.state)), rev: latest.record.rev, arena: exitAction ? readProfile(nk, userId) : undefined })
  }
  if (stored.record.rev !== input.rev) return conflict(stored)
  // Сначала сервер подтверждает итог предыдущего боя и лут. Выход — отдельная операция с рейтингом.
  if (pvpExit && input.actions.length !== 1) {
    return JSON.stringify({ ok: false, reason: 'rejected', action: exitAction?.name, state: currentState, rev: stored.record.rev })
  }

  const debug = input.actions.some((call) => isDebugAction(String(call && call.name))) && readDevTools(nk, userId).debug
  const serverNow = Date.now()
  let state = currentState
  let returnState = !!pvpExit
  for (const call of input.actions) {
    const name = String(call && call.name)
    const allowed = isAction(name) && (debug || !isDebugAction(name)) && Array.isArray(call.args)
    const now = typeof call.now === 'number' && Math.abs(call.now - serverNow) <= CLOCK_TOLERANCE_MS ? call.now : serverNow
    const serverSeeded = isServerSeeded(name)
    returnState = returnState || serverSeeded || name === 'acknowledgeWelcome' || name === 'chooseStarter'
    const seed = serverSeeded ? makeSeed(nk) : typeof call.seed === 'number' ? call.seed >>> 0 : 0
    const next = allowed ? applyAction(state, name, call.args, { now, seed }) : null
    if (!next) {
      logger.info(`[player/act] Rejected user=${userId} action=${name}`)
      return JSON.stringify({ ok: false, reason: 'rejected', action: name, state: currentState, rev: stored.record.rev })
    }
    state = next
  }

  const record = { ...stored.record, state, rev: stored.record.rev + 1, updatedAt: serverNow }
  let committed
  try {
    committed = commitPlayer(nk, logger, userId, ctx.username || '', record, stored.version, pvpExit)
  } catch (error) {
    // Две вкладки могли одновременно прочитать одну ревизию. Ответ проигравшей
    // вкладке восстанавливает подтверждённый шаг и выдачи первой.
    const latest = readPlayer(nk, userId)
    if (latest && latest.version !== stored.version) return conflict(latest)
    throw error
  }
  logger.info(`[player/act] Applied user=${userId} actions=${input.actions.map((call) => call.name).join(',')} rev=${record.rev}`)
  return JSON.stringify({ ok: true, rev: record.rev, hash: stateHash(state), state: returnState ? state : undefined, arena: committed.arena })
})
