import type { PrismaTransactionClient } from './idempotency'

// Called under the family deletion lock, before other sessions can resume a private draft.
export async function redactIntroductionDrafts(tx: PrismaTransactionClient, familyIds: string[], childId?: string) {
  if (!familyIds.length) return
  await tx.$executeRaw`
    UPDATE max_introductions SET draft = '{"phase":"regular"}'::jsonb,
      turn = uuidv7(), reminders = false, due_at = NULL
    WHERE draft ->> 'familyId' = ANY(${familyIds}::text[])
      AND (${childId ?? null}::text IS NULL OR draft ->> 'childId' = ${childId ?? null}::text)
  `
}
