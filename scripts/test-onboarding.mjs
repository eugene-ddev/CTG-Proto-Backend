// Сквозной тест учебной серии и практики на отдельном локальном Nakama. Создаёт шесть тестовых аккаунтов.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const port = Number(process.argv[2] ?? 7450)
assert.ok(Number.isInteger(port) && port > 0 && port < 65536, 'Укажите порт локального Nakama')
const base = `http://127.0.0.1:${port}/v2`
const count = (state, id) => state.inventory.filter(item => item.itemId === id).reduce((sum, item) => sum + item.count, 0)
const countCubes = (state) => state.inventory.filter(item => item.itemId.startsWith('cube-')).reduce((sum, item) => sum + item.count, 0)
const moduleNames = ['battle', 'inventory', 'blueprints', 'craft', 'assembly']
let recoveredTransitions = 0

async function post(path, authorization, payload) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  })
  assert.equal(res.status, 200, `${path}: HTTP ${res.status}`)
  return res.json()
}

async function login(device, create) {
  const auth = 'Basic ' + Buffer.from((process.env.CTG_LOCAL_SERVER_KEY || 'defaultkey') + ':').toString('base64')
  const { token } = await post('/account/authenticate/device?create=' + create, auth, { id: device })
  const uid = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).uid
  const bearer = 'Bearer ' + token
  async function rpc(id, payload = {}, expectedError) {
    const res = await post('/rpc/' + encodeURIComponent(id), bearer, JSON.stringify(payload))
    const data = JSON.parse(res.payload)
    assert.equal(data.error?.code, expectedError, `${id}: ${data.error?.message}`)
    return data
  }
  return {
    uid, rpc,
    reconnect: () => login(device, false),
    read: () => rpc('player/read'),
    act: (rev, name, args, now = Date.now()) => rpc('player/act', { rev, actions: [{ name, args, now, seed: 0 }] }),
    async published() {
      const { objects } = await post('/storage', bearer, { object_ids: [{ collection: 'fighter', key: 'active', user_id: uid }] })
      return objects?.length ? JSON.parse(objects[0].value).snapshot : null
    },
  }
}

async function step(account, view, name, ...args) {
  const next = await account.act(view.rev, name, args)
  assert.equal(next.ok, true, `${name}: ${next.reason}`)
  assert.equal(next.rev, view.rev + 1)
  assert.ok(next.state?.onboarding, `${name}: отсутствует подтверждённое состояние`)
  return next
}

// Имитируем потерю ответа после записи. Новая сессия повторяет исходный пакет с прежней ревизией.
async function recoverAction(account, view, name, ...args) {
  const now = Date.now()
  const receipt = await account.act(view.rev, name, args, now)
  assert.equal(receipt.ok, true, `${name}: ${receipt.reason}`)
  const other = await account.reconnect()
  const retry = await other.act(view.rev, name, args, now)
  assert.equal(retry.ok, false, name)
  assert.equal(retry.reason, 'conflict', name)
  assert.equal(retry.rev, view.rev + 1, name)
  assert.equal(receipt.rev, retry.rev, name)
  if (name.startsWith('onboarding')) assert.ok(receipt.state?.onboarding, name)
  if (receipt.state) assert.deepEqual(retry.state, receipt.state, name)
  recoveredTransitions++
  // В обычном PvE конфликт восстанавливает открытый бой. Полная перезагрузка отдельно проверяет forfeit.
  if (name === 'startFight') return retry
  const saved = await other.read()
  assert.equal(saved.rev, retry.rev, name)
  assert.deepEqual(saved.state, retry.state, name)
  return saved
}

async function checkFreshSkip() {
  const device = randomUUID()
  const a = await login(device, true)
  const b = await login(device, false)
  const [first, second] = await Promise.all([a.read(), b.read()])
  assert.deepEqual(first.state, second.state)
  assert.equal(first.rev, second.rev)
  assert.deepEqual(first.state.onboarding, {
    scenarioVersion: 1, hintsEnabled: true, seenPanels: [],
    modules: Object.fromEntries(moduleNames.map(name => [name, 'pending'])),
  })
  assert.equal(first.state.characters.length, 0)
  assert.equal(countCubes(first.state), 1000)
  assert.equal(count(first.state, 'parchment'), 2)
  await checkSkipKit(a, b, first)
}

async function checkSkipKit(a, b, view) {
  const choices = await Promise.all([a, b].map(account => account.act(view.rev, 'onboardingSkip', [])))
  assert.equal(choices.filter(r => r.ok).length, 1)
  assert.equal(choices.find(r => !r.ok)?.reason, 'conflict')
  const saved = await (await b.reconnect()).read()
  assert.equal(saved.rev, view.rev + 1)
  assert.deepEqual(choices.find(r => !r.ok).state, saved.state)
  assert.equal(saved.state.onboarding.session, undefined)
  assert.equal(saved.state.characters.length, 0)
  assert.equal(countCubes(saved.state), 1000)
  assert.equal(count(saved.state, 'parchment'), 2)
  for (const id of ['doubleDamageArtifact', 'poisonArtifact', 'jewelerKit']) {
    assert.equal(count(saved.state, id), 1, id)
  }
  for (const id of ['fireGem', 'iceGem', 'poisonGem']) assert.equal(count(saved.state, id), 0, id)
  assert.equal(Object.keys(saved.state.onboarding.modules).length, 5)
  assert.ok(Object.values(saved.state.onboarding.modules).every(status => status === 'skipped'))
  const repeated = await recoverAction(b, saved, 'onboardingSkip')
  assert.deepEqual(repeated.state, saved.state)
  assert.equal(await b.published(), null)
}

async function checkSeries(route) {
  const account = await login(randomUUID(), true)
  let view = await account.read()
  const act = async (name, ...args) => { view = await recoverAction(account, view, name, ...args) }
  const session = () => view.state.onboarding.session
  async function fight(winner, turns, remainingPlayer, remainingEnemy) {
    await act('onboardingStartFight')
    assert.equal(session().step, 'fighting')
    const seed = session().run.battleSeed
    await act('onboardingFinishFight')
    const r = session().result
    assert.ok(Number.isInteger(seed))
    assert.equal(r.seed, seed)
    assert.deepEqual([r.winner, r.turns, r.playerCubes, r.enemyCubes], [winner, turns, remainingPlayer, remainingEnemy])
  }
  async function collect(id, cell) {
    const index = session().loot.entries.findIndex(entry => entry.itemId === id)
    assert.notEqual(index, -1, id)
    await act('onboardingLootTake', index, cell)
  }
  await act('onboardingBegin')
  assert.equal(await account.published(), null)
  await fight('player', 73, 16, 0)
  await collect('jewelerKit', 0)
  await act('onboardingLootClose')
  await act('onboardingDrinkPotion', 'Armor')
  await fight('enemy', 62, 0, 2)
  if (route === 'skipMidSeries') {
    assert.equal(session().attempt, 1)
    assert.ok(session().fighter.bag.some(item => item?.itemId === 'jewelerKit'))
    await checkSkipKit(account, await account.reconnect(), view)
    return
  }
  await act('onboardingContinue')
  await act('onboardingSetFocus', ['Strength', 'Armor', 'Dexterity', 'Stamina', 'Intelligence', 'Luck'])
  await fight('player', 69, 3, 0)
  await act('onboardingLootClose')
  await act('onboardingDrinkPotion', 'Intelligence')
  await act('onboardingDrinkPotion', 'Dexterity')
  await fight('enemy', 34, 0, 11)
  await act('onboardingContinue')
  await act('onboardingEquip', 1, 0)
  await fight('enemy', 34, 0, 2)
  await act('onboardingContinue')
  await act('onboardingEquip', 2, 2)
  await act('onboardingSetTrigger', 2, { stat: 'Dexterity', trigger: 'half' })
  await fight('player', 33, 1, 0)
  assert.equal(view.state.characters.length, 1)
  assert.equal(countCubes(view.state), 1030)
  assert.equal(count(view.state, 'parchment'), 3)
  assert.equal(await account.published(), null)
  if (route === 'skipFinalLoot') {
    const { characters, inventory } = view.state
    const rune = session().loot.entries.findIndex(entry => entry.itemId === 'doubleDamageArtifact')
    assert.notEqual(rune, -1)
    await act('onboardingSkip')
    assert.deepEqual(view.state.characters, characters)
    assert.deepEqual(view.state.inventory, inventory)
    assert.deepEqual(view.state.onboarding.modules, {
      battle: 'completed', inventory: 'skipped', blueprints: 'skipped', craft: 'skipped', assembly: 'skipped',
    })
    assert.equal(view.state.onboarding.session, undefined)
    const lateTake = await account.act(view.rev, 'onboardingLootTake', [rune, 2])
    assert.equal(lateTake.reason, 'rejected')
    assert.equal(lateTake.rev, view.rev)
    assert.deepEqual(lateTake.state, view.state)
    const bag = characters[0].bag.filter(Boolean).map(({ itemId, count }) => ({ itemId, count }))
    assert.deepEqual((await account.published()).bag, bag)
    return
  }
  await collect('doubleDamageArtifact', 2)
  await act('onboardingLootClose')
  assert.equal(view.state.onboarding.modules.battle, 'completed')
  const bag = ['jewelerKit', 'rustySword', 'doubleDamageArtifact']
  assert.deepEqual(view.state.characters[0].bag.map(item => item.itemId), bag)
  assert.deepEqual((await account.published()).bag.map(item => item.itemId), bag)
  if (route === 'skipAfterVictory') {
    const inventory = view.state.inventory
    await act('onboardingSkip')
    assert.equal(view.state.onboarding.modules.battle, 'completed')
    assert.equal(view.state.onboarding.modules.assembly, 'skipped')
    assert.deepEqual(view.state.inventory, inventory)
  }
  return account
}

async function checkPractice(account) {
  let view = await account.read()
  const charUid = view.state.characters[0].uid
  const runeUid = view.state.characters[0].bag[2].uid
  const paidCubes = countCubes(view.state)
  const parchments = count(view.state, 'parchment')
  async function act(name, ...args) {
    view = await recoverAction(account, view, name, ...args)
  }
  const notMoved = await account.act(view.rev, 'onboardingInspectItem', [runeUid])
  assert.equal(notMoved.reason, 'rejected')
  await act('onboardingSeenPanel', 'inventory.bag')
  await act('onboardingSeenPanel', 'inventory.bag')
  assert.deepEqual(view.state.onboarding.seenPanels, ['inventory.bag'])
  await act('takeFromBag', charUid, 2)
  assert.equal(view.state.onboarding.modules.inventory, 'inProgress')
  const beforeDisable = view.state.onboarding
  await act('onboardingHints', false)
  assert.deepEqual(view.state.onboarding, { ...beforeDisable, hintsEnabled: false })
  await act('unlockBlueprint', 'bp-axe')
  assert.equal(count(view.state, 'parchment'), parchments - 1)
  assert.equal(view.state.onboarding.hintsEnabled, false)
  assert.equal(view.state.onboarding.modules.inventory, 'inProgress')
  const beforeEnable = view.state.onboarding
  await act('onboardingHints', true)
  assert.deepEqual(view.state.onboarding, { ...beforeEnable, hintsEnabled: true })
  await act('onboardingSeenPanel', 'inventory.grid')
  await act('onboardingInspectItem', runeUid)
  assert.equal(view.state.onboarding.modules.inventory, 'completed')
  await act('onboardingChooseBlueprint', 'bp-axe')
  assert.equal(view.state.onboarding.modules.blueprints, 'completed')
  const recipe = { blueprintId: 'bp-axe', manual: true }
  await act('craft', recipe)
  assert.equal(count(view.state, 'rustyAxe'), 1)
  assert.equal(countCubes(view.state), paidCubes - 9)
  assert.equal(view.state.onboarding.modules.craft, 'completed')
  assert.ok(view.state.manuallyCrafted.includes('bp-axe'))

  const notPacked = await account.act(view.rev, 'onboardingPrepareAssembly', [charUid])
  assert.equal(notPacked.reason, 'rejected')
  const axeUid = view.state.inventory.find(e => e.itemId === 'rustyAxe').uid
  const axe = { kind: 'inv', uid: axeUid }
  await act('takeFromBag', charUid, 0)
  await act('addGemCell', axe)
  await act('setGem', { kind: 'equip', charUid, slot: 0 }, 0, null, true)
  await act('setGem', axe, 0, 'fireGem', false)
  assert.equal(count(view.state, 'fireGem'), 0)
  await act('putInBag', charUid, 2, axeUid)
  await act('equipFromBag', charUid, 2, 0)
  assert.deepEqual(view.state.characters[0].equipment[0].gems, ['fireGem'])
  assert.equal(view.state.characters[0].bag[2].uid, view.state.onboarding.practice.swordUid)
  await act('onboardingPrepareAssembly', charUid)
  assert.equal(view.state.onboarding.practice.assemblyPrepared, true)
  await act('startRun', charUid, 1)
  assert.equal(view.state.arenaRun.mode, 'bots')
  assert.equal(view.state.arenaRun.length, 1)
  assert.equal(view.state.arenaRun.opp.scriptedBot, undefined)
  assert.equal(view.state.onboarding.modules.assembly, 'inProgress')
  await act('startFight')
  const seed = view.state.arenaRun.battleSeed
  assert.ok(Number.isInteger(seed))
  assert.equal(view.state.onboarding.practice.fightSeed, seed)
  assert.ok(Object.values(view.state.onboarding.modules).every(status => status === 'completed'))
  assert.equal(view.state.arenaRun.inBattle, true)
  assert.equal(view.state.arenaRun.retriesUsed ?? 0, 0)
  // Перезагрузка в обычном бою тратит повтор. Подтверждённое решение и его seed остаются записанными.
  const beforeReload = view.rev
  const reconnected = await account.reconnect()
  view = await reconnected.read()
  assert.equal(view.rev, beforeReload + 1)
  assert.equal(view.state.arenaRun.inBattle, false)
  assert.equal(view.state.arenaRun.retriesUsed, 1)
  const readAgain = await reconnected.read()
  assert.equal(readAgain.rev, view.rev)
  assert.deepEqual(readAgain.state, view.state)
  assert.equal(view.state.onboarding.modules.assembly, 'completed')
  assert.equal(view.state.onboarding.practice.fightSeed, seed)
  await act('startFight')
  await act('finishFight', {})
  const after = await account.read()
  assert.equal(after.state.onboarding.practice.fightSeed, seed)
  assert.equal(after.state.onboarding.hintsEnabled, true)
  assert.deepEqual(after.state.onboarding.seenPanels, ['inventory.bag', 'inventory.grid'])
  assert.ok(Object.values(after.state.onboarding.modules).every(status => status === 'completed'))
}

// Ранее заработанная награда защиты остаётся в журнале до выхода из обучения.
async function checkInbox(attacker) {
  const defender = await login(randomUUID(), true)
  const fighter = (await attacker.read()).state.characters[0]
  const fresh = await defender.read()
  const craft = { blueprintId: fighter.blueprintId, manual: true, blockStats: fighter.blockStats }
  assert.ok((await defender.act(fresh.rev, 'craft', [craft])).ok)
  const challenged = await attacker.rpc('arena/challenge', { userId: defender.uid, charUid: fighter.uid, seriesLength: 1 })
  const fighting = await attacker.act(challenged.rev, 'startFight', [])
  assert.ok(fighting.ok)
  assert.ok((await attacker.act(fighting.rev, 'finishFight', [{ stopAfter: 0 }])).ok)
  const before = await defender.read()
  const reward = before.arena.inbox[0].reward
  assert.ok(reward.cubes > 0)
  const ready = await step(defender, before, 'onboardingBegin')
  const active = await step(defender, ready, 'onboardingStartFight')
  assert.equal(active.state.onboarding.session.step, 'fighting')
  await defender.rpc('arena/claimInbox', {}, 9)
  await defender.rpc('arena/challenge', { userId: attacker.uid, charUid: active.state.characters[0].uid }, 9)
  const blocked = await defender.read()
  assert.equal(blocked.rev, active.rev)
  assert.deepEqual(blocked.arena.inbox, before.arena.inbox)
  const skipped = await step(defender, blocked, 'onboardingSkip')
  assert.equal(skipped.state.onboarding.session, undefined)
  assert.deepEqual(skipped.state.characters, before.state.characters)
  const claims = await Promise.all([defender.rpc('arena/claimInbox'), defender.rpc('arena/claimInbox')])
  const after = await defender.read()
  for (const claim of claims) {
    assert.equal(claim.rev, after.rev)
    assert.deepEqual(claim.state, after.state)
  }
  assert.equal(after.rev, skipped.rev + 1)
  assert.deepEqual(after.arena.inbox, [])
  assert.equal(countCubes(after.state), countCubes(skipped.state) + reward.cubes)
  for (const { itemId, count: qty } of reward.items) {
    assert.equal(count(after.state, itemId), count(skipped.state, itemId) + qty)
  }
}

await checkFreshSkip()
await checkSeries('skipMidSeries')
await checkSeries('skipFinalLoot')
await checkInbox(await checkSeries('skipAfterVictory'))
await checkPractice(await checkSeries('practice'))
console.log(`Nakama: 6 аккаунтов, ${recoveredTransitions} переходов с повтором исходного пакета. Пропуски, награды, настройки подсказок и обычный PvE проверены.`)
