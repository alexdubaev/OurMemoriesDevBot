import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import type { FamilyScope } from '../../families'
import { missing, type Access } from '../application/access'

export async function membership(tx: Tx, familyId: string, userId: string): Promise<Access | null> {
  const [row] = await tx.$queryRaw<{ timezone: string; full: boolean; stamp: string }[]>`
    SELECT f.timezone, m.role = 'full' AS full,
           concat_ws(':', m.membership_epoch, m.version, u.control_version, f.control_version) AS stamp
      FROM users u JOIN family_members m ON m.user_id = u.id JOIN families f ON f.id = m.family_id
     WHERE u.id = ${userId}::uuid AND f.id = ${familyId}::uuid AND u.control_state = 'active'
       AND f.status = 'active' AND m.revoked_at IS NULL FOR SHARE OF u, f, m`
  return row ? { ...row, familyId, userId } : null
}

export async function authorize(tx: Tx, scope: FamilyScope, full = true) {
  const { familyId, principal: { userId, sessionId } } = scope
  const access = await membership(tx, familyId, userId)
  if (!access || (full && !access.full)) throw missing()
  const session = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM auth_sessions WHERE id = ${sessionId}::uuid AND user_id = ${userId}::uuid
       AND revoked_at IS NULL AND expires_at > clock_timestamp() FOR SHARE`
  if (!session.length) throw missing()
  return access
}
