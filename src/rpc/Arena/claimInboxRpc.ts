import { normalizeState } from '@shared/core/state'
import { protectedRpc } from '@lib/protectedRpc'
import { GRPCErrorCode, makeErrorResponse } from '@lib/response'
import { grantReward } from '@shared/core/arena'
import { isOnboardingBattleActive } from '@shared/core/onboarding'
import { prepareInboxClaim } from '../../entities/Arena/profile'
import { readOrCreatePlayer } from '../../entities/Player/storage'
import { commitPlayer } from '../../entities/Player/commit'

const WRITE_ATTEMPTS = 3

export const claimInboxRpc = protectedRpc('arena/claimInbox', (userId, _payload, ctx, logger, nk) => {
  for (let attempt = 1; ; attempt++) {
    // При пустом журнале состояние читается после него и уже включает ранее начисленную награду.
    const { arena, entries, write } = prepareInboxClaim(nk, userId)
    const stored = readOrCreatePlayer(nk, userId)
    if (isOnboardingBattleActive(stored.record.state)) {
      return makeErrorResponse('Finish or skip the tutorial battle series first', GRPCErrorCode.FAILED_PRECONDITION)
    }
    let { state, rev } = stored.record
    state = normalizeState(state)
    if (!write && state === stored.record.state) return JSON.stringify({ state, rev, arena })
    for (const entry of entries) if (entry.reward) state = grantReward(state, entry.reward)
    if (state !== stored.record.state) rev++
    try {
      const record = { ...stored.record, state, rev, updatedAt: Date.now() }
      commitPlayer(nk, logger, userId, ctx.username || '', record, stored.version, undefined, write ?? undefined)
      return JSON.stringify({ state, rev, arena })
    } catch (error) {
      if (attempt >= WRITE_ATTEMPTS) throw error
    }
  }
})
