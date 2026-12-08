export interface DevToolsFlags {
  uiKit: boolean
  models: boolean
  battleTest: boolean
  debug: boolean
}

const DEFAULT_DEV_TOOLS: DevToolsFlags = {
  uiKit: false,
  models: false,
  battleTest: false,
  debug: false,
}

export function ensureDevToolsDefaults(nk: nkruntime.Nakama, userId: string): void {
  nk.sqlExec(
    `UPDATE users
     SET metadata = jsonb_set(
       CASE WHEN jsonb_typeof(metadata) = 'object' THEN metadata ELSE '{}'::jsonb END,
       '{devTools}',
       $2::jsonb || CASE WHEN jsonb_typeof(metadata->'devTools') = 'object'
         THEN metadata->'devTools' ELSE '{}'::jsonb END
     ),
     update_time = now()
     WHERE id = $1::uuid
       AND (jsonb_typeof(metadata->'devTools') IS DISTINCT FROM 'object'
         OR NOT ((metadata->'devTools') ?& ARRAY(SELECT jsonb_object_keys($2::jsonb))))`,
    [userId, JSON.stringify(DEFAULT_DEV_TOOLS)],
  )
}

export function readDevTools(nk: nkruntime.Nakama, userId: string): DevToolsFlags {
  const flags = nk.accountGetId(userId).user.metadata?.devTools as Partial<DevToolsFlags> | undefined
  return {
    uiKit: flags?.uiKit === true,
    models: flags?.models === true,
    battleTest: flags?.battleTest === true,
    debug: flags?.debug === true,
  }
}
