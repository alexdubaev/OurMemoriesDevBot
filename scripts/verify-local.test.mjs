import { requireReview, installer, withBinding, parserOnly, settings, shareParser, shopReader, validSettings } from './release-risk.mjs'
import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync, copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bashExecutable, gitBashPath } from '../tests/bash-runtime.mjs'
import { browserSupportDependents, classifyChanges, webappTestSensitivity, executePlan, explainChanges, frontendPlan, planFor, selectProfile, validateFrontendScope } from './verify-local.mjs'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const frontendScopeCli = resolve(repositoryRoot, 'deploy/selectel/frontend-scope.sh')
const sha256 = (value) => createHash('sha256').update(value).digest('hex')

function createFrontendRangeFixture() {
  const root = mkdtempSync(resolve(tmpdir(), 'memoly-frontend-range-'))
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    if (result.status !== 0) throw new Error(result.stderr)
    return result.stdout.trim()
  }
  const put = (path, contents) => {
    const target = resolve(root, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, contents)
  }
  git('init', '-b', 'main')
  git('config', 'user.name', 'Frontend Scope Fixture')
  git('config', 'user.email', 'frontend-scope@example.invalid')
  for (const path of [
    'deploy/selectel/frontend-safe-paths.txt', 'deploy/selectel/frontend-scope.sh',
    'deploy/selectel/frontend-release.sh', 'scripts/verify-local.mjs',
  ]) {
    const destination = resolve(root, path)
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(resolve(repositoryRoot, path), destination)
  }
  put('webapp/src/features/feed/FeedPage.tsx', 'export const FeedPage = () => <main>before</main>\n')
  put('webapp/src/features/feed/presentation/memoly-feed.css', 'main { color: black; }\n')
  put('webapp/src/features/feed/video-lifecycle.ts', 'export const lifecycle = "before"\n')
  git('add', '.')
  git('commit', '-m', 'fixture base')
  const base = git('rev-parse', 'HEAD')
  put('webapp/src/features/feed/FeedPage.tsx', 'export const FeedPage = () => <main>reviewed UI</main>\n')
  put('webapp/src/features/feed/presentation/memoly-feed.css', 'main { color: navy; }\n')
  git('add', '.')
  git('commit', '-m', 'reviewed UI fixture')
  return { root, base, git, put }
}

function runFrontendScope(fixture, ...args) {
  return spawnSync(bashExecutable, [gitBashPath(resolve(fixture.root, 'deploy/selectel/frontend-scope.sh')), ...args], {
    cwd: fixture.root, encoding: 'utf8',
  })
}

describe('risk based verification', () => {
  test('frontend scope allows the feed stylesheet and family presentation while rejecting sensitive, unknown, and mixed changes', () => {
    expect(validateFrontendScope(['webapp/src/components/ui-v2/ChildHeaderV2.tsx'], { requireRuntime: true }).runtime).toBe(true)
    expect(validateFrontendScope(['webapp/src/features/feed/presentation/memoly-feed.css']).runtime).toBe(true)
    expect(validateFrontendScope(['webapp/src/features/family/family-hub.css']).runtime).toBe(true)
    expect(validateFrontendScope(['webapp/src/App.tsx']).runtime).toBe(true)
    expect(() => validateFrontendScope(['webapp/src/features/auth/SignIn.css'])).toThrow('sensitive or unknown')
    expect(validateFrontendScope(['webapp/src/features/feed/FeedPage.tsx']).runtime).toBe(true)
    expect(() => validateFrontendScope(['webapp/src/features/feed/video-lifecycle.ts'])).toThrow('sensitive or unknown')
    expect(() => validateFrontendScope(['webapp/src/platform/media/use-private-image-url.ts'])).toThrow('sensitive or unknown')
    expect(() => validateFrontendScope(['webapp/src/features/home/Widget.svg'])).toThrow('unknown path requires FULL')
    expect(validateFrontendScope(['webapp/src/main.tsx']).runtime).toBe(true)
    expect(validateFrontendScope(['webapp/src/platform/reaction-haptics.ts']).runtime).toBe(true)
    expect(validateFrontendScope(['webapp/src/features/family/model.ts']).runtime).toBe(true)
    expect(validateFrontendScope([
      'webapp/src/features/feed/presentation/memoly-feed.css',
      'webapp/src/features/feed/FeedPage.tsx',
    ]).runtime).toBe(true)
    expect(() => validateFrontendScope(['docs/release.md'])).toThrow('production frontend input')
    expect(() => validateFrontendScope(['deploy/selectel/ci-release.sh'])).toThrow('sensitive or unknown')
  })

  test('shared range verifier accepts CSS automatically, requires exact R receipts, rejects stale and D ranges', { timeout: 30_000 }, () => {
    const fixture = createFrontendRangeFixture()
    let reviewDirectory
    try {
      fixture.put('webapp/src/features/feed/FeedPage.tsx', 'export const FeedPage = () => <main>before</main>\n')
      fixture.git('add', '.')
      fixture.git('commit', '-m', 'CSS only')
      let candidate = fixture.git('rev-parse', 'HEAD')
      const cssOnly = runFrontendScope(fixture, 'verify', fixture.base, candidate, 'local')
      expect(cssOnly.status).toBe(0, cssOnly.stderr)

      fixture.put('webapp/src/features/feed/FeedPage.tsx', 'export const FeedPage = () => <main>reviewed UI</main>\n')
      fixture.git('add', '.')
      fixture.git('commit', '-m', 'review-required TSX')
      candidate = fixture.git('rev-parse', 'HEAD')
      const missing = runFrontendScope(fixture, 'verify', fixture.base, candidate, 'local')
      expect(missing.status).not.toBe(0)
      expect(missing.stderr).toContain('REVIEW_REQUIRED')

      const inspection = runFrontendScope(fixture, 'inspect', fixture.base, candidate)
      expect(inspection.status).toBe(0, inspection.stderr)
      const values = Object.fromEntries(inspection.stdout.trim().split(/\r?\n/).map((line) => line.split('=')))
      const fingerprint = values.FINGERPRINT
      reviewDirectory = mkdtempSync(resolve(tmpdir(), 'memoly-frontend-receipts-'))
      const report = 'Independent technical review\nChanged hunks checked\nImports, contracts, auth, access, media, storage, lifecycle, API and business rules checked\nBackend compatibility checked\nDecision: FRONTEND for the exact client UI range.\n'
      const reportSha = sha256(report)
      writeFileSync(resolve(reviewDirectory, `${fingerprint}.report`), report)
      writeFileSync(resolve(reviewDirectory, `${fingerprint}.receipt`), [
        'MEMOLY_FRONTEND_REVIEW=1', `BASE_SHA=${values.BASE_SHA}`, `CANDIDATE_TREE=${values.CANDIDATE_TREE}`,
        `DIFF_SHA256=${values.DIFF_SHA256}`, `POLICY_SHA256=${values.POLICY_SHA256}`,
        'REVIEWER_ID=independent-reviewer', 'DECISION=FRONTEND', `REPORT_SHA256=${reportSha}`, `FINGERPRINT=${fingerprint}`, '',
      ].join('\n'))
      const accepted = runFrontendScope(fixture, 'verify', fixture.base, candidate, 'local', gitBashPath(reviewDirectory))
      expect(accepted.status).toBe(0, accepted.stderr)
      expect(accepted.stdout).toContain(`reviewer=independent-reviewer`)

      const reportFile = resolve(reviewDirectory, `${fingerprint}.report`)
      writeFileSync(reportFile, `${report}tampered\n`)
      const tampered = runFrontendScope(fixture, 'verify', fixture.base, candidate, 'local', gitBashPath(reviewDirectory))
      expect(tampered.status).not.toBe(0)
      expect(tampered.stderr).toContain('report digest does not match receipt')
      writeFileSync(reportFile, report)

      const fakeServerRoot = spawnSync(bashExecutable, [gitBashPath(resolve(fixture.root, 'deploy/selectel/frontend-scope.sh')), 'verify', fixture.base, candidate, 'server'], {
        cwd: fixture.root, encoding: 'utf8', env: { ...process.env, FRONTEND_REVIEW_ROOT: reviewDirectory },
      })
      expect(fakeServerRoot.status).not.toBe(0)
      expect(fakeServerRoot.stderr).toContain('protected frontend review store is unavailable')
      expect(fakeServerRoot.stdout).not.toContain('REVIEW_OK')

      fixture.put('webapp/src/features/feed/FeedPage.tsx', 'export const FeedPage = () => <main>changed after review</main>\n')
      fixture.git('add', '.')
      fixture.git('commit', '-m', 'stale the receipt')
      const staleCandidate = fixture.git('rev-parse', 'HEAD')
      const stale = runFrontendScope(fixture, 'verify', fixture.base, staleCandidate, 'local', gitBashPath(reviewDirectory))
      expect(stale.status).not.toBe(0)
      expect(stale.stderr).toContain('REVIEW_REQUIRED')

      fixture.put('webapp/src/features/feed/video-lifecycle.ts', 'export const lifecycle = "changed"\n')
      fixture.git('add', '.')
      fixture.git('commit', '-m', 'sensitive video lifecycle change')
      const sensitiveCandidate = fixture.git('rev-parse', 'HEAD')
      const sensitive = runFrontendScope(fixture, 'verify', fixture.base, sensitiveCandidate, 'local', gitBashPath(reviewDirectory))
      expect(sensitive.status).not.toBe(0)
      expect(sensitive.stderr).toContain('requires FULL')
    } finally {
      if (reviewDirectory) rmSync(reviewDirectory, { recursive: true, force: true })
      rmSync(fixture.root, { recursive: true, force: true })
    }
  })

  test('range risk checks allow a UI revert while runtime eligibility uses the active frontend base', { timeout: 30_000 }, () => {
    const fixture = createFrontendRangeFixture()
    let reviewDirectory
    try {
      fixture.git('checkout', '-b', 'backend-and-frontend', fixture.base)
      fixture.put('docs/release.md', 'backend-only release note\n')
      fixture.git('add', '.')
      fixture.git('commit', '-m', 'backend range has no frontend change')
      const backendBase = fixture.git('rev-parse', 'HEAD')

      fixture.put('webapp/src/features/feed/FeedPage.tsx', 'export const FeedPage = () => <main>active frontend</main>\n')
      fixture.git('add', '.')
      fixture.git('commit', '-m', 'active frontend presentation')
      const frontendBase = fixture.git('rev-parse', 'HEAD')

      fixture.put('webapp/src/features/feed/FeedPage.tsx', 'export const FeedPage = () => <main>before</main>\n')
      fixture.git('add', '.')
      fixture.git('commit', '-m', 'revert to backend frontend presentation')
      const candidate = fixture.git('rev-parse', 'HEAD')

      const backendRange = runFrontendScope(fixture, 'verify', backendBase, candidate, 'local')
      expect(backendRange.status).toBe(0, backendRange.stderr)
      const missingActiveReview = runFrontendScope(fixture, 'verify', frontendBase, candidate, 'local')
      expect(missingActiveReview.status).not.toBe(0)
      expect(missingActiveReview.stderr).toContain('REVIEW_REQUIRED')

      const inspection = runFrontendScope(fixture, 'inspect', frontendBase, candidate)
      expect(inspection.status).toBe(0, inspection.stderr)
      const values = Object.fromEntries(inspection.stdout.trim().split(/\r?\n/).map((line) => line.split('=')))
      reviewDirectory = mkdtempSync(resolve(tmpdir(), 'memoly-frontend-revert-review-'))
      const report = 'Independent review: exact frontend revert hunks checked; no auth, access, media, storage, lifecycle, API, business-rule, or backend compatibility risk.\n'
      const reportSha = sha256(report)
      writeFileSync(resolve(reviewDirectory, `${values.FINGERPRINT}.report`), report)
      writeFileSync(resolve(reviewDirectory, `${values.FINGERPRINT}.receipt`), [
        'MEMOLY_FRONTEND_REVIEW=1', `BASE_SHA=${values.BASE_SHA}`, `CANDIDATE_TREE=${values.CANDIDATE_TREE}`,
        `DIFF_SHA256=${values.DIFF_SHA256}`, `POLICY_SHA256=${values.POLICY_SHA256}`,
        'REVIEWER_ID=independent-reviewer', 'DECISION=FRONTEND', `REPORT_SHA256=${reportSha}`, `FINGERPRINT=${values.FINGERPRINT}`, '',
      ].join('\n'))
      const reviewedRevert = runFrontendScope(fixture, 'verify', frontendBase, candidate, 'local', gitBashPath(reviewDirectory))
      expect(reviewedRevert.status).toBe(0, reviewedRevert.stderr)
    } finally {
      if (reviewDirectory) rmSync(reviewDirectory, { recursive: true, force: true })
      rmSync(fixture.root, { recursive: true, force: true })
    }
  })

  test('raw range modes accept regular asset edits and reject same-mode symlink target edits', () => {
    const fixture = createFrontendRangeFixture()
    try {
      fixture.put('webapp/src/assets/ordinary.webp', 'regular asset v1\n')
      fixture.git('add', '.')
      fixture.git('commit', '-m', 'add regular asset')
      const regularBase = fixture.git('rev-parse', 'HEAD')
      fixture.put('webapp/src/assets/ordinary.webp', 'regular asset v2\n')
      fixture.git('add', '.')
      fixture.git('commit', '-m', 'edit regular asset')
      const regularCandidate = fixture.git('rev-parse', 'HEAD')
      const regularEdit = runFrontendScope(fixture, 'verify', regularBase, regularCandidate, 'local')
      expect(regularEdit.status).toBe(0, regularEdit.stderr)

      const symlinkPath = 'webapp/public/assets/allowlisted.webp'
      const hashBlob = (contents) => {
        const result = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: fixture.root, input: contents, encoding: 'utf8' })
        expect(result.status).toBe(0, result.stderr)
        return result.stdout.trim()
      }
      fixture.git('update-index', '--add', '--cacheinfo', `120000,${hashBlob('../../outside-first.webp')},${symlinkPath}`)
      fixture.git('commit', '-m', 'fixture baseline contains allowlisted symlink')
      const symlinkBase = fixture.git('rev-parse', 'HEAD')
      fixture.git('update-index', '--add', '--cacheinfo', `120000,${hashBlob('../../outside-second.webp')},${symlinkPath}`)
      fixture.git('commit', '-m', 'change existing symlink target')
      const symlinkCandidate = fixture.git('rev-parse', 'HEAD')

      const symlinkEdit = runFrontendScope(fixture, 'verify', symlinkBase, symlinkCandidate, 'local')
      expect(symlinkEdit.status).not.toBe(0)
      expect(symlinkEdit.stderr).toContain('non-regular changed inputs')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  })

  test('frontend journey test stages require an executed passing Playwright case', () => {
    const [pass] = executePlan([['Browser journey webapp/e2e/memoly-v4.spec.ts', ['fake', []]]], () => ({
      status: 0, stdout: 'Running 1 test using 1 worker\n  1 passed (2.1s)\n',
    }))
    expect(pass?.status).toBe(0)
    const [skip] = executePlan([['Browser journey webapp/e2e/memoly-v4.spec.ts', ['fake', []]]], () => ({
      status: 0, stdout: 'Running 1 test using 1 worker\n  1 skipped\n  0 passed (2.1s)\n',
    }))
    expect(skip?.status).toBe(1)
    expect(skip?.error).toContain('skipped or unrun required journeys')
  })

  test('cosmetic and documentation diffs select FAST', () => {
    expect(classifyChanges(['webapp/src/styles.css'])).toBe('fast')
    expect(classifyChanges(['docs/release.md'])).toBe('fast')
    expect(classifyChanges(['deploy/selectel/README.md'])).toBe('fast')
    expect(classifyChanges(['webapp/src/assets/family-icon.webp'])).toBe('fast')
    expect(classifyChanges(['website/public/assets/brand-mark.png'])).toBe('fast')
    expect(classifyChanges(['unknown/icon.webp'])).toBe('review-required')
  })

  test('ordinary UI selects STANDARD, auth requires FULL, and unknown paths require review', () => {
    expect(classifyChanges(['webapp/src/components/FamilyCard.tsx'])).toBe('standard')
    expect(classifyChanges(['webapp/src/features/feed/FeedPage.tsx'])).toBe('standard')
    expect(classifyChanges(['webapp/src/features/family/FamilyHubPage.tsx'])).toBe('standard')
    expect(classifyChanges(['webapp/src/App.tsx'])).toBe('standard')
    expect(classifyChanges(['backend/src/modules/auth/session.ts'])).toBe('full')
    expect(classifyChanges(['unclassified/build-input.bin'])).toBe('review-required')
    expect(classifyChanges(['deploy/selectel/frontend-safe-paths.txt'])).toBe('full')
    expect(classifyChanges(['deploy/selectel/frontend-scope.sh'])).toBe('full')
  })

  test('unknown paths mixed with known paths and auth-like CSS keep the conservative boundaries', () => {
    expect(classifyChanges(['docs/change.md', 'unknown/new-format.bin'])).toBe('review-required')
    expect(classifyChanges(['webapp/src/auth.css'])).toBe('fast')
    expect(classifyChanges(['webapp/src/features/auth/provider.tsx'])).toBe('full')
    expect(classifyChanges(['backend/src/modules/memories/delete.ts'])).toBe('full')
    expect(classifyChanges(['backend/src/db.ts'])).toBe('full')
    expect(classifyChanges(['backend/src/modules/users/profile.ts'])).toBe('full')
    expect(classifyChanges(['backend/src/modules/memories/read-model.ts'])).toBe('full')
    expect(classifyChanges(['backend/src/modules/memories/presentation.ts'])).toBe('full')
    expect(classifyChanges(['packages/new-package/src/index.ts'])).toBe('full')
    expect(classifyChanges(['scripts/repo-env.mjs'])).toBe('full')
  })

  test('reviewed exact configuration metadata requires FULL without accepting adjacent unknown files', () => {
    const paths = ['.env.example', 'assets/manifest.json', 'webapp/e2e/album-social.playwright.config.ts',
      'webapp/e2e/telegram-auth-only.playwright.config.ts']
    for (const path of paths) {
      expect(explainChanges([path]).reasons).toEqual([expect.objectContaining({ path, profile: 'full', rule: 'reviewed-exact-critical-path' })])
      for (const requested of ['fast', 'standard']) {
        expect(() => selectProfile({ paths: [path], requested })).toThrow('Profile downgrade refused')
      }
    }
    for (const path of ['assets/other-manifest.json', '.env.example.next', 'webapp/e2e/new-journey.playwright.config.ts',
      'webapp/e2e/telegram-auth-next.playwright.config.ts']) {
      expect(classifyChanges([path])).toBe('review-required')
      expect(() => selectProfile({ paths: [...paths, path], requested: 'full', reason: 'Explicit full request' })).toThrow('REVIEW_REQUIRED')
    }
  })

  test('autopilot notes and state data are FAST while executable autopilot tooling keeps its classification', () => {
    for (const path of ['.autopilot/PROGRESS.md', '.autopilot/state.js', '.autopilot/2026-11-21-new-run/state.js',
      '.autopilot/2026-11-21-new-run/tickets/01-task.md', '.autopilot/2026-11-21-new-run/notes.txt']) {
      expect(explainChanges([path]).reasons).toEqual([expect.objectContaining({ path, profile: 'fast', rule: 'autopilot-metadata' })])
    }
    expect(explainChanges(['.autopilot/dashboard.html']).reasons[0]).toMatchObject({ profile: 'full', rule: 'reviewed-exact-critical-path' })
    for (const path of ['.autopilot/ap.py', '.autopilot/index.html', '.autopilot/new-runner.js', '.autopilot/run/state.js.bak']) {
      expect(classifyChanges([path])).toBe('review-required')
    }
    for (const path of ['.autopilot/package.json', '.autopilot/run/ci.yml', '.autopilot/tsconfig.json']) {
      expect(classifyChanges([path])).toBe('full')
    }
    expect(classifyChanges(['.autopilot/state.js', 'webapp/src/features/feed/FeedPage.tsx'])).toBe('standard')
    expect(classifyChanges(['.autopilotx/state.js'])).toBe('review-required')
    expect(classifyChanges(['nested/.autopilot/state.js'])).toBe('review-required')
  })

  test('the deployed private media worker always requires FULL and rejects a frontend-only release', () => {
    const path = 'webapp/public/private-media-sw.js'
    expect(classifyChanges([path])).toBe('full')
    expect(() => validateFrontendScope([path])).toThrow('sensitive or unknown')
    expect(classifyChanges([path + '.other'])).toBe('review-required')
  })

  test('package-local unit tests follow their package, sensitive ones and root release-guard tests stay FULL', () => {
    expect(explainChanges(['webapp/tests/albums-layout.test.ts']).reasons[0]).toMatchObject({ profile: 'standard', rule: 'scoped-package-source' })
    expect(classifyChanges(['website/tests/boundary.test.ts'])).toBe('standard')
    // Tests and helpers that reach always-FULL sources or browser-test infrastructure keep FULL.
    for (const path of ['webapp/tests/http-client-retry-after.test.ts', 'webapp/tests/avatar-resource-pool.test.ts',
      'webapp/tests/gifts-scope.test.ts', 'webapp/tests/composer-child-tags.test.tsx', 'webapp/tests/indexeddb-fake.ts',
      'webapp/tests/e2e-database-guard.test.ts', 'webapp/tests/removed-subject.test.ts', 'webapp/tests/pwa-runtime-journal.test.ts']) {
      expect(explainChanges([path]).reasons[0]).toMatchObject({ profile: 'full', rule: 'sensitive-test-dependency' })
    }
    expect(classifyChanges(['webapp/tests/helpers/session-fake.ts'])).toBe('full')
    for (const path of ['webapp/tests/private-cache.test.ts', 'webapp/tests/private-media-sw.test.ts', 'webapp/tests/max-auth-epoch.test.ts',
      'webapp/tests/family-invite-links.test.ts', 'webapp/tests/feed-poster-cache.test.ts', 'webapp/tests/app-host-auth-race.test.tsx']) {
      expect(explainChanges([path]).reasons[0]).toMatchObject({ profile: 'full', rule: 'sensitive-frontend-path' })
    }
    expect(explainChanges(['tests/selectel-release-exit.test.mjs']).reasons[0]).toMatchObject({ profile: 'full', rule: 'critical-path' })
    expect(classifyChanges(['packages/contracts/tests/media.test.ts'])).toBe('full')
    expect(classifyChanges(['deploy/selectel/control/tests/sampler_test.py'])).toBe('full')
    const helper = planFor('standard', ['webapp/tests/indexeddb-fake.ts'])
    expect(helper.map(([name]) => name)).toContain('Web app unit tests')
    const single = planFor('standard', ['webapp/tests/albums-layout.test.ts'])
    expect(single.map(([name]) => name)).toContain('Changed web app unit tests')
    expect(single.map(([name]) => name)).not.toContain('Web app unit tests')
  })

  test('browser support files run the journeys that load them and shared inputs plan the complete FULL portfolio', () => {
    expect(explainChanges(['webapp/e2e/fixed-carousel.harness.tsx']).reasons[0]).toMatchObject({ profile: 'standard', rule: 'browser-test-support' })
    const journeys = planFor('standard', ['webapp/e2e/fixed-carousel.harness.tsx'])
      .filter(([name]) => name.startsWith('Browser journey')).map(([name]) => name)
    expect(journeys).toEqual(expect.arrayContaining([
      'Browser journey webapp/e2e/fixed-carousel.spec.ts',
      'Browser journey webapp/e2e/fullscreen-swipe.spec.ts',
    ]))
    expect(() => selectProfile({ paths: ['webapp/e2e/fixtures/albums.ts'], requested: 'fast' })).toThrow('Profile downgrade refused')
    expect(explainChanges(['webapp/e2e/helpers/postgres-readiness.ts']).reasons[0]).toMatchObject({ profile: 'full', rule: 'shared-browser-test-input' })
    const unmapped = explainChanges(['webapp/e2e/helpers/images.ts']).reasons[0]
    expect(unmapped).toMatchObject({ profile: 'full', rule: 'shared-browser-test-input' })
    const full = planFor('full', ['webapp/e2e/helpers/images.ts'])
    expect(full.map(([name]) => name)).toContain('MAX Web/PWA browser journeys')
    expect(full.map(([name]) => name)).not.toContain('Browser journey webapp/e2e/critical-smoke.spec.ts')
    expect(classifyChanges(['webapp/e2e/env.ts'])).toBe('review-required')
  })

  test('web app test sensitivity follows helpers to the tests that use them', () => {
    const root = mkdtempSync(resolve(tmpdir(), 'memoly-webapp-tests-'))
    const put = (path, contents) => {
      const target = resolve(root, path)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, contents)
    }
    try {
      put('webapp/tests/helpers/fake.ts', 'export const fake = 1\n')
      put('webapp/tests/private-thing.test.ts', "import { fake } from './helpers/fake'\n")
      put('webapp/tests/layout.test.ts', "import { layout } from '@/layout'\n")
      put('webapp/tests/helpers/other.ts', 'export const other = 1\n')
      put('webapp/tests/plain.test.ts', "import { other } from './helpers/other'\n")
      put('webapp/src/layout.ts', 'export const layout = 1\n')
      expect(webappTestSensitivity('webapp/tests/helpers/fake.ts', root)).toContain('webapp/tests/private-thing.test.ts')
      expect(webappTestSensitivity('webapp/tests/helpers/other.ts', root)).toBeNull()
      expect(webappTestSensitivity('webapp/tests/gone.test.ts', root)).toContain('Removed')
      put('webapp/tests/dynamic.test.ts', 'const name = "x"\nawait import(`../src/${name}`)\n')
      expect(webappTestSensitivity('webapp/tests/dynamic.test.ts', root)).toContain('Unresolved local reference')
      put('webapp/tests/missing.test.ts', "import { gone } from '../src/not-there'\n")
      expect(webappTestSensitivity('webapp/tests/missing.test.ts', root)).toContain('Unresolved local reference')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('browser support dependency search follows same-folder imports, shared inputs and unused files', () => {
    const root = mkdtempSync(resolve(tmpdir(), 'memoly-e2e-support-'))
    const put = (path, contents) => {
      const target = resolve(root, path)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, contents)
    }
    try {
      put('webapp/e2e/fixtures/a.ts', 'export const a = 1\n')
      put('webapp/e2e/fixtures/b.ts', "export * from './a'\n")
      put('webapp/e2e/x.spec.ts', "import { a } from './fixtures/a'\n")
      put('webapp/e2e/y.spec.ts', "import { a } from './fixtures/b'\n")
      put('webapp/e2e/fixtures/unused.ts', 'export const unused = 1\n')
      put('webapp/e2e/helpers/shared.ts', 'export const shared = 1\n')
      put('webapp/e2e/global-setup.mjs', "import './helpers/shared.ts'\n")
      expect(browserSupportDependents('webapp/e2e/fixtures/a.ts', root)).toEqual({
        specs: ['webapp/e2e/x.spec.ts', 'webapp/e2e/y.spec.ts'], shared: null,
      })
      expect(browserSupportDependents('webapp/e2e/fixtures/unused.ts', root)).toEqual({ specs: [], shared: null })
      expect(browserSupportDependents('webapp/e2e/helpers/shared.ts', root).shared).toBe('webapp/e2e/global-setup.mjs')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('a requested profile cannot lower the inferred minimum', () => {
    expect(() => selectProfile({ paths: ['backend/src/modules/auth/login.ts'], requested: 'fast' }))
      .toThrow('Profile downgrade refused')
    expect(() => selectProfile({ paths: ['webapp/src/ui.css'], requested: 'full' })).toThrow('--reason')
    expect(selectProfile({ paths: ['webapp/src/ui.css'], requested: 'full', reason: 'Owner explicitly requested the FULL profile' }).profile).toBe('full')
    expect(selectProfile({ paths: ['backend/src/modules/auth/login.ts'], requested: 'full' }).profile).toBe('full')
  })

  test('journal stays FAST and the invited-family UI range stays STANDARD with explained paths', () => {
    expect(classifyChanges(['.autopilot/PROGRESS.md'])).toBe('fast')
    const paths = ['.autopilot/PROGRESS.md', 'webapp/src/features/family/FamilyGuide.tsx', 'webapp/src/App.tsx', 'webapp/e2e/max-family-audit.max-e2e.ts']
    const selected = selectProfile({ paths })
    expect(selected.profile).toBe('standard')
    expect(selected.reasons.find((item) => item.path === '.autopilot/PROGRESS.md')?.profile).toBe('fast')
    expect(selected.reasons.find((item) => item.path === 'webapp/src/App.tsx')?.profile).toBe('standard')
    const critical = selectProfile({ paths: [...paths, 'tests/selectel-release-exit.test.mjs'] })
    expect(critical.required).toBe('full')
    expect(critical.reasons.find((item) => item.path === 'tests/selectel-release-exit.test.mjs')?.rule).toBe('critical-path')
  })

  test('unknown scope blocks every explicit profile and mixed critical changes before a plan can execute', () => {
    for (const paths of [[], ['unknown/build.bin'], ['webapp/src/new-format.bin'], ['unknown/new-runner.js'], ['unknown/build.bin', 'backend/src/modules/auth/session.ts']]) {
      expect(classifyChanges(paths)).toBe('review-required')
      for (const requested of [undefined, 'fast', 'standard', 'full']) {
        expect(() => selectProfile({ paths, requested, reason: 'Explicit full request' })).toThrow('REVIEW_REQUIRED')
      }
    }
    expect(() => planFor('review-required', ['unknown/build.bin'])).toThrow('REVIEW_REQUIRED')
  })

  test('STANDARD runs exact changed browser specs using their real configs without portfolio filtering', () => {
    const paths = ['.autopilot/PROGRESS.md', 'webapp/src/features/family/FamilyGuide.tsx', 'webapp/e2e/max-family-audit.max-e2e.ts', 'webapp/e2e/control-browser-link.spec.ts', 'webapp/e2e/children.spec.ts', 'webapp/e2e/comments.spec.ts']
    const commands = planFor('standard', paths).filter(([name]) => name.startsWith('Browser journey'))
    expect(commands.map(([, [, args]]) => args)).toEqual([
      ['run', '--cwd', 'webapp', 'e2e', '--config=e2e/comments.playwright.config.ts', 'e2e/comments.spec.ts'],
      ['run', '--cwd', 'webapp', 'e2e', '--config=playwright.control.config.ts', 'e2e/control-browser-link.spec.ts'],
      ['run', '--cwd', 'webapp', 'e2e', '--config=playwright.max.config.ts', 'e2e/children.spec.ts'],
      ['run', '--cwd', 'webapp', 'e2e', '--config=e2e/max-family-audit.playwright.config.ts', 'e2e/max-family-audit.max-e2e.ts'],
    ].sort((a, b) => a.at(-1).localeCompare(b.at(-1))))
    expect(commands.flatMap(([, [, args]]) => args).some((arg) => arg.includes('--grep') || arg === 'e2e:webapp:max')).toBe(false)
  })

  test('STANDARD ignores deleted specs, runs renamed specs once and blocks unmapped browser configs', () => {
    const fixture = mkdtempSync(resolve(tmpdir(), 'memoly-browser-plan-'))
    const put = (path) => { mkdirSync(dirname(resolve(fixture, path)), { recursive: true }); writeFileSync(resolve(fixture, path), '// fixture\n') }
    try {
      put('webapp/e2e/new-name.spec.ts')
      expect(() => planFor('standard', ['webapp/e2e/new-name.spec.ts'], undefined, fixture)).toThrow('REVIEW_REQUIRED')
      expect(() => planFor('full', ['webapp/e2e/new-name.spec.ts'], undefined, fixture)).toThrow('REVIEW_REQUIRED')
      put('webapp/e2e/new-name.playwright.config.ts')
      const plan = planFor('standard', ['webapp/e2e/old-name.spec.ts', 'webapp/e2e/new-name.spec.ts', 'webapp/e2e/new-name.spec.ts'], undefined, fixture)
      const journeys = plan.filter(([name]) => name.startsWith('Browser journey'))
      expect(journeys).toHaveLength(1)
      expect(journeys[0][1][1]).toContain('e2e/new-name.spec.ts')
      expect(journeys[0][1][1]).not.toContain('e2e/old-name.spec.ts')
      rmSync(resolve(fixture, 'webapp/e2e/new-name.spec.ts'))
      expect(planFor('standard', ['webapp/e2e/new-name.spec.ts'], undefined, fixture).some(([name]) => name.startsWith('Browser journey'))).toBe(false)
    } finally { rmSync(fixture, { recursive: true, force: true }) }
  })

  test('FULL retains its portfolio and includes the complete changed family spec outside MAX-FULL grep', () => {
    const commands = planFor('full', ['webapp/e2e/max-family-audit.max-e2e.ts'])
    expect(commands.some(([, [, args]]) => args.includes('e2e:webapp:max'))).toBe(true)
    expect(commands.find(([name]) => name === 'Browser journey webapp/e2e/max-family-audit.max-e2e.ts')?.[1][1]).toEqual([
      'run', '--cwd', 'webapp', 'e2e', '--config=e2e/max-family-audit.playwright.config.ts', 'e2e/max-family-audit.max-e2e.ts',
    ])
  })

  test('FULL and carousel rendering changes run both complete carousel journeys once', () => {
    const requested = 'webapp/e2e/fullscreen-swipe.spec.ts'
    const full = planFor('full', [requested])
    const frontend = frontendPlan(['webapp/src/features/feed/presentation/memoly-feed.css'], 'base', [requested], ['one test'])
    const expected = ['fixed-carousel', 'fullscreen-swipe'].map((name) => [
      'run', '--cwd', 'webapp', 'e2e', `--config=e2e/${name}.playwright.config.ts`, `e2e/${name}.spec.ts`,
    ])
    for (const plan of [full, frontend]) {
      expect(plan.filter(([name]) => /fixed-carousel|fullscreen-swipe/.test(name)).map(([, [, args]]) => args)).toEqual(expected)
    }
  })

  test('FAST builds production UI when CSS changes but docs-only checks stay lightweight', () => {
    const docs = planFor('fast', ['docs/release.md'])
    const css = planFor('fast', ['webapp/src/styles.css'])
    const icon = planFor('fast', ['webapp/src/assets/family-icon.webp'])
    const websiteIcon = planFor('fast', ['website/public/assets/brand-mark.png'])
    expect(docs.some(([name]) => name.includes('production build'))).toBe(false)
    expect(css.some(([name]) => name.includes('production build'))).toBe(true)
    expect(icon.some(([name]) => name.includes('Frontend production build'))).toBe(true)
    expect(websiteIcon.some(([name]) => name.includes('Website production build'))).toBe(true)
  })

  test('FAST plans one production build when a surface has both styles and raster assets', () => {
    const webapp = planFor('fast', ['webapp/src/x.css', 'webapp/public/assets/x.webp'])
    const website = planFor('fast', ['website/src/x.css', 'website/public/assets/x.webp'])
    expect(webapp.filter(([, [command, args]]) => command === 'bun' && args.join(' ') === 'run build:webapp')).toHaveLength(1)
    expect(website.filter(([, [command, args]]) => command === 'bun' && args.join(' ') === 'run build:website')).toHaveLength(1)
  })

  test('STANDARD targets only current backend and webapp tests after deletion or rename', () => {
    const fixture = mkdtempSync(resolve(tmpdir(), 'memoly-standard-test-discovery-'))
    const put = (path) => {
      const target = resolve(fixture, path)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, 'test("fixture", () => {})\n')
    }
    try {
      put('backend/src/modules/demo/old.test.ts')
      put('webapp/tests/old.test.tsx')
      const backendOnly = planFor('standard', ['backend/src/modules/demo/old.test.ts'], undefined, fixture)
      const webappOnly = planFor('standard', ['webapp/tests/old.test.tsx'], undefined, fixture)
      rmSync(resolve(fixture, 'backend/src/modules/demo/old.test.ts'))
      rmSync(resolve(fixture, 'webapp/tests/old.test.tsx'))
      put('backend/src/modules/demo/renamed.test.ts')
      put('webapp/tests/renamed.test.tsx')
      const renamed = planFor('standard', [
        'backend/src/modules/demo/old.test.ts', 'backend/src/modules/demo/renamed.test.ts',
        'webapp/tests/old.test.tsx', 'webapp/tests/renamed.test.tsx',
      ], undefined, fixture)
      const backendArgs = renamed.find(([name]) => name === 'Changed backend unit tests')?.[1]?.[1] ?? []
      const webappArgs = renamed.find(([name]) => name === 'Changed web app unit tests')?.[1]?.[1] ?? []
      expect(backendArgs).toContain('./backend/src/modules/demo/renamed.test.ts')
      expect(backendArgs).not.toContain('./backend/src/modules/demo/old.test.ts')
      expect(webappArgs).toContain('./webapp/tests/renamed.test.tsx')
      expect(webappArgs).not.toContain('./webapp/tests/old.test.tsx')
      expect(backendOnly.some(([name]) => name === 'Changed backend unit tests')).toBe(true)
      expect(webappOnly.some(([name]) => name === 'Changed web app unit tests')).toBe(true)
      const deletedOnly = planFor('standard', ['backend/src/modules/demo/old.test.ts', 'webapp/tests/old.test.tsx'], undefined, fixture)
      expect(deletedOnly.map(([, [, args]]) => args.join(' ')).join('\n')).not.toContain('old.test.')
    } finally {
      rmSync(fixture, { recursive: true, force: true })
    }
  })

  test('STANDARD limits backend tests to the changed module and includes integrations', () => {
    const plan = planFor('standard', ['backend/src/modules/memories/memories.service.ts'])
    expect(plan.map(([name]) => name).join(' ')).toContain('Changed backend PostgreSQL integration tests')
    expect(plan.map(([, [, args]]) => args.join(' ')).join('\n')).not.toContain('test:backend:unit')
    const modulePlan = planFor('standard', ['backend/src/modules/max/media-flow.ts'])
    const unitArgs = modulePlan.find(([name]) => name === 'Changed backend unit tests')?.[1]?.[1] ?? []
    expect(unitArgs.every((path) => !path.includes(process.cwd()))).toBe(true)
    expect(unitArgs.some((path) => path.startsWith('./backend/'))).toBe(true)
  })

  test('FULL plan enrolls MAX then Control journeys and conditionally runs Python sampler coverage', () => {
    const plan = planFor('full', ['backend/src/modules/auth/session.ts'])
    const commands = plan.map(([name, [command, args]]) => `${name} ${command} ${args.join(' ')}`).join('\n')
    expect(commands).toContain('--max-only')
    expect(commands).toContain('e2e:webapp:max')
    expect(commands).toContain('Control owner browser journeys bun run --cwd webapp e2e --config=playwright.control.config.ts')
    expect(commands).not.toContain('critical-smoke.spec.ts')
    expect(plan.map(([name]) => name)).toContain('Repository and Selectel safety tests')
    expect(plan.map(([name]) => name)).not.toContain('Control host-sampler Python tests')
    expect(plan.findIndex(([name]) => name === 'MAX Web/PWA browser journeys')).toBeLessThan(plan.findIndex(([name]) => name === 'Control owner browser journeys'))

    const withSampler = planFor('full', ['deploy/selectel/control/sampler.py'])
    const pythonStage = withSampler.find(([name]) => name === 'Control host-sampler Python tests')
    expect(pythonStage?.[1][1]).toEqual(['-B', '-m', 'unittest', 'discover', '-s', 'deploy/selectel/control', '-p', '*test*.py'])
    expect(withSampler.findIndex(([name]) => name === 'Control host-sampler Python tests')).toBeLessThan(withSampler.findIndex(([name]) => name === 'Control owner browser journeys'))
  })

  test('Control Python stage requires a real positive unittest summary without skips', () => {
    const passed = executePlan([['Control host-sampler Python tests', ['python3', ['-B', '-m', 'unittest']]]], () => ({
      status: 0, stdout: 'Ran 7 tests in 0.023s\n\nOK\n', stderr: '',
    }))
    expect(passed[0]?.status).toBe(0)
    const empty = executePlan([['Control host-sampler Python tests', ['python3', ['-B', '-m', 'unittest']]]], () => ({
      status: 0, stdout: 'Ran 0 tests in 0.001s\n\nOK\n', stderr: '',
    }))
    expect(empty[0]?.status).toBe(1)
    const skipped = executePlan([['Control host-sampler Python tests', ['python3', ['-B', '-m', 'unittest']]]], () => ({
      status: 0, stdout: 'Ran 7 tests in 0.023s\n\nOK (skipped=1)\n', stderr: '',
    }))
    expect(skipped[0]?.status).toBe(1)
  })

  test('mandatory command failure stops the plan and remains a failure', () => {
    let calls = 0
    const results = executePlan([
      ['first', ['fake', ['pass']]],
      ['second', ['fake', ['fail']]],
      ['must not run', ['fake', ['pass']]],
    ], (_command, args) => {
      calls += 1
      return { status: args[0] === 'fail' ? 7 : 0 }
    })
    expect(calls).toBe(2)
    expect(results).toHaveLength(2)
    expect(results[1]?.status).toBe(7)
  })

  test('a real Bun test.skip result cannot satisfy a required test stage', () => {
    const fixture = resolve(tmpdir(), `memoly-required-skip-${Date.now()}.test.mjs`)
    writeFileSync(fixture, "import { test } from 'bun:test'; test.skip('required check unavailable', () => {})\n")
    try {
      const [result] = executePlan([['Required fixture tests', ['bun', ['test', fixture]]]])
      expect(result?.status).toBe(1)
      expect(result?.error).toContain('skipped required test')
    } finally {
      rmSync(fixture, { force: true })
    }
  })

  test('the declared historical Telegram exclusions coexist with executed MAX tests', () => {
    const fixture = resolve(tmpdir(), `memoly-max-filter-${Date.now()}.test.mjs`)
    writeFileSync(fixture, [
      "import { test, expect } from 'bun:test'",
      "test('MAX login works', () => expect(true).toBe(true))",
      "test('historical Telegram auth contract', () => {})",
      "test('historical Telegram user projection', () => {})",
      "test('historical Telegram-only media contract', () => {})",
    ].join('\n'))
    try {
      const [result] = executePlan([['MAX and platform-neutral shared contract tests', ['bun', ['test', '--test-name-pattern', '^(?!.*Telegram).*$' , fixture]]]])
      expect(result?.status).toBe(0)
    } finally {
      rmSync(fixture, { force: true })
    }
  })

  test('a successful test command with no reported cases cannot satisfy a required stage', () => {
    const [result] = executePlan([['Required empty tests', ['fake', []]]], () => ({ status: 0 }))
    expect(result?.status).toBe(1)
    expect(result?.error).toContain('did not report a recognized Bun test summary')
  })

  test('the real CLI preserves sensitive rename sources and rejects ambiguous filenames', () => {
    const root = mkdtempSync(resolve(tmpdir(), 'memoly-verify-renames-'))
    const git = (...args) => {
      const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
      expect(result.status).toBe(0, result.stderr)
      return result.stdout.trim()
    }
    const script = resolve(repositoryRoot, 'scripts/verify-local.mjs')
    const cli = (...args) => spawnSync('bun', [script, ...args], { cwd: root, encoding: 'utf8' })
    try {
      git('init', '-b', 'main')
      git('config', 'user.name', 'Rename Scope Fixture')
      git('config', 'user.email', 'rename-scope@example.invalid')
      mkdirSync(resolve(root, 'backend/src/modules/auth'), { recursive: true })
      mkdirSync(resolve(root, 'docs'), { recursive: true })
      writeFileSync(resolve(root, 'backend/src/modules/auth/session.ts'), 'export const session = true\n')
      git('add', '.')
      git('commit', '-m', 'sensitive base')
      git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'))
      git('mv', 'backend/src/modules/auth/session.ts', 'docs/session.md')
      for (const committed of [false, true]) {
        if (committed) git('commit', '-m', 'rename sensitive source')
        const result = cli('--dry-run')
        expect(result.status).toBe(2)
        expect(result.stdout).toContain('Profile: full (minimum required: full)')
        expect(result.stdout).toContain('REASON full backend/src/modules/auth/session.ts')
        const downgrade = cli('--profile', 'fast', '--dry-run')
        expect(downgrade.status).toBe(1)
        expect(downgrade.stderr).toContain('Profile downgrade refused')
      }
      if (process.platform !== 'win32') {
        for (const name of ['README.md\nREADME.md', 'docs\\outside.bin']) {
          const file = resolve(root, name)
          writeFileSync(file, 'ambiguous filename\n')
          const result = cli('--dry-run')
          expect(result.status).toBe(1)
          expect(result.stderr).toContain('REVIEW_REQUIRED')
          expect(result.stderr.toLowerCase()).toContain('ambiguous')
          expect(result.stdout).not.toContain('PLAN ')
          rmSync(file)
        }
      }
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  test('the real CLI classifies a temporary Git fixture and rejects downgrades/prototype profiles', () => {
    const root = mkdtempSync(resolve(tmpdir(), 'memoly-verify-cli-'))
    const runGit = (...args) => {
      const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
      if (result.status !== 0) throw new Error(result.stderr)
      return result.stdout.trim()
    }
    const script = resolve(dirname(fileURLToPath(import.meta.url)), 'verify-local.mjs')
    try {
      runGit('init', '-b', 'main')
      runGit('config', 'user.name', 'Verifier Fixture')
      runGit('config', 'user.email', 'verify-fixture@example.invalid')
      mkdirSync(resolve(root, 'webapp/src'), { recursive: true })
      mkdirSync(resolve(root, 'deploy/selectel'), { recursive: true })
      copyFileSync(resolve(repositoryRoot, 'deploy/selectel/frontend-scope.sh'), resolve(root, 'deploy/selectel/frontend-scope.sh'))
      copyFileSync(resolve(repositoryRoot, 'deploy/selectel/frontend-safe-paths.txt'), resolve(root, 'deploy/selectel/frontend-safe-paths.txt'))
      writeFileSync(resolve(root, 'webapp/src/styles.css'), 'body { color: black; }\n')
      writeFileSync(resolve(root, 'docs.md'), 'base\n')
      runGit('add', '.')
      runGit('commit', '-m', 'base')
      const base = runGit('rev-parse', 'HEAD')
      runGit('update-ref', 'refs/remotes/origin/main', base)
      writeFileSync(resolve(root, 'webapp/src/styles.css'), 'body { color: navy; }\n')

      const fast = spawnSync('bun', [script, '--profile', 'fast', '--dry-run'], { cwd: root, encoding: 'utf8' })
      expect(fast.status).toBe(2)
      expect(fast.stdout).toContain('Profile: fast (minimum required: fast)')
      expect(fast.stdout).toContain('DRY RUN: plan only')
      expect(fast.stdout).not.toContain('verification passed')

      const unicodeFile = resolve(root, 'заметка.md')
      writeFileSync(unicodeFile, 'first contents\n')
      const beforeUnicodeEdit = spawnSync('bun', [script, '--dry-run'], { cwd: root, encoding: 'utf8' })
      expect(beforeUnicodeEdit.status).toBe(2)
      expect(beforeUnicodeEdit.stdout).toContain('REASON fast заметка.md')
      writeFileSync(unicodeFile, 'changed contents\n')
      const afterUnicodeEdit = spawnSync('bun', [script, '--dry-run'], { cwd: root, encoding: 'utf8' })
      expect(afterUnicodeEdit.status).toBe(2)
      const fingerprint = (result) => result.stdout.match(/Working tree: dirty; SHA256 ([a-f0-9]{64})/)?.[1]
      expect(fingerprint(beforeUnicodeEdit)).toBeDefined()
      expect(fingerprint(beforeUnicodeEdit)).not.toBe(fingerprint(afterUnicodeEdit))
      rmSync(unicodeFile)

      writeFileSync(resolve(root, 'webapp/src/FamilyCard.tsx'), 'export const FamilyCard = () => null\n')
      const standard = spawnSync('bun', [script, '--dry-run'], { cwd: root, encoding: 'utf8' })
      expect(standard.status).toBe(2)
      expect(standard.stdout).toContain('Profile: standard (minimum required: standard)')
      expect(standard.stdout).toContain('REASON standard webapp/src/FamilyCard.tsx')

      const manualFull = spawnSync('bun', [script, '--profile', 'full', '--dry-run'], { cwd: root, encoding: 'utf8' })
      expect(manualFull.status).toBe(1)
      expect(manualFull.stderr).toContain('--reason')
      expect(manualFull.stdout).not.toContain('PLAN ')
      const explainedFull = spawnSync('bun', [script, '--profile', 'full', '--reason', 'Owner explicitly requested the FULL profile', '--dry-run'], { cwd: root, encoding: 'utf8' })
      expect(explainedFull.status).toBe(2)
      expect(explainedFull.stdout).toContain('Requested profile reason: Owner explicitly requested the FULL profile')
      for (const badArgs of [['--reason', ' '], ['--reason', 'line one\nline two'], ['--reason', 'first', '--reason', 'second']]) {
        const invalidReason = spawnSync('bun', [script, '--profile', 'full', ...badArgs, '--dry-run'], { cwd: root, encoding: 'utf8' })
        expect(invalidReason.status).toBe(1)
        expect(invalidReason.stdout).not.toContain('PLAN ')
      }

      writeFileSync(resolve(root, 'unknown.bin'), 'unknown scope\n')
      for (const extra of [[], ['--profile', 'full', '--reason', 'Explicit full request']]) {
        const unknown = spawnSync('bun', [script, ...extra], { cwd: root, encoding: 'utf8' })
        expect(unknown.status).toBe(1)
        expect(unknown.stderr).toContain('REVIEW_REQUIRED')
        expect(unknown.stderr).toContain('unknown.bin')
        expect(unknown.stdout).not.toContain('PLAN ')
        expect(unknown.stdout).not.toContain('==>')
      }
      rmSync(resolve(root, 'unknown.bin'))

      const policyPath = resolve(root, 'deploy/selectel/frontend-safe-paths.txt')
      rmSync(policyPath)
      const missingPolicy = spawnSync('bun', [script, '--dry-run'], { cwd: root, encoding: 'utf8' })
      expect(missingPolicy.status).toBe(1)
      expect(missingPolicy.stderr).toContain('REVIEW_REQUIRED')
      copyFileSync(resolve(repositoryRoot, 'deploy/selectel/frontend-safe-paths.txt'), policyPath)

      runGit('add', '.')
      runGit('commit', '-m', 'ordinary module fixture')
      mkdirSync(resolve(root, 'backend/src/modules/auth'), { recursive: true })
      writeFileSync(resolve(root, 'backend/src/modules/auth/session.ts'), 'export {}\n')
      runGit('add', '.')
      runGit('commit', '-m', 'critical auth fixture')
      const downgrade = spawnSync('bun', [script, '--profile', 'fast', '--base', 'HEAD^', '--dry-run'], { cwd: root, encoding: 'utf8' })
      expect(downgrade.status).toBe(1)
      expect(downgrade.stderr).toContain('Profile downgrade refused')
      expect(downgrade.stderr).toContain('full')
      const prototype = spawnSync('bun', [script, '--profile', 'constructor', '--dry-run'], { cwd: root, encoding: 'utf8' })
      expect(prototype.status).toBe(1)
      expect(prototype.stderr).toContain('Unknown verification profile')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)
})

describe('production release planning', () => {
  const sha = 'a'.repeat(64)
  const anchor = '\t\t\t\t"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:b1204059bc9fc6f8782f85df9091bf4e7544d428e2f454694c9866c18d925e4a:s3-album-month-photos"\n'
  test('only adds a single exact fingerprint, never rewrites another binding', () => {
    const original = Buffer.from('before\n' + anchor + 'after\n')
    const result = withBinding(original, sha)
    expect(result.toString()).toBe('before\n' + anchor.replace(/[a-f0-9]{64}/, sha) + anchor + 'after\n')
    expect(withBinding(result, sha).equals(result)).toBe(true)
    expect(() => withBinding(original, sha + ';')).toThrow()
    expect(() => withBinding(Buffer.from(anchor + anchor), sha)).toThrow()
  })

  test('review is mandatory and rejects a different release key or negative compatibility', () => {
    const saved = process.env.MEMOLY_RELEASE_REVIEW
    const dir = mkdtempSync(resolve(tmpdir(), 'memoly-review-'))
    const path = resolve(dir, 'review')
    const positive = 'RELEASE_KEY=' + sha + '\nREVIEWER_ID=fixture-reviewer\nPROTECTED_CHANGE=no\nROLLBACK_COMPATIBLE=yes\n'
    try {
      delete process.env.MEMOLY_RELEASE_REVIEW
      expect(() => requireReview(sha)).toThrow()
      process.env.MEMOLY_RELEASE_REVIEW = path
      writeFileSync(path, positive)
      expect(requireReview(sha)).toBe('fixture-reviewer')
      expect(() => requireReview('b'.repeat(64))).toThrow()
      writeFileSync(path, positive.replace('COMPATIBLE=yes', 'COMPATIBLE=no'))
      expect(() => requireReview(sha)).toThrow()
    } finally {
      if (saved === undefined) delete process.env.MEMOLY_RELEASE_REVIEW
      else process.env.MEMOLY_RELEASE_REVIEW = saved
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('bounds literal settings and leaves retrieval and persistence protected', () => {
    const bytes = readFileSync(resolve(repositoryRoot, settings))
    expect(validSettings(bytes)).toBe(true)
    for (const suffix of ['\0', '\n', 'fetch("x")']) expect(validSettings(Buffer.concat([bytes, Buffer.from(suffix)]))).toBe(false)
    for (const path of [installer, 'deploy/test/receive.sh', 'backend/src/modules/max/infrastructure/process-task.ts',
      'backend/src/modules/max/application/ports.ts', 'backend/src/modules/gifts/infrastructure/prisma-gift-repository.ts',
      'backend/src/modules/gifts/infrastructure/gift-metadata.ts', 'scripts/release-risk.mjs']) {
      expect(classifyChanges([path])).toBe('full')
    }
    const fast = planFor('fast', [settings]).map(([name]) => name)
    expect(fast).toContain('MAX share tests')
  })

  test('separates parser code from network and media boundaries and selects focused tests', () => {
    for (const path of [shopReader, shareParser]) {
      const file = readFileSync(resolve(repositoryRoot, path))
      const marker = path === shopReader ? 'export function giftProductShop(' : 'export function parseGiftShare('
      const change = text => Buffer.from(file.toString().replace(marker, marker + text))
      expect(parserOnly(path, file, change(' /* parser edit */'))).toBe(true)
      expect(parserOnly(path, file, change(' /* fetch */'))).toBe(false)
      expect(parserOnly(path, file, Buffer.concat([Buffer.from('x'), file]))).toBe(false)
      if (path === shopReader) expect(parserOnly(path, file, Buffer.concat([file, Buffer.from('x')]))).toBe(false)
      const commands = planFor('standard', [path])
      const files = commands.find(([name]) => name === 'Changed backend unit tests')[1][1]
      expect(files).toHaveLength(2)
      expect(files[1]).toEndWith(path === shopReader ? '/gift-metadata.test.ts' : '/webhook.test.ts')
    }
  })

  test('clean commits distinguish exact bindings, accepted TEST, new deployment logic and reverted PR changes', () => {
    const root = mkdtempSync(resolve(tmpdir(), 'memoly-release-risk-'))
    const cli = resolve(repositoryRoot, 'scripts/verify-local.mjs')
    function run(command, ...args) {
      const r = spawnSync(command, args, { cwd: root, encoding: 'utf8' })
      if (r.status !== (command === 'git' ? 0 : 2)) throw Error(r.stderr + r.stdout)
      return r.stdout.trim()
    }
    const git = (...args) => run('git', ...args)
    const commit = () => {
      git('add', '.')
      git('commit', '-qm', 'fixture')
      return git('rev-parse', 'HEAD')
    }
    const put = (path, data) => {
      mkdirSync(dirname(resolve(root, path)), { recursive: true })
      writeFileSync(resolve(root, path), data)
    }
    try {
      git('init', '-b', 'main')
      git('config', 'user.name', 'Release fixture')
      git('config', 'user.email', 'release@example.invalid')
      git('config', 'core.autocrlf', 'false')
      const original = readFileSync(resolve(repositoryRoot, installer))
      put(installer, original)
      put(settings, readFileSync(resolve(repositoryRoot, settings)))
      const base = commit()
      const dry = () => run('bun', cli, '--base', base, '--dry-run')
      put('deploy/test/preview.ts', 'export {}')
      const accepted = commit()
      git('update-ref', 'refs/remotes/origin/main', accepted)
      expect(dry()).toContain('accepted-test-only')
      put(settings, readFileSync(resolve(repositoryRoot, settings), 'utf8').replace(/ozonMinWords = \d/, 'ozonMinWords = 5'))
      const target = git('hash-object', settings)
      const digest = createHash('sha256').update('100644 blob ' + target + '\t' + settings + '\0').digest('hex')
      put(installer, withBinding(original, digest))
      commit()
      const ok = dry()
      expect(ok).toContain('Profile: fast')
      expect(ok).toContain('exact-binding')
      expect(ok).toContain('bounded-settings')
      expect(ok).toContain('Review required: RELEASE_KEY=')
      const blocked = spawnSync('bun', [cli, '--base', base], { cwd: root, encoding: 'utf8', env: { ...process.env, MEMOLY_RELEASE_REVIEW: '' } })
      expect(blocked.status).toBe(1)
      expect(blocked.stderr).toContain('Missing independent')
      expect(blocked.stdout).not.toContain('verification passed')
      put(installer, withBinding(original, sha))
      commit()
      expect(dry()).toContain('Profile: full')
      put(installer, Buffer.concat([withBinding(original, digest), Buffer.from('\nfalse\n')]))
      commit()
      expect(dry()).toContain('Profile: full')
      put(installer, original)
      put('deploy/test/preview.ts', 'modified')
      commit()
      expect(dry()).toContain('Profile: full')
      put('deploy/test/preview.ts', 'export {}')
      put('backend/src/modules/auth/session.ts', 'changed')
      git('update-ref', 'refs/remotes/origin/main', commit())
      rmSync(resolve(root, 'backend/src/modules/auth/session.ts'))
      commit()
      expect(dry()).toContain('REASON full backend/src/modules/auth/session.ts')
    } finally { rmSync(root, { recursive: true, force: true }) }
  }, 60000)
})
