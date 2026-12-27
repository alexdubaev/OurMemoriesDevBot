import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { isAbsolute, relative, sep } from 'node:path'
import { writeFileSync, readFileSync, lstatSync, realpathSync } from 'node:fs'

export const installer = 'deploy/selectel/redeploy.sh'
export const settings = 'backend/src/bot-settings.ts'
export const shareParser = 'backend/src/modules/max/application/gift-share.ts'
export const shopReader = 'backend/src/modules/gifts/infrastructure/gift-metadata.ts'
const git = (...args) => execFileSync('git', args, { maxBuffer: 32 * 1024 * 1024 })
const text = (...args) => git(...args).toString('utf8').trim()
const entry = (ref, path) => text('--literal-pathspecs', 'ls-tree', ref, '--', path)
const regular = (ref, path) => entry(ref, path).startsWith('100644 blob ')
const source = (ref) => git('show', ref + ':' + installer)
const row = digest => '\t\t\t\t"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:' + digest + ':s3-album-month-photos"\n'
const anchor = row('b1204059bc9fc6f8782f85df9091bf4e7544d428e2f454694c9866c18d925e4a')

// Only the audited, byte-pinned computation ever runs. Never source the rest of a candidate.
export function fingerprint(ref) {
  if (!/^[a-f0-9]{40}$/.test(ref)) throw Error('Expected a full Git SHA')
  const base = source('refs/remotes/origin/main').toString('utf8')
  const start = base.indexOf('rollback_compatibility_fingerprint() {')
  const fn = base.slice(start, base.indexOf('\n}\n', start) + 3)
  if (createHash('sha256').update(fn).digest('hex') !== 'ab19b44da04708802f996e3e33f672d70f7b75761bd18a91b1634cc6d38ee8dc') {
    throw Error('Review the changed fingerprint algorithm before preparing any binding')
  }
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash'
  const value = execFileSync(bash, ['-s', '--', ref], {
    input: 'set -eo pipefail\nAPP_ROOT=$PWD\n' + fn + 'rollback_compatibility_fingerprint "$1"\n',
    encoding: 'utf8',
  }).trim()
  if (!/^[a-f0-9]{64}$/.test(value)) throw Error('Cannot measure executable tree')
  return value
}

export function withBinding(bytes, digest) {
  const offset = bytes.indexOf(anchor)
  if (offset < 0 || offset !== bytes.lastIndexOf(anchor) || !/^[a-f0-9]{64}$/.test(digest)) throw Error('Unknown recovery baseline')
  if (bytes.includes(row(digest))) return bytes
  return Buffer.concat([bytes.subarray(0, offset), Buffer.from(row(digest)), bytes.subarray(offset)])
}

export function prepareBinding(base, head, bases) {
  const old = source(base)
  const next = withBinding(old, fingerprint(head))
  if (next.equals(old)) return false
  if (!regular(base, installer) || !regular(head, installer) || !source(head).equals(old)
    || !lstatSync(installer).isFile() || !readFileSync(installer).equals(old)) throw Error('Installer has unrelated changes')
  requireReview(reviewKey(bases, next))
  writeFileSync(installer, next)
  return true
}

export function validSettings(bytes) {
  const s = bytes.toString('utf8')
  return bytes.length <= 1024 && Buffer.from(s).equals(bytes) && /^export const ozonMinWords = [3-5]\nexport const giftChoiceText = '[\p{L} ,!?—-]{5,90}[?] Выбор доступен 15 минут[.]'\nexport const giftPhotoHint = '[\p{L} ,!?—-]{5,90}[.]'\nexport const giftCommand = '\/(gift|wish|wishlist)'\n$/u.test(s)
}

// Never infer exceptions from a filename alone. Recheck all ranges, including the PR itself.
export function releaseFacts(paths, bases) {
  const facts = new Map()
  if (!paths.some(p => [installer, settings, shareParser, shopReader].includes(p) || p.startsWith('deploy/test/'))) return facts
  if (text('status', '--porcelain')) return facts
  const head = text('rev-parse', 'HEAD')
  const main = text('rev-parse', 'refs/remotes/origin/main')
  if (text('merge-base', main, head) !== main) return facts
  const refs = [...new Set([...bases, main])]
  for (const path of paths) {
    if (/^deploy\/test\/[a-zA-Z0-9._-]+$/.test(path) && regular(head, path)
      && entry(head, path) === entry(main, path)) {
      facts.set(path, 'accepted-test-only')
    }
    if ((path === shareParser || path === shopReader) && [...refs, head].every(ref => regular(ref, path))) {
      const after = git('show', head + ':' + path)
      if (refs.every(ref => parserOnly(path, git('show', ref + ':' + path), after))) facts.set(path, 'review-parser')
    }
    if (path === settings && [...refs, head].every(ref => regular(ref, path) && validSettings(git('show', ref + ':' + path)))) {
      facts.set(path, 'bounded-settings')
    }
    if (path === installer && [...refs, head].every(ref => regular(ref, path))) {
      try {
        const digest = fingerprint(head)
        const candidate = source(head)
        if (refs.every(ref => withBinding(source(ref), digest).equals(candidate))) facts.set(path, 'exact-binding')
      } catch {
        // Any measurement or baseline mismatch leaves the normal FULL rule in force.
      }
    }
  }
  return facts
}

// Candidate for independent semantic review, never a proof of purity.
// Keep imports, network, address checks, media processing and module boundaries frozen.
export function parserOnly(path, before, after) {
  const isolate = bytes => {
    const s = bytes.toString('utf8')
    if (!Buffer.from(s).equals(bytes) || s.includes('\0')) return null
    const start = s.indexOf(path === shareParser ? 'export function parseGiftShare(' : 'export function giftProductShop(')
    const end = path === shareParser ? s.length : s.indexOf('async function normalizeImage(')
    if (start < 0 || end <= start) return null
    return [s.slice(0, start), s.slice(start, end), s.slice(end)]
  }
  const a = isolate(before)
  const b = isolate(after)
  if (!a || !b || a[0] !== b[0] || a[2] !== b[2]) return false
  return !/\b(?:fetch|require|import|eval|Function|process|Bun|globalThis|prisma|secureGet|httpsRequest|normalizeImage|giftPreviewPhoto|storage|await|async)\b/.test(b[1])
}

// Same trust model as FRONTEND: a human/independent reviewer supplies the external
// receipt. The binding detects stale evidence, it does not authenticate a person.
export function reviewKey(bases, proposed) {
  const entries = git('ls-tree', '-rz', '--full-tree', 'HEAD')
  const manifest = createHash('sha256')
  const bindingId = proposed && execFileSync('git', ['hash-object', '--stdin'], { input: proposed, encoding: 'utf8' }).trim()
  let offset = 0
  let replaced = false
  while (offset < entries.length) {
    const end = entries.indexOf(0, offset)
    if (end < 0) throw Error('Malformed Git tree')
    const entry = entries.subarray(offset, end + 1)
    if (bindingId && entry.toString().endsWith('\t' + installer + '\0')) {
      if (!entry.toString().startsWith('100755 blob ') && !entry.toString().startsWith('100644 blob ')) throw Error('Invalid installer mode')
      manifest.update(entry.toString().replace(/blob [0-9a-f]{40}\t/, 'blob ' + bindingId + '\t'))
      replaced = true
    } else manifest.update(entry)
    offset = end + 1
  }
  if (bindingId && !replaced) throw Error('Missing installer')
  return createHash('sha256').update(JSON.stringify(['release-v1', text('rev-parse', 'refs/remotes/origin/main'),
    [...new Set(bases)].sort(), manifest.digest('hex')])).digest('hex')
}

export function requireReview(key) {
  const receipt = process.env.MEMOLY_RELEASE_REVIEW
  if (!receipt || !lstatSync(receipt).isFile() || lstatSync(receipt).size > 2048) throw Error('Missing independent MEMOLY_RELEASE_REVIEW receipt')
  const relativePath = relative(realpathSync(process.cwd()), realpathSync(receipt))
  if (!relativePath.startsWith('..' + sep) && !isAbsolute(relativePath)) throw Error('Keep review evidence outside checkout')
  const lines = readFileSync(receipt, 'utf8').trimEnd().split(/\r?\n/)
  if (lines.length !== 4 || lines[0] !== 'RELEASE_KEY=' + key || !/^REVIEWER_ID=[a-zA-Z0-9._@/-]{3,120}$/.test(lines[1])
    || lines[2] !== 'PROTECTED_CHANGE=no' || lines[3] !== 'ROLLBACK_COMPATIBLE=yes') throw Error('Mismatched or negative release review')
  const reviewer = lines[1].slice(12).toLowerCase()
  if (['self', 'unknown', 'none', 'author', text('log', '-1', '--format=%ae').toLowerCase(),
    text('log', '-1', '--format=%an').toLowerCase()].includes(reviewer)) throw Error('Independent release reviewer required')
  return reviewer
}
