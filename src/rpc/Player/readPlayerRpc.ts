import { protectedRpc } from '@lib/protectedRpc'
import { forfeitIfInBattle } from '@shared/core/arena'
import { retireTutorial } from '@shared/core/firstEntry'
import { withClock } from '@shared/core/clock'
import { normalizeState } from '@shared/core/state'
import { readOrCreatePlayer, readPlayer, toPlayerView } from '../../entities/Player/storage'
import { commitPlayer } from '../../entities/Player/commit'
import { readDevTools } from '../../entities/Player/devTools'
import { ensureProfile } from '../../entities/Arena/profile'

export const readPlayerRpc = protectedRpc('player/read', (userId, _payload, ctx, logger, nk) => {
  let stored = readOrCreatePlayer(nk, userId)
  const now = Date.now()
  let record = stored.record
  for (let attempt = 0; ; attempt++) {
    const restored = retireTutorial(normalizeState(stored.record.state))
    const state = withClock(now, () => forfeitIfInBattle(restored))
    record = state === stored.record.state ? stored.record : { ...stored.record, state, rev: stored.record.rev + 1, updatedAt: now }
    if (record === stored.record && record.pub) break
    try {
      record = commitPlayer(nk, logger, userId, ctx.username || '', record, stored.version).record
      break
    } catch (error) {
      const latest = readPlayer(nk, userId)
      if (!latest || latest.version === stored.version || attempt >= 3) throw error
      stored = latest
    }
  }
  const legacy = record.state as unknown as { rating?: number; pvp?: { wins: number; losses: number } }
  const arena = ensureProfile(nk, userId, ctx.username || '', legacy)
  return JSON.stringify({ ...toPlayerView(record, readDevTools(nk, userId)), arena })
})
