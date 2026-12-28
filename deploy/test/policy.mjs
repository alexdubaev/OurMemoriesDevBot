import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { explainChanges } from '../../scripts/verify-local.mjs'
import { reviewKey } from '../../scripts/release-risk.mjs'

export const sha = /^[a-f0-9]{40}$/
export const hash = data => createHash('sha256').update(data).digest('hex')
// GNU tar in the isolated build container. Fresh Vite output must reproduce the signed bytes.
export const siteTarOptions = ['--format=gnu','--sort=name','--mtime=@0','--owner=0','--group=0','--numeric-owner','--mode=a=rX,u+w']
export const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], { encoding: 'utf8', maxBuffer: 32 << 20 }).trimEnd()
export const catalogs = ['backend/src/content/questions.json', 'webapp/src/content/ru.ts']
const baseline = '29a4b9bc2e0ba3ab8365e51f14f09706d6537407'
const wishlist = new Map([
  ['backend/prisma/migrations/20261228120000_gift_events/migration.sql','c11e0bffb13e3b2b842589e8673a7f3bef31ed1a9cdc45e867d59902b6dc0d75'],
  ['backend/prisma/migrations/20261228180000_max_introduction/migration.sql','ecb39139e0629a4d72f2b6c9dbada31b9cbcfb18810636206c3f7e927b2fe9d1'],
  ['backend/prisma/schema.prisma','7c6ba346f53c79871e026c036c65415698dd3007c6ddd05bf4f7886e0f3ce2fe'],
  ['webapp/package.json','e71f6a853ee1fe75f6167d6bb70fca75c61e17ec4899586d4d36ea634b0c7971'],
  ['bun.lock','adc113dae9fe09a25fdf3dd300de60da03615d77a7088ab1c4ea02ec54b5d4bb'],
])
export const migrationFiles = [...wishlist.keys()].filter(path => path.startsWith('backend/prisma/'))
const server = /^(backend\/src\/|packages\/contracts\/src\/|deploy\/test\/(?:preview\.ts|profiles\.html)$)/
const docs = /^(?:docs\/|AGENTS\.md$|README\.md$|CHANGELOG\.md$)/
const controlled = /^(?:bun\.lockb?$|bunfig\.toml$|(?:backend\/|webapp\/|website\/|packages\/contracts\/)?package\.json$|backend\/(?:prisma|Dockerfile|certificates|tsconfig)|packages\/contracts\/(?!src\/)|deploy\/test\/(?:Caddyfile|ensure-route\.sh)$)/

export function validateCopy(path, old, next) {
  function parse(text) {
    if (!catalogs.includes(path) || text.length > 65536) throw Error('Unknown or oversized catalog')
    const prefix = path === catalogs[1] ? 'export default ' : ''
    const obj = JSON.parse(text.slice(prefix.length))
    if (text !== prefix + JSON.stringify(obj, null, 2)) throw Error('Only canonical literal JSON is permitted')
    return obj
  }
  function visit(a, b, field) {
    if (typeof a === 'string') {
      const question = field === 'question'
      if (typeof b !== 'string' || b.trim() !== b || b.length < (field === 'hint' ? 40 : 1)
        || b.length > (question ? 120 : field === 'hint' ? 180 : 300) || (question && !b.endsWith('?'))
        || /[\p{Cc}\p{Cf}<>]|https?:\/\//iu.test(b)) throw Error('Invalid plain text in ' + field)
      return
    }
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)
      || JSON.stringify(Object.keys(a)) !== JSON.stringify(Object.keys(b))) throw Error('Catalog structure changed')
    for (const key of Object.keys(a)) visit(a[key], b[key], key)
  }
  visit(parse(old), parse(next), '')
}

function range(base, head) {
  const raw = git('diff', '--no-ext-diff', '--no-renames', '--raw', '-z', base, head, '--')
  if (!raw) return []
  const fields = raw.split('\0')
  if (fields.pop() !== '' || fields.length % 2) throw Error('Invalid diff')
  const rows = []
  for (let i = 0; i < fields.length; i += 2) {
    const path = fields[i + 1]
    if (!/^:(?:100644|100755|000000) (?:100644|100755|000000) [0-9a-f]+ [0-9a-f]+ [AMD]$/.test(fields[i])
      || /[\x00-\x1f\\\ufffd]/.test(path)) throw Error('Ambiguous path or link ' + path)
    rows.push({ path, mode: fields[i].slice(1,14) })
  }
  return rows
}

export function classify(paths, copyOnly, classifyOther = explainChanges) {
  const other = paths.filter(p => !catalogs.includes(p))
  if (copyOnly && other.length) throw Error('Content scope forbids ' + other.join(', '))
  if (!paths.length) return 'current'
  if (paths.every(p => docs.test(p))) return 'docs'
  if (!other.length) return 'content'
  const result = classifyOther(other)
  if (result.required === 'review-required') throw Error('Unresolved scope: ' + result.reasons.filter(r => r.profile === 'review-required').map(r => r.path))
  return result.required
}

function schemaPlan(source, api, web, special) {
  const migration = special.length > 0
  if (!migration && !git('ls-tree',source,'--',migrationFiles[0])) return {migration,schema:70}
  const expected = [...wishlist.keys()].sort()
  if (migration && JSON.stringify(special) !== JSON.stringify(expected))
    throw Error('Dedicated migration, configuration or dependency rollout required: '+special.join(', '))
  for (const [path,checksum] of wishlist) {
    const blob = git('ls-tree',source,'--',path)
    if (!blob.startsWith('100644 blob ') || hash(execFileSync('git',['--no-replace-objects','cat-file','blob',source+':'+path])) !== checksum)
      throw Error('Unapproved TEST input: '+path)
  }
  // Both deployed components must carry the same reviewed inputs, even after a static-only release.
  for (const base of new Set([source,api,web])) {
    const diff = range(baseline,base).filter(r => controlled.test(r.path))
    const upgraded = base === source || !migration
    if (diff.length !== (upgraded ? expected.length : 0) || diff.some(({path,mode}) =>
      !wishlist.has(path) || mode !== (path.endsWith('.sql') ? '000000 100644' : '100644 100644')))
      throw Error('Unexpected TEST schema or dependencies at '+base)
  }
  return {migration,schema:72}
}

export function plan({ api, web }, content = false) {
  const source = git('rev-parse','HEAD'), tree = git('rev-parse','HEAD^{tree}'), main = git('rev-parse','origin/main')
  if (git('status','--porcelain') || git('rev-parse','--show-prefix')) throw Error('Expected clean committed repository root')
  git('merge-base','--is-ancestor',main,source)
  const paths = new Set(), raw = []
  for (const base of new Set([api,web,main])) {
    if (!sha.test(base) || git('rev-parse',base+'^{commit}') !== base) throw Error('Invalid TEST base')
    const rows = range(base,source)
    for (const {path,mode} of rows) {
      if (base !== main && !controlled.test(path) && (server.test(path) ? base !== api : base !== web)) continue
      paths.add(path)
      raw.push({path,mode,base})
    }
  }
  const changed = [...paths].sort()
  const special = changed.filter(path => controlled.test(path))
  const rollout = schemaPlan(source,api,web,special)
  if (web === source && (!changed.some(p=>server.test(p)) || api === source)) changed.length = 0
  const restricted = content || git('branch','--show-current').startsWith('content/')
  if (restricted && changed.some(p => !catalogs.includes(p))) throw Error('Content scope forbids code changes')
  for (const {path,mode,base} of raw) {
    if (catalogs.includes(path) && mode === '100644 100644') validateCopy(path,git('show',base+':'+path),git('show',source+':'+path))
  }
  const schema = raw.some(r => catalogs.includes(r.path) && r.mode !== '100644 100644')
  if (restricted && schema) throw Error('Content scope forbids catalog creation, removal or mode changes')
  const level = schema ? 'full' : classify(changed,restricted)
  const backend = rollout.migration || changed.some(p => server.test(p))
  const profile = !changed.length ? 'current' : backend && level === 'fast' ? 'standard' : level
  if (rollout.migration && profile !== 'full') throw Error('Schema upgrade requires FULL')
  const review = profile === 'full' ? hash(JSON.stringify(['TEST-FULL',source,tree,api,web,main])) :
    profile === 'standard' ? reviewKey([api,web,main]) : ''
  return {source, tree, main, api, web, paths:changed, profile, review, special,
    backend, restricted,...rollout}
}

export function matches(proof, now) {
  if (!proof || !['content','fast','standard','full'].includes(proof.profile)) return false
  return ['tree','api','web','profile','backend','policy','instance','migration','schema'].every(k => proof[k] === now[k]) &&
    JSON.stringify(proof.paths) === JSON.stringify(now.paths) &&
    ((proof.source === now.source && proof.main === now.main) ||
      (now.source === now.main && git('show','-s','--format=%P',now.source) === proof.main &&
      git('rev-parse',proof.source+'^{tree}') === now.tree))
}
