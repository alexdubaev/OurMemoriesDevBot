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
const production = 'f826daf3bf1ce594cae86d95a7f48e609addc50c'
const photoBooksMigration = '20261230121500_photo_books:b308d75a43ea014c2458562ef4764a119bea7fa21c46da1ba3551aa1937185a5:cd8fd99b77c81af8b88f32c2f3e9cf2c54ed86952ac3604e6ddee4495c5fadd9'
// The two reviewed additions form one release. A 71-file candidate is never deployable.
const eventMigrations = [
  '20261228120000_gift_events:c11e0bffb13e3b2b842589e8673a7f3bef31ed1a9cdc45e867d59902b6dc0d75:4cb54e86ffb91b1cd61ab3e2608e7a7ddc38d18ae74cef121071cd5f068bcc00',
  '20261228180000_max_introduction:ecb39139e0629a4d72f2b6c9dbada31b9cbcfb18810636206c3f7e927b2fe9d1:a4fcfd71b5bbb88e95e97f6d69edcb8534731f8274245f9b0297c654156b5c10',
]
const migrationName = '20261105110000_album_month_photos'

test('S3 photo guard keeps legacy catalogs and gates 68 to 72 and 72 to 73 separately', async () => {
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
    const productionCatalog = catalog(production)
    expect(paths(production)).toHaveLength(72)
    expect(productionCatalog.split('\n')).toEqual([...newCatalog.split('\n'), ...eventMigrations])
    const candidate = catalog(current).split('\n')
    expect(paths(current)).toEqual([
      ...paths(production),
      `backend/prisma/migrations/${photoBooksMigration.split(':')[0]}/migration.sql`,
    ])
    expect(candidate).toHaveLength(73)
    expect(candidate).toEqual([...productionCatalog.split('\n'), photoBooksMigration])
    const release = productionCatalog
    const photoBooksRelease = candidate.join('\n')
    expect(paths(current)[65]!.split('/').at(-2)).toBe(migrationName)
    await db.query('CREATE TABLE _prisma_migrations (id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz, migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(), applied_steps_count integer NOT NULL DEFAULT 0)')
    for (let i = 0; i < 65; i++) await apply(baseline, i)
    check('pre-sql', release, false)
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
    check('pre-sql', release, false)
    check('complete', catalog('d1cd8148073884a2fcadd7be778d6b6db84f05c7'), true)
    check('pre-sql', newCatalog, true); check('complete', newCatalog, false)
    await apply(current, 67)
    check('complete', catalog('d1cd8148073884a2fcadd7be778d6b6db84f05c7'), false)
    const sharesCatalog = catalog('853204333bbdb0ef2f6728ca4d1f8ccb55b43207')
    check('complete', sharesCatalog, true)
    check('pre-sql', release, true)
    check('complete', release, false)
    check('pre-sql', photoBooksRelease, false); check('complete', photoBooksRelease, false)
    await db.query('ALTER TABLE gifts ADD COLUMN priority text')
    check('pre-sql', release, false)
    await db.query('ALTER TABLE gifts DROP COLUMN priority')
    check('pre-sql', release, true)
    await db.query('ALTER TABLE gifts DISABLE TRIGGER gifts_guest_reservation_fence')
    check('complete', sharesCatalog, false)
    await db.query('ALTER TABLE gifts ENABLE TRIGGER gifts_guest_reservation_fence')
    check('pre-sql', newCatalog, true); check('complete', newCatalog, false)
    await db.query('ALTER TABLE gift_shares ADD COLUMN circle_id uuid')
    check('pre-sql', newCatalog, false)
    await db.query('ALTER TABLE gift_shares DROP COLUMN circle_id')
    // Schema-68 writers use only these columns. Hold a real insert open while
    // each ALTER queues, then commit it and check what the new runtime sees.
    const { rows: [owner] } = await db.query(`WITH u AS (INSERT INTO users(updated_at) VALUES (now()) RETURNING id),
      f AS (INSERT INTO families(owner_user_id,name,timezone,updated_at) SELECT id,'Test','UTC',now() FROM u RETURNING id,owner_user_id),
      m AS (INSERT INTO family_members(family_id,user_id,role) SELECT id,owner_user_id,'full' FROM f RETURNING user_id),
      c AS (INSERT INTO children(family_id,display_name,updated_at) SELECT id,'Test',now() FROM f RETURNING id),
      a AS (INSERT INTO media_assets(family_id,uploader_id,purpose,media_kind,source_kind,original_key,declared_mime,byte_size,updated_at)
            SELECT id,owner_user_id,'gift','photo','upload','fixture/photo','image/jpeg',1,now() FROM f RETURNING id)
      SELECT f.id AS family,c.id AS child,m.user_id AS owner,a.id AS photo FROM f,c,m,a`)
    const shareId = randomUUID(), giftId = randomUUID()
    const writerDuring = async (index: 68 | 70) => {
      const writer = new Client({ connectionString: url.toString() })
      await writer.connect()
      try {
        await writer.query('BEGIN')
        if (index === 68) {
          await writer.query(`INSERT INTO gift_shares(id,token_hash,family_id,child_id,expires_at)
            VALUES ($1,'reviewed',$2,$3,now()+interval '1 day')`, [shareId, owner.family, owner.child])
        } else {
          await writer.query(`INSERT INTO gifts(id,family_id,child_id,title,url,photo_media_id,created_by_user_id,updated_at)
            VALUES ($1,$2,$3,'old writer','https://example.invalid',$4,$5,now())`,
            [giftId, owner.family, owner.child, owner.photo, owner.owner])
        }
        const { rows: [migration] } = await db.query('SELECT pg_backend_pid() AS pid')
        const pending = apply(current, index)
        const until = Date.now() + 5000
        let waiting = false
        try {
          while (Date.now() < until) {
            const result = await writer.query('SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS waiting', [migration.pid])
            if (result.rows[0].waiting) { waiting = true; break }
            await Bun.sleep(10)
          }
        } finally {
          await writer.query('COMMIT')
          await pending
        }
        expect(waiting).toBe(true)
      } finally { await writer.end() }
    }
    await writerDuring(68)
    expect((await db.query('SELECT circle_id FROM gift_shares WHERE id=$1', [shareId])).rows).toEqual([{ circle_id: null }])
    check('pre-sql', release, false)
    check('complete', sharesCatalog, false)
    const wishlistCatalog = catalog('550922f04210c95ed415e986cb172eee123d8735')
    check('complete', wishlistCatalog, true)
    check('pre-sql', newCatalog, true); check('complete', newCatalog, false)
    await db.query('ALTER TABLE little_questions ADD COLUMN prompt_id text')
    check('pre-sql', newCatalog, false)
    await db.query('ALTER TABLE little_questions DROP COLUMN prompt_id')
    await apply(current, 69)
    check('pre-sql', release, false)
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
    // Both legacy phases must still accept a restored schema 70.
    check('pre-sql', newCatalog, true); check('complete', newCatalog, true)
    for (const index of [70, 71]) {
      const partial = candidate.slice(0, 71).join('\n')
      check('pre-sql', partial, false)
      check('pre-sql', release, false)
      if (index === 70) await writerDuring(index)
      else await apply(current, index)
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
        check(phase, partial, false)
        check(phase, release, index === 71)
        check(phase, newCatalog, false)
      }
    }
    expect((await db.query('SELECT title,priority FROM gifts WHERE id=$1', [giftId])).rows)
      .toEqual([{ title: 'old writer', priority: 'normal' }])
    await db.query('INSERT INTO guest_reservations(gift_id,share_id,reserved_at) VALUES ($1,$2,now())', [giftId, shareId])
    await db.query('DELETE FROM guest_reservations WHERE gift_id=$1', [giftId])
    await db.query('INSERT INTO gift_plans(gift_id,family_gift_id) VALUES ($1,$1)', [giftId])
    await db.query("INSERT INTO gift_pledges(gift_id,guest_hash,name) VALUES ($1,'guest','synthetic')", [giftId])
    await expect(db.query('UPDATE gifts SET reserved_by_user_id=$2,reserved_at=now() WHERE id=$1', [giftId, owner.owner]))
      .rejects.toMatchObject({ code: '23514' })
    await expect(db.query('INSERT INTO guest_reservations(gift_id,share_id,reserved_at) VALUES ($1,$2,now())', [giftId, shareId]))
      .rejects.toMatchObject({ code: '23514' })
    await expect(db.query('DELETE FROM gifts WHERE id=$1', [giftId])).rejects.toMatchObject({ code: '23514' })
    expect((await db.query('SELECT gift_id FROM gift_pledges WHERE gift_id=$1', [giftId])).rowCount).toBe(1)
    for (const [change, restore] of [
      ['ALTER TABLE gifts DISABLE TRIGGER gift_commitment_guard', 'ALTER TABLE gifts ENABLE TRIGGER gift_commitment_guard'],
      ['ALTER TABLE guest_reservations DISABLE TRIGGER guest_commitment_guard', 'ALTER TABLE guest_reservations ENABLE TRIGGER guest_commitment_guard'],
      ['ALTER TABLE free_wishlists DISABLE TRIGGER free_commitment_guard', 'ALTER TABLE free_wishlists ENABLE TRIGGER free_commitment_guard'],
      ['ALTER TABLE max_metrics ALTER COLUMN actor TYPE varchar(50)', 'ALTER TABLE max_metrics ALTER COLUMN actor TYPE text'],
      ["ALTER TYPE user_role RENAME VALUE 'admin' TO 'changed'", "ALTER TYPE user_role RENAME VALUE 'changed' TO 'admin'"],
      ['DROP INDEX gift_pledges_whole_idx', 'CREATE UNIQUE INDEX gift_pledges_whole_idx ON gift_pledges(gift_id) WHERE amount IS NULL'],
      ['ALTER TABLE gift_plans DROP CONSTRAINT gift_plans_target_check', 'ALTER TABLE gift_plans ADD CONSTRAINT gift_plans_target_check CHECK (target BETWEEN 1 AND 999999999999)'],
      ["UPDATE _prisma_migrations SET applied_steps_count=0 WHERE migration_name='20261228180000_max_introduction'", 'UPDATE _prisma_migrations SET applied_steps_count=1'],
      ["UPDATE _prisma_migrations SET finished_at=null WHERE migration_name='20261228180000_max_introduction'", 'UPDATE _prisma_migrations SET finished_at=now() WHERE finished_at IS NULL'],
      ["UPDATE _prisma_migrations SET rolled_back_at=now() WHERE migration_name='20261228120000_gift_events'", 'UPDATE _prisma_migrations SET rolled_back_at=null'],
    ] as const) {
      await db.query(change)
      check('pre-sql', release, false)
      check('complete', release, false)
      await db.query(restore)
      check('complete', release, true)
    }
    const pledgeFence = await db.query("SELECT pg_get_functiondef('protect_gift_pledges()'::regprocedure) AS body")
    await db.query('CREATE OR REPLACE FUNCTION protect_gift_pledges() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$')
    check('complete', release, false)
    await db.query(pledgeFence.rows[0].body)
    for (const line of eventMigrations) {
      for (const digest of line.split(':').slice(1)) check('complete', release.replace(digest, '0'.repeat(64)), false)
    }
    check('complete', release + '\n20990101000000_other:' + '0'.repeat(64) + ':' + '1'.repeat(64), false)
    check('complete', release, true)
    check('pre-sql', photoBooksRelease, true); check('complete', photoBooksRelease, false)
    for (const digest of photoBooksMigration.split(':').slice(1)) {
      check('pre-sql', photoBooksRelease.replace(digest, '0'.repeat(64)), false)
    }
    await apply(current, 72)
    const { rows: applied } = await db.query('SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name')
    expect(applied).toHaveLength(73)
    for (const [i, row] of applied.entries()) {
      const [name, lf, crlf] = candidate[i]!.split(':')
      expect(row.migration_name).toBe(name)
      expect([lf, crlf]).toContain(row.checksum)
    }
    for (const phase of ['pre-sql', 'complete']) {
      check(phase, photoBooksRelease, true)
      check(phase, release, false)
      check(phase, photoBooksRelease + '\n20990101000000_other:' + '0'.repeat(64) + ':' + '1'.repeat(64), false)
    }
    await db.query("UPDATE _prisma_migrations SET applied_steps_count=0 WHERE migration_name='20261230121500_photo_books'")
    check('complete', photoBooksRelease, false)
    await db.query("UPDATE _prisma_migrations SET applied_steps_count=1 WHERE migration_name='20261230121500_photo_books'")
    check('complete', photoBooksRelease, true)
    await db.query('ALTER TABLE photo_books ADD COLUMN unexpected text')
    check('pre-sql', photoBooksRelease, false)
    check('complete', photoBooksRelease, false)
    console.log(`S3 photo release guard: ${cases} real PostgreSQL assertions across legacy and 68-to-73 states`)
  } finally { await db.end(); await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`); await admin.end() }
}, 300_000)
