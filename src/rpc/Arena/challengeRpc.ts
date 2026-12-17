import { normalizeState } from '@shared/core/state'
import { protectedRpc } from '@lib/protectedRpc'
import { GRPCErrorCode, makeErrorResponse } from '@lib/response'
import { isSeriesLength, rankedArenaUnlocked, RANKED_BOT_WINS, startPvp } from '@shared/core/arena'
import { retireTutorial } from '@shared/core/firstEntry'
import { ensureProfile, readProfile } from '../../entities/Arena/profile'
import { readSnapshots } from '../../entities/Arena/publish'
import { readOrCreatePlayer, readPlayer } from '../../entities/Player/storage'
import { commitPlayer } from '../../entities/Player/commit'

interface IChallengePayload {
  userId: string
  charUid: string
  seriesLength?: unknown
}

export const challengeRpc = protectedRpc('arena/challenge', (userId, payload, ctx, logger, nk) => {
  const input = JSON.parse(payload) as IChallengePayload
  if (typeof input.userId !== 'string' || typeof input.charUid !== 'string' || input.userId === userId) {
    return makeErrorResponse('Opponent and character are required', GRPCErrorCode.INVALID_ARGUMENT)
  }
  const length = input.seriesLength ?? undefined
  if (length !== undefined && !isSeriesLength(length)) {
    return makeErrorResponse('Series length must be 1, 3 or 5', GRPCErrorCode.INVALID_ARGUMENT)
  }
  const stored = readOrCreatePlayer(nk, userId)
  const current = retireTutorial(normalizeState(stored.record.state))
  if (current.arenaRun?.mode !== 'players' && !rankedArenaUnlocked(current)) {
    return makeErrorResponse(`Ranked arena requires ${RANKED_BOT_WINS} wins against bots`, GRPCErrorCode.FAILED_PRECONDITION)
  }
  const rivalStored = readPlayer(nk, input.userId)
  const snapshot = readSnapshots(nk, [input.userId])[input.userId]
  const users = nk.usersGetId([input.userId])
  if (!rivalStored || !snapshot || !users.length) {
    return makeErrorResponse('Opponent not found', GRPCErrorCode.NOT_FOUND)
  }

  const seed = parseInt(nk.uuidv4().replace(/-/g, '').slice(0, 8), 16) >>> 0
  const rival = {
    userId: input.userId,
    name: users[0].username,
    rating: readProfile(nk, input.userId).rating,
    myRating: ensureProfile(nk, userId, ctx.username || '').rating,
    snapshot,
  }
  const state = startPvp(current, input.charUid, rival, seed, length)
  if (!state) {
    logger.info(`[arena/challenge] Rejected user=${userId} opponent=${input.userId}`)
    return makeErrorResponse('Cannot challenge now', GRPCErrorCode.FAILED_PRECONDITION)
  }
  const { record } = commitPlayer(
    nk,
    logger,
    userId,
    ctx.username || '',
    { ...stored.record, state, rev: stored.record.rev + 1, updatedAt: Date.now() },
    stored.version,
  )
  return JSON.stringify({ state: record.state, rev: record.rev })
})
