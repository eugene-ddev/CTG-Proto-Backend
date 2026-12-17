import type { ArenaProfile, ArenaRun } from '@shared/core/arena'
import { preparePublication } from '../Arena/publish'
import { penalizePvpExit } from '../Arena/profile'
import { settlePvp } from '../Arena/settlePvp'
import { playerWrite } from './storage'
import type { IPlayerRecord } from './types'

export interface ICommitResult {
  record: IPlayerRecord
  arena?: ArenaProfile
}

export function commitPlayer(
  nk: nkruntime.Nakama,
  logger: nkruntime.Logger,
  userId: string,
  username: string,
  record: IPlayerRecord,
  version: string,
  pvpExit?: ArenaRun,
  inboxWrite?: nkruntime.StorageWriteRequest,
): ICommitResult {
  const pending = record.state.pvpPending
  const settle = pending && pending.id !== record.pvpDone ? pending : null
  const { record: next, write } = preparePublication(userId, settle ? { ...record, pvpDone: settle.id } : record)
  const writes = [playerWrite(userId, next, version)]
  if (write) writes.push(write)
  if (inboxWrite) writes.push(inboxWrite)
  if (pvpExit) return { record: next, arena: penalizePvpExit(nk, logger, userId, username, pvpExit.opp?.player, writes) }
  nk.storageWrite(writes)
  if (!settle) return { record: next }
  try {
    return { record: next, arena: settlePvp(nk, logger, userId, username, settle) }
  } catch (error) {
    logger.error(`[pvp] settle failed fight=${settle.id}: ${(error as Error).message}`)
    return { record: next }
  }
}
