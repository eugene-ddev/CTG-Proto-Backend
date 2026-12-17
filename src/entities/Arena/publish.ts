import { activeCharacter, normalizeSnapshot, snapshotOf, type FighterSnapshot } from '@shared/core/arena'
import { isOnboardingBattleActive } from '@shared/core/onboarding'
import type { IPlayerRecord } from '../Player/types'
import { FIGHTER_COLLECTION, FIGHTER_KEY } from './constants'

export interface IFighterRecord {
  snapshot: FighterSnapshot | null
  updatedAt: number
}

export function preparePublication(userId: string, record: IPlayerRecord): { record: IPlayerRecord; write?: nkruntime.StorageWriteRequest } {
  // Пока открыто учебное окно результата, трофеи ещё могут перейти в рюкзак победителя.
  if (isOnboardingBattleActive(record.state)) return { record }
  const fighter = activeCharacter(record.state)
  const snapshot = fighter ? snapshotOf(fighter) : null
  const key = JSON.stringify(snapshot)
  if (record.pub === key) return { record }
  const value: IFighterRecord = { snapshot, updatedAt: Date.now() }
  return {
    record: { ...record, pub: key },
    write: {
      collection: FIGHTER_COLLECTION,
      key: FIGHTER_KEY,
      userId,
      value: value as unknown as { [key: string]: unknown },
      permissionRead: 2,
      permissionWrite: 0,
    },
  }
}

export function readSnapshots(nk: nkruntime.Nakama, userIds: string[]): { [userId: string]: FighterSnapshot } {
  const found: { [userId: string]: FighterSnapshot } = {}
  if (!userIds.length) return found
  const objects = nk.storageRead(userIds.map((userId) => ({ collection: FIGHTER_COLLECTION, key: FIGHTER_KEY, userId })))
  for (const object of objects) {
    const value = JSON.parse(JSON.stringify(object.value)) as IFighterRecord
    if (value.snapshot) found[object.userId] = normalizeSnapshot(value.snapshot)
  }
  return found
}
