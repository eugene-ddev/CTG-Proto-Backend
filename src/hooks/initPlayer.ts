import { createPlayer, readPlayer } from '../entities/Player/storage'
import { ensureDevToolsDefaults } from '../entities/Player/devTools'

export const initPlayer: nkruntime.AfterHookFunction<nkruntime.Session, nkruntime.AuthenticateDeviceRequest> = (
  ctx,
  logger,
  nk,
  _session,
) => {
  if (!ctx.userId) return
  if (!readPlayer(nk, ctx.userId)) {
    createPlayer(nk, ctx.userId)
    logger.info(`[initPlayer] Player created user=${ctx.userId} name=${ctx.username}`)
  }
  ensureDevToolsDefaults(nk, ctx.userId)
}
