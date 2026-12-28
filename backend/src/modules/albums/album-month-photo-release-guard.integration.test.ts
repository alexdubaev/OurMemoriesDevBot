import { expect, test } from 'bun:test'
import { Client } from 'pg'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { requireIntegrationDatabaseUrl } from '../../test-support/integration-database'

const root = resolve(import.meta.dir, '../../../..')
const baseline = 'a18469ab8a54464d491659d849fcf286973fa9e4'
const approved = '29a4b9bc2e0ba3ab8365e51f14f09706d6537407'
// These two TEST-only migrations must not extend the production allowlist.
const testMigrations = [
  '20261228120000_gift_events:c11e0bffb13e3b2b842589e8673a7f3bef31ed1a9cdc45e867d59902b6dc0d75:4cb54e86ffb91b1cd61ab3e2608e7a7ddc38d18ae74cef121071cd5f068bcc00',
  '20261228180000_max_introduction:ecb39139e0629a4d72f2b6c9dbada31b9cbcfb18810636206c3f7e927b2fe9d1:a4fcfd71b5bbb88e95e97f6d69edcb8534731f8274245f9b0297c654156b5c10',
]
const migrationName = '20261105110000_album_month_photos'

test('S3 photo guard accepts only the exact 65/66/67/68/69/70 ledger and matching schema', async () => {
  const base = new URL(requireIntegrationDatabaseUrl()!)
  if (base.hostname !== '127.0.0.1' || !base.pathname.endsWith('_test')) throw Error('Isolated loopback test database required')
  const name = `s3_month_guard_${randomUUID().replaceAll('-', '')}_test`, url = new URL(base); url.pathname = `/${name}`
  const admin = new Client({ connectionString: base.toString() }); await admin.connect(); await admin.query(`CREATE DATABASE "${name}"`)
  const db = new Client({ connectionString: url.toString() }); await db.connect()
  const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' }); if (r.status !== 0) throw Error(r.stderr); return r.stdout }
  const paths = (rev: string) => git('ls-tree', '-r', '--name-only', rev, '--', 'backend/prisma/migrations/').trim().split('\n').filter(p => p.endsWith('/migration.sql')).sort()
  const catalog = (rev: string) => paths(rev).map(path => { const sql = git('show', `${rev}:${path}`).replaceAll('\r\n', '\n'); return `${path.split('/').at(-2)}:${createHash('sha256').update(sql).digest('hex')}:${createHash('sha256').update(sql.replaceAll('\n', '\r\n')).digest('hex')}` }).join('\n')
  const current = git('rev-parse', 'HEAD').trim(), oldCatalog = catalog(baseline), newCatalog = catalog(approved)
  const program = readFileSync(resolve(root, 'deploy/selectel/redeploy.sh'), 'utf8').replaceAll('\r\n', '\n').match(/MEMOLY_S3_MONTH_HISTORY_JS'\n([\s\S]*?)\nMEMOLY_S3_MONTH_HISTORY_JS/)?.[1]
  if (!program) throw Error('Actual month-photo release validator is missing')
  let cases = 0
  const check = (phase: string, candidate: string, accepted: boolean) => {
    const r = spawnSync('bun', ['-e', program], { cwd: root, env: { ...process.env, DATABASE_URL: url.toString(), MEMOLY_S3_MONTH_BASELINE: oldCatalog, MEMOLY_S3_MONTH_CANDIDATE: candidate, MEMOLY_S3_MONTH_PHASE: phase }, encoding: 'utf8', timeout: 20_000 })
    expect(r.error).toBeUndefined()
    if (accepted && r.status !== 0) throw Error(`guard rejected ${phase}: ${r.stdout}\n${r.stderr}`)
    expect(r.signal).toBeNull()
    expect(r.status).toBe(accepted ? 0 : 1)
    if (!accepted) expect(r.stderr).toBe('')
    cases++
  }
  const apply = async (rev: string, index: number) => {
    const path = paths(rev)[index]!, sql = git('show', `${rev}:${path}`).replaceAll('\r\n', '\n')
    await db.query(sql)
    await db.query('INSERT INTO _prisma_migrations (id,checksum,migration_name,finished_at,applied_steps_count) VALUES ($1,$2,$3,now(),1)', [randomUUID(), createHash('sha256').update(index % 2 ? sql.replaceAll('\n', '\r\n') : sql).digest('hex'), path.split('/').at(-2)])
  }
  try {
    expect(paths(baseline)).toHaveLength(65); expect(paths(approved)).toHaveLength(70)
    const candidate = catalog(current).split('\n')
    expect(paths(current)).toEqual([
      ...paths(approved),
      ...testMigrations.map(line => `backend/prisma/migrations/${line.split(':')[0]}/migration.sql`),
    ])
    expect(candidate).toHaveLength(72)
    expect(candidate).toEqual([...newCatalog.split('\n'), ...testMigrations])
    expect(paths(current)[65]!.split('/').at(-2)).toBe(migrationName)
    await db.query('CREATE TABLE _prisma_migrations (id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz, migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(), applied_steps_count integer NOT NULL DEFAULT 0)')
    for (let i = 0; i < 65; i++) await apply(baseline, i)
    check('pre-sql', newCatalog, true); check('complete', newCatalog, false)
    await db.query('ALTER TABLE album_entries ADD COLUMN month_cover_source_id text')
    check('pre-sql', newCatalog, false)
    await db.query('ALTER TABLE album_entries DROP COLUMN month_cover_source_id')
    const migrationPath = paths(current)[65]!, sql = git('show', `${current}:${migrationPath}`).replaceAll('\r\n', '\n')
    await db.query(sql)
    await db.query('INSERT INTO _prisma_migrations (id,checksum,migration_name,finished_at,applied_steps_count) VALUES ($1,$2,$3,now(),1)', [randomUUID(), createHash('sha256').update(sql).digest('hex'), migrationName])
    check('pre-sql', newCatalog, true); check('complete', newCatalog, false)
    check('complete', catalog('bfe8c30a31c61234b5b8a672c58b286bec650fe8'), true)
    await apply(current, 66)
    check('complete', catalog('d1cd8148073884a2fcadd7be778d6b6db84f05c7'), true)
    check('pre-sql', newCatalog, true); check('complete', newCatalog, false)
    await apply(current, 67)
    check('complete', catalog('d1cd8148073884a2fcadd7be778d6b6db84f05c7'), false)
    const sharesCatalog = catalog('853204333bbdb0ef2f6728ca4d1f8ccb55b43207')
    check('complete', sharesCatalog, true)
    await db.query('ALTER TABLE gifts DISABLE TRIGGER gifts_guest_reservation_fence')
    check('complete', sharesCatalog, false)
    await db.query('ALTER TABLE gifts ENABLE TRIGGER gifts_guest_reservation_fence')
    check('pre-sql', newCatalog, true); check('complete', newCatalog, false)
    await db.query('ALTER TABLE gift_shares ADD COLUMN circle_id uuid')
    check('pre-sql', newCatalog, false)
    await db.query('ALTER TABLE gift_shares DROP COLUMN circle_id')
    await apply(current, 68)
    check('complete', sharesCatalog, false)
    const wishlistCatalog = catalog('550922f04210c95ed415e986cb172eee123d8735')
    check('complete', wishlistCatalog, true)
    check('pre-sql', newCatalog, true); check('complete', newCatalog, false)
    await db.query('ALTER TABLE little_questions ADD COLUMN prompt_id text')
    check('pre-sql', newCatalog, false)
    await db.query('ALTER TABLE little_questions DROP COLUMN prompt_id')
    await apply(current, 69)
    check('complete', wishlistCatalog, false)
    check('complete', newCatalog, true)
    await db.query('ALTER TABLE little_questions ALTER COLUMN seen_ids DROP DEFAULT')
    check('complete', newCatalog, false)
    await db.query('ALTER TABLE little_questions ALTER COLUMN seen_ids SET DEFAULT ARRAY[]::text[]')
    check('complete', newCatalog.replace(/:[a-f0-9]{64}$/, ':' + '0'.repeat(64)), false)
    await db.query('CREATE TRIGGER unexpected_owner_change BEFORE INSERT ON free_wishlists FOR EACH ROW EXECUTE FUNCTION protect_guest_reservation()')
    check('complete', newCatalog, false)
    await db.query('DROP TRIGGER unexpected_owner_change ON free_wishlists')
    await db.query('DROP INDEX gift_shares_circle_id_identity_id_key')
    check('complete', newCatalog, false)
    await db.query('CREATE UNIQUE INDEX gift_shares_circle_id_identity_id_key ON gift_shares(circle_id, identity_id)')
    await db.query('ALTER TABLE little_questions ALTER COLUMN turn DROP NOT NULL')
    check('complete', newCatalog, false)
    await db.query('ALTER TABLE little_questions ALTER COLUMN turn SET NOT NULL')
    await db.query('ALTER TABLE gifts DISABLE TRIGGER gifts_guest_reservation_fence')
    check('complete', newCatalog, false)
    await db.query('ALTER TABLE gifts ENABLE TRIGGER gifts_guest_reservation_fence')
    check('pre-sql', newCatalog, true); check('complete', newCatalog, true)
    check('complete', catalog('bfe8c30a31c61234b5b8a672c58b286bec650fe8'), false)
    const realFence = await db.query("SELECT pg_get_functiondef('reject_legacy_month_source_replace_after_append()'::regprocedure) AS body")
    await db.query('CREATE OR REPLACE FUNCTION reject_legacy_month_source_replace_after_append() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$')
    check('complete', newCatalog, false)
    await db.query(realFence.rows[0].body)
    check('complete', newCatalog.replace(migrationName, '20990101000000_foreign'), false)
    check('unknown', newCatalog, false)
    await db.query('ALTER TABLE album_entries DROP CONSTRAINT album_entries_month_cover_source_id_fkey')
    await db.query('ALTER TABLE album_entries ADD CONSTRAINT album_entries_month_cover_source_id_fkey FOREIGN KEY (month_cover_source_id) REFERENCES album_entry_sources(id) ON DELETE CASCADE NOT VALID')
    check('complete', newCatalog, false)
    await db.query('ALTER TABLE album_entries DROP CONSTRAINT album_entries_month_cover_source_id_fkey')
    await db.query('ALTER TABLE album_entries ADD CONSTRAINT album_entries_month_cover_source_id_fkey FOREIGN KEY (month_cover_source_id) REFERENCES album_entry_sources(id) ON DELETE SET NULL')
    await db.query('DROP TRIGGER album_entries_legacy_clear_discussion ON album_entries')
    await db.query('CREATE TRIGGER album_entries_legacy_clear_discussion AFTER UPDATE OF title ON album_entries FOR EACH ROW EXECUTE FUNCTION protect_album_discussion_on_legacy_month_clear()')
    check('complete', newCatalog, false)
    await db.query('DROP TRIGGER album_entries_legacy_clear_discussion ON album_entries')
    await db.query('CREATE TRIGGER album_entries_legacy_clear_discussion BEFORE UPDATE OF title, caption, child_quote, category, date_value, date_precision ON album_entries FOR EACH ROW EXECUTE FUNCTION protect_album_discussion_on_legacy_month_clear()')
    await db.query('DROP TRIGGER album_source_operations_legacy_month_replace_fence ON album_source_operations')
    await db.query('CREATE TRIGGER album_source_operations_legacy_month_replace_fence AFTER DELETE ON album_source_operations FOR EACH ROW EXECUTE FUNCTION reject_legacy_month_source_replace_after_append()')
    check('complete', newCatalog, false)
    await db.query('DROP TRIGGER album_source_operations_legacy_month_replace_fence ON album_source_operations')
    await db.query('CREATE TRIGGER album_source_operations_legacy_month_replace_fence BEFORE INSERT ON album_source_operations FOR EACH ROW EXECUTE FUNCTION reject_legacy_month_source_replace_after_append()')
    await db.query('ALTER TABLE album_source_operations DISABLE TRIGGER album_source_operations_legacy_month_replace_fence')
    check('complete', newCatalog, false)
    await db.query('ALTER TABLE album_source_operations ENABLE TRIGGER album_source_operations_legacy_month_replace_fence')
    await db.query('DROP INDEX album_entry_sources_month_page_idx')
    check('complete', newCatalog, false)
    await db.query('CREATE INDEX album_entry_sources_month_page_idx ON album_entry_sources(entry_id, kind, position, id)')
    check('complete', oldCatalog, false)
    // Both phases must accept the restored schema before exercising TEST-only SQL.
    check('pre-sql', newCatalog, true); check('complete', newCatalog, true)
    for (const index of [70, 71]) {
      const unsupported = candidate.slice(0, index + 1).join('\n')
      check('pre-sql', unsupported, false)
      await apply(current, index)
      const { rows } = await db.query('SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name')
      expect(rows).toHaveLength(index + 1)
      for (const [i, row] of rows.entries()) {
        const [name, lf, crlf] = candidate[i]!.split(':')
        expect(row.migration_name).toBe(name)
        expect([lf, crlf]).toContain(row.checksum)
      }
      const schema = await db.query(`SELECT to_regclass('public.gift_events') IS NOT NULL AS gifts,
        to_regclass('public.max_introductions') IS NOT NULL AS introductions,
        to_regclass('public.max_metrics') IS NOT NULL AS metrics`)
      expect(schema.rows[0]).toEqual({ gifts: true, introductions: index === 71, metrics: index === 71 })
      for (const phase of ['pre-sql', 'complete']) {
        check(phase, unsupported, false)
        check(phase, newCatalog, false)
      }
    }
    console.log(`S3 photo release guard: ${cases} real PostgreSQL assertions across exact 65/66/67/68/69/70 states and rejected 71/72`)
  } finally { await db.end(); await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`); await admin.end() }
}, 300_000)
