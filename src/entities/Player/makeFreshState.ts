import { BLUEPRINTS, ITEMS, START, maxStackOf } from '@shared/data/catalog'
import { createInitialState, type PlayerState } from '@shared/core/state'
import { retireTutorial } from '@shared/core/firstEntry'

export const makeFreshState = (): PlayerState =>
  retireTutorial(createInitialState(
    START,
    BLUEPRINTS.map((blueprint) => blueprint.id),
    (itemId) => maxStackOf(itemId),
    ITEMS.map((item) => item.id),
  ))
