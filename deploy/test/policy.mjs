import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { explainChanges } from '../../scripts/verify-local.mjs'
import { reviewKey } from '../../scripts/release-risk.mjs'

export const sha = /^[a-f0-9]{40}$/
export const hash = data => createHash('sha256').update(data).digest('hex')
export const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], { encoding: 'utf8', maxBuffer: 32 << 20 }).trimEnd()
export const catalogs = ['backend/src/content/questions.json', 'webapp/src/content/ru.ts']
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

export function plan({ api, web }, content = false) {
  const source = git('rev-parse','HEAD'), tree = git('rev-parse','HEAD^{tree}'), main = git('rev-parse','origin/main')
  if (git('status','--porcelain') || git('rev-parse','--show-prefix')) throw Error('Expected clean committed repository root')
  git('merge-base','--is-ancestor',main,source)
  const paths = new Set(), raw = []
  for (const base of new Set([api,web,main])) {
    if (!sha.test(base) || git('rev-parse',base+'^{commit}') !== base) throw Error('Invalid TEST base')
    const rows = range(base,source)
    for (const {path,mode} of rows) {
      if (base !== main && (server.test(path) ? base !== api : base !== web)) continue
      paths.add(path)
      raw.push({path,mode,base})
    }
  }
  const changed = [...paths].sort()
  if (web === source && (!changed.some(p=>server.test(p)) || api === source)) changed.length = 0
  const restricted = content || git('branch','--show-current').startsWith('content/')
  if (restricted && changed.some(p => !catalogs.includes(p))) throw Error('Content scope forbids code changes')
  for (const {path,mode,base} of raw) {
    if (catalogs.includes(path) && mode === '100644 100644') validateCopy(path,git('show',base+':'+path),git('show',source+':'+path))
  }
  const schema = raw.some(r => catalogs.includes(r.path) && r.mode !== '100644 100644')
  if (restricted && schema) throw Error('Content scope forbids catalog creation, removal or mode changes')
  const level = schema ? 'full' : classify(changed,restricted)
  const backend = changed.some(p => server.test(p))
  const profile = !changed.length ? 'current' : backend && level === 'fast' ? 'standard' : level
  const review = profile === 'full' ? hash(JSON.stringify(['TEST-FULL',source,tree,api,web,main])) :
    profile === 'standard' ? reviewKey([api,web,main]) : ''
  const special = changed.filter(path => controlled.test(path))
  return {source, tree, main, api, web, paths:changed, profile, review, special,
    backend, restricted}
}

export function matches(proof, now) {
  if (!proof || !['content','fast','standard','full'].includes(proof.profile)) return false
  return ['tree','api','web','profile','backend','policy','instance'].every(k => proof[k] === now[k]) &&
    JSON.stringify(proof.paths) === JSON.stringify(now.paths) &&
    ((proof.source === now.source && proof.main === now.main) ||
      (now.source === now.main && git('show','-s','--format=%P',now.source) === proof.main &&
      git('rev-parse',proof.source+'^{tree}') === now.tree))
}
