import { Hono, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { littleQuestionActionSchema, questionDeliveryAction } from '@web-app-demo/contracts'
import type { DbClient } from '../../../db'
import type { AuthHttpEnv } from '../../auth'
import type { FamilyAccess } from '../../families'
import { executeMemory } from '../../memories'
import { littleQuestions } from '../application/little-questions'

import { questionPreferences } from '../application/question-schedule'

export function questionRoutes(db: DbClient, access: FamilyAccess, auth: MiddlewareHandler<AuthHttpEnv>, live = false) {
  const routes = new Hono<AuthHttpEnv>()
  const preferences = questionPreferences(db, access, live)
  const respond = littleQuestions(db, access)
  routes.post('/families/:familyId/questions/:childId', auth, async c => {
    c.header('Cache-Control', 'private, no-store')
    const { user } = c.var
    const { familyId, childId } = c.req.param()
    const body = await c.req.json().catch(() => null)
    const delivery = questionDeliveryAction.safeParse(body)
    if (delivery.success && z.uuid().safeParse(familyId).success && z.uuid().safeParse(childId).success) {
      return c.json(await executeMemory(() => preferences({
        familyId, principal: { userId: user.id, sessionId: user.sessionId },
      }, childId, delivery.data)))
    }
    const input = littleQuestionActionSchema.safeParse(body)
    if (!input.success || !z.uuid().safeParse(familyId).success || !z.uuid().safeParse(childId).success) return c.body(null, 422)
    return c.json(await executeMemory(() => respond({
      familyId, principal: { userId: user.id, sessionId: user.sessionId },
    }, childId, input.data, c.req.query('hints') === '1')))
  })
  return routes
}
