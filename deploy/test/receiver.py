"""Root-owned TEST receiver. Only fixed Docker commands and verified, bounded inputs."""
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import resource
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time

ROOT = Path('/opt/memoly-test')
RELEASES = ROOT / 'releases'
LIMIT = 136 * 1024**2
SHA = re.compile('[0-9a-f]{40}')
DIGEST = re.compile('[0-9a-f]{64}')
UPGRADE = {
    'backend/prisma/schema.prisma': '7c6ba346f53c79871e026c036c65415698dd3007c6ddd05bf4f7886e0f3ce2fe',
    'backend/prisma/migrations/20261228120000_gift_events/migration.sql': 'c11e0bffb13e3b2b842589e8673a7f3bef31ed1a9cdc45e867d59902b6dc0d75',
    'backend/prisma/migrations/20261228180000_max_introduction/migration.sql': 'ecb39139e0629a4d72f2b6c9dbada31b9cbcfb18810636206c3f7e927b2fe9d1',
}

PATCH = {
    'package.json': '4fa33beadc5ac479244fbf177108da43ccfc0628164115a6264f2eb4c5c4d05a',
    'bun.lock': '29150d304c5667ecfd099e3a386eb810f1a38672620a69a35d6672a0e90631e6',
    'patch.tar': '9c2fd6c9a6fa8f138c351abcd96b75993f446b4f44c4524f51d06583f758b7ba',
}
BOOKS = {
    **PATCH,
    'bun.lock': 'a73823a2fbcb87aeeac99d2f5c36a9f65132a3eb5859227539969b8251d93ca7',
    'backend/package.json': '4708dd6beab96664f0d5d237aea5cfc3987c3ce3fca937f2f54620b67d30ef9a',
    'backend/prisma/schema.prisma': 'a108d84fe19c3250c899088577db61a5e9d5956f2ef4885f231bfd803d5bc2c6',
    'backend/prisma/migrations/20261230121500_photo_books/migration.sql': 'b308d75a43ea014c2458562ef4764a119bea7fa21c46da1ba3551aa1937185a5',
    'pdf.tar': '376bf2eac9bb4e6549417a3739b5bfc3ba2f74b39645de99e165f8ae3c4aa8e5',
}
AUDITED = {
    'package.json': '673db6faf549098269920543e350746381f0ca55da6053c586873a1b0ff8dd2b',
    'bun.lock': '173dae3d97410b35c2d713a5d6afeec769ccfda6ca0f6baa1c9dbe3377bb001f',
    'backend/package.json': BOOKS['backend/package.json'],
    'patch.tar': 'a05c14d91f688622209b9f3346b386795ee5f5adf0996a9ff8a6d4ba2ffe2170',
    'pdf.tar': BOOKS['pdf.tar'],
}
PREVIOUS = {72:70, 73:72}
WRITERS_73 = 'writers-73-unconfirmed'


def approved_inputs(m):
    if m.get('dependencies'):
        if m['schema']==73 and not m['migration']:
            return AUDITED
        return BOOKS if m['schema']==73 else PATCH
    return UPGRADE if m['migration'] else {}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def run(*args, **kw):
    return subprocess.run(args, check=True, **kw)


def output(*args):
    return run(*args, stdout=subprocess.PIPE, text=True).stdout.strip()


def digest(file):
    with open(file, 'rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def validate(m, now):
    require(m['version'] == 2 and m['profile'] in ('content', 'fast', 'standard', 'full'), 'profile')
    require(type(m['migration']) is bool and type(m['schema']) is int and m['schema'] in (70,72,73), 'schema')
    dependencies = m.get('dependencies',False)
    require(type(dependencies) is bool and (m['schema'],m['migration'],dependencies) in (
        (70,False,False),(72,False,False),(72,True,False),(72,False,True),(73,True,True),(73,False,False),(73,False,True)
    ), 'upgrade combination')
    require(not (m['migration'] or dependencies) or (m['backend'] and m['profile']=='full'), 'migration lane')
    for key in ('web', 'api', 'source', 'checked', 'tree'):
        require(SHA.fullmatch(m[key]), key)
    for key in ('policy', 'instance', 'digest'):
        require(DIGEST.fullmatch(m[key]), key)
    require(0 <= now - m['verifiedAt'] <= 86400000 and abs(now - m['issued']) < 300000, 'expired')
    require(type(m['backend']) is bool and type(m['size']) is int and type(m['split']) is int, 'types')
    require(0 < m['split'] <= m['size'] <= LIMIT and m['backend'] == (m['size'] > m['split']), 'size')
    require(not m['backend'] or m['profile'] != 'fast', 'server change on static lane')


def read_package(stream, folder, public_key, policy):
    sig = stream.read(64)
    line = stream.readline(4096)
    require(len(sig) == 64 and line.endswith(b'\n'), 'unsigned release')
    (folder/'manifest').write_bytes(line[:-1])
    (folder/'sig').write_bytes(sig)
    run('openssl', 'pkeyutl', '-verify', '-pubin', '-inkey', public_key, '-rawin',
        '-in', folder/'manifest', '-sigfile', folder/'sig', stdout=subprocess.DEVNULL)
    m = json.loads(line)
    validate(m, time.time()*1000)
    require(m['policy'] == policy, 'publisher upgrade required')
    h = hashlib.sha256()
    for name, size in [('web.tar', m['split']), ('api.tar', m['size']-m['split'])]:
        with (folder/name).open('xb') as f:
            while size:
                part = stream.read(min(size, 65536))
                require(part, 'incomplete upload')
                size -= len(part)
                h.update(part)
                f.write(part)
    require(not stream.read(1) and h.hexdigest() == m['digest'], 'payload checksum')
    return m


def unpack(file, root, server=False, pins=None):
    # Keep the archive parser bounded without exporting that cap to Docker's Go runtime.
    previous = resource.getrlimit(resource.RLIMIT_AS)
    soft, hard = previous
    cap = 192 * 1024**2
    try:
        resource.setrlimit(resource.RLIMIT_AS, (cap if soft == resource.RLIM_INFINITY else min(cap, soft), hard))
        unpack_bounded(file, root, server, pins)
    finally:
        resource.setrlimit(resource.RLIMIT_AS, previous)


def unpack_bounded(file, root, server, pins):
    budget = 128 * 1024**2
    files = {'deploy/test/preview.ts','deploy/test/profiles.html'}
    if pins:
        files.update(pins)
    prefixes = ('backend/src/', 'packages/contracts/src/')
    with tarfile.open(file, 'r|') as archive:
        for i, member in enumerate(archive):
            p = PurePosixPath(member.name)
            budget -= member.size
            require(i < 5000 and budget >= 0 and member.size >= 0 and not p.is_absolute()
                    and '..' not in p.parts and (member.isdir() or member.isreg()), 'unsafe archive')
            if server:
                require(str(p).startswith(prefixes) or str(p) in files or
                        (member.isdir() and any(name.startswith(str(p)+'/') for name in (*files,*prefixes))), 'server path')
                require(not (str(p)+'/').startswith('backend/src/generated/') and not p.name.startswith('.env'), 'generated path')
            target = root/p
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with target.open('xb') as dst:
                    shutil.copyfileobj(archive.extractfile(member), dst)
                target.chmod(0o644)
    if pins:
        for name,checksum in pins.items():
            require((root/name).is_file() and digest(root/name)==checksum, 'migration archive mismatch')
    for path in [root, *root.rglob('*')]:
        if path.is_dir():
            path.chmod(0o755)


SCHEMAS = {
    # SHA-256 of sorted Prisma migration names/checksums and the PostgreSQL 18 catalog.
    70: ('e72e75942081401de0a7e136557ff2d9851c52ae923a54393bd62d594a9a6584',
         '22187b6a9952440b36acdebebfa0f36e842f07a23368ac81a7c578e1ed2ecd5c'),
    72: ('b2fe985809bdc897f2747df775775c8db9a1c26b35d7881724b4e5fb87db9fe3',
         '853d71c1f16f4144aee84f67d24cb91d9a921a211134a64af068923185c05306'),
    73: ('44c79eddcd00c43846e6c21c3bf56d134bb1fdd6b98f9cea721580472ae539c3',
         '450da9779ce503ecb7bc89a75003bfcd36398f44c314e927bdf1bcb1c1ffbbfa'),
}
CATALOG = r"""
WITH objects(item) AS (
    SELECT json_build_array('column',c.table_name,c.column_name,c.data_type,c.udt_schema,c.udt_name,
                            c.is_nullable,c.column_default,c.datetime_precision,c.character_maximum_length,
                            c.numeric_precision,c.numeric_scale,c.collation_name,c.is_identity,c.is_generated,
                            c.generation_expression,format_type(a.atttypid,a.atttypmod))::text
      FROM information_schema.columns c
      JOIN pg_class t ON t.relnamespace='public'::regnamespace AND t.relname=c.table_name
      JOIN pg_attribute a ON a.attrelid=t.oid AND a.attname=c.column_name AND NOT a.attisdropped
     WHERE c.table_schema='public'
    UNION ALL SELECT json_build_array('type',t.typname,t.typtype,t.typnotnull,t.typdefault,
                    CASE WHEN t.typtype='d' THEN format_type(t.typbasetype,t.typtypmod) END,
                    ARRAY(SELECT e.enumlabel FROM pg_enum e WHERE e.enumtypid=t.oid ORDER BY e.enumsortorder))::text
      FROM pg_type t WHERE t.typnamespace='public'::regnamespace
    UNION ALL SELECT json_build_array('constraint',conrelid::regclass::text,conname,
                    pg_get_constraintdef(oid),convalidated)::text
      FROM pg_constraint WHERE connamespace='public'::regnamespace
    UNION ALL SELECT json_build_array('index',indexdef)::text FROM pg_indexes WHERE schemaname='public'
    UNION ALL SELECT json_build_array('trigger',pg_get_triggerdef(t.oid),t.tgenabled)::text
      FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
     WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal
    UNION ALL SELECT json_build_array('function',pg_get_functiondef(oid))::text
      FROM pg_proc WHERE pronamespace='public'::regnamespace AND prokind='f'
)
SELECT encode(sha256(convert_to(string_agg(item,E'\n' ORDER BY item COLLATE "C"),'UTF8')),'hex') FROM objects
"""


def query(sql):
    return output('docker','exec','memoly-test-db-1','psql','-X','-v','ON_ERROR_STOP=1',
                  '-U','postgres','-d','memoly_test','-Atc',sql)


def schema_version():
    rows = query("""SELECT CASE WHEN finished_at IS NOT NULL AND rolled_back_at IS NULL
                    AND applied_steps_count=1 THEN migration_name||'|'||checksum ELSE 'unfinished' END
                    FROM public._prisma_migrations ORDER BY migration_name COLLATE "C" """)
    state = hashlib.sha256(rows.encode()).hexdigest(), query(CATALOG)
    for version,expected in SCHEMAS.items():
        if state==expected:
            return version
    raise ValueError('schema drift or incomplete migration')


def expected_schema(m, folder):
    target = m['schema']
    return PREVIOUS[target] if m['migration'] and not (folder/f'schema-{target}').is_file() else target


def quiescent():
    for service in ('api','mediaworker'):
        require(output('docker','inspect','memoly-test-'+service+'-1','-f','{{.State.Status}}')=='exited', 'writer running')
    require(not output('docker','ps','-aq','--filter','name=^/memoly-test-prisma$'), 'migration still running')
    require(query("""SELECT NOT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database()
                    AND pid<>pg_backend_pid() AND backend_type='client backend')
                    AND NOT EXISTS (SELECT FROM pg_prepared_xacts WHERE database=current_database())""")=='t',
            'database busy')


def preflight(m, stopped=False):
    require(Path.cwd().resolve() == ROOT and os.getuid() == 0, 'wrong host')
    for file in (ROOT, ROOT/'compose.override.yml', ROOT/'receiver.py', ROOT/'receive.sh',
                 ROOT/'publisher.pub', ROOT/'publisher.policy', RELEASES, ROOT/'builds'):
        info = file.lstat()
        require(info.st_uid == 0 and not stat.S_ISLNK(info.st_mode) and not info.st_mode & 0o022, 'ownership')
    require(shutil.disk_usage(ROOT).free > (5 << 30), 'disk space')
    require(int(re.search(r'MemAvailable:\s+(\d+)', Path('/proc/meminfo').read_text())[1]) > 300000, 'memory')
    require(digest('compose.yml') == '23a79fff7ea1bdedcd96d3f3926c402cf1bc4b67c247a758c6d2e6783479752b'
            and digest('next.caddy') == '480a0d8c7db0bc43cdda7cda3607b8e8c31e94d92259653b1e880411778d4600', 'config drift')
    for network in ('private','ingress'):
        require(output('docker','network','inspect','memoly-test_'+network,'-f','{{.Internal}}') == 'true', 'network')
    link = RELEASES/'current'
    require(link.is_symlink() and link.resolve().parent == RELEASES and
            (link/'preview-version.txt').read_text().strip() == m['web'], 'stale web')
    image = output('docker','image','inspect','memoly-test-api:'+m['api'],'-f','{{.Id}}')
    if stopped:
        quiescent()
    else:
        check_services(m['api'], image)
    lines = [m['web']] + ['memoly-test-api:'+m['api']+' '+image+' true']*2
    lines += [digest(name)+'  '+name for name in ('compose.override.yml','next.caddy','compose.yml')]
    require(hashlib.sha256('\n'.join(lines).encode()).hexdigest() == m['instance'], 'stale instance')
    require(output('docker','inspect','memoly-test-db-1','-f','{{range $k,$v:=.NetworkSettings.Networks}}{{$k}}{{end}}')
            == 'memoly-test_private', 'database network')
    require(schema_version()==expected_schema(m,ROOT/'builds'/m['source']), 'unexpected TEST schema')


def check_services(sha, image):
    for name in ('api','mediaworker'):
        box = 'memoly-test-'+name+'-1'
        actual = output('docker','inspect',box,'-f',
            '{{.Config.Image}} {{.Image}} {{.State.Running}} {{.RestartCount}} {{range $k,$v:=.NetworkSettings.Networks}}{{$k}}{{end}}')
        require(actual == 'memoly-test-api:'+sha+' '+image+' true 0 memoly-test_private', 'service drift')
        run('docker','exec',box,'sh','-ec',
            'test "$NODE_ENV" = test && test "$MAX_ENABLED" = false && test "$TELEGRAM_ENABLED" = false && '
            'test -z "$MAX_BOT_TOKEN" && test -z "$TELEGRAM_BOT_TOKEN" && test "$PRIVATE_STORAGE_DRIVER" = filesystem')
    run('docker','exec','memoly-test-api-1','bun','-e',
        "const r=await fetch('http://127.0.0.1:3000/_gate',{headers:{host:'test.memoly.ru'},redirect:'manual'});if(r.status!==302)process.exit(1)")

def verify_image(image_id, target):
    # Check every migration in the actual immutable image, including the inherited 70.
    result = output('docker','run','--rm','--network=none','--entrypoint','bun',image_id,'-e',"""
import {readdirSync,readFileSync,lstatSync} from "node:fs"
import {createHash} from "node:crypto"
const hash=path=>createHash("sha256").update(readFileSync(path)).digest("hex")
const root="/app/backend/prisma/migrations/"
console.log(hash("/app/backend/prisma.config.ts"))
console.log(hash(root+"migration_lock.toml"))
console.log(hash("/app/backend/prisma/schema.prisma"))
for (const name of readdirSync(root).sort()) {
  if(name==="migration_lock.toml")continue
  const file=root+name+"/migration.sql"
  if(!lstatSync(root+name).isDirectory()||!lstatSync(file).isFile())throw Error("migration source")
  console.log(name+"|"+hash(file))
}
""")
    config,lock,schema,ledger=result.split('\n',3)
    require(config=='d5ea73b658b07e3253b56ed871415f35fbd67591df493f9f37aac0a424a5291b' and
            lock=='99836963713b4f5b269ad49af0ed3d7b0b2e336115c2f92dc9ac683d139d0900' and
            schema==(BOOKS if target==73 else UPGRADE)['backend/prisma/schema.prisma'] and
            hashlib.sha256(ledger.encode()).hexdigest()==SCHEMAS[target][0], 'image migration sources')


PATCH_PACKAGES = ['@isaacs/nonrecursive-glob-match','balanced-match','brace-expansion','minimatch']
PDF_PACKAGES = ['@pdf-lib/fontkit','@pdf-lib/standard-fonts','@pdf-lib/upng','dejavu-fonts-ttf','fflate','pako','pdf-lib']


def package_roots(pins):
    return PATCH_PACKAGES + (PDF_PACKAGES if 'pdf.tar' in pins else [])


def prepare_dependencies(src, pins):
    # Only open the byte-pinned, signed GNU tar files. Never install on the host.
    for name in ('patch.tar','pdf.tar'):
        if name in pins:
            require(digest(src/name)==pins[name], 'runtime bundle mismatch')
            unpack(src/name,src/'frozen')
    roots = ['/app/node_modules/'+name for name in package_roots(pins)]
    commands = [
        'RUN rm -rf '+' '.join(roots),
        'COPY --chown=bun:bun frozen/node_modules/ /app/node_modules/',
        'COPY --chown=bun:bun package.json bun.lock /app/',
    ]
    if 'pdf.tar' in pins:
        commands.append('COPY --chown=bun:bun backend/package.json /app/backend/')
    return '\n'.join(commands)+'\n'


def verify_dependencies(image_id, src, pins):
    # Bind the actual image to all frozen bytes, including nested tslib and both fonts.
    files = {path.relative_to(src/'frozen').as_posix():digest(path)
             for path in (src/'frozen').rglob('*') if path.is_file()}
    files.update({path:checksum for path,checksum in pins.items() if path.endswith(('.json','.lock'))})
    expected = hashlib.sha256('\n'.join(sorted(path+'|'+value for path,value in files.items())).encode()).hexdigest()
    script = 'const packages='+json.dumps(package_roots(pins))+';\n'+r"""
import {readdirSync,readFileSync,lstatSync,existsSync} from "node:fs"
import {createHash} from "node:crypto"
process.chdir("/app")
const hash=data=>createHash("sha256").update(data).digest("hex")
const rows=[]
function collect(path) {
  const stat=lstatSync(path)
  if (stat.isDirectory()) for (const name of readdirSync(path)) collect(path+"/"+name)
  else if (stat.isFile()) rows.push(path+"|"+hash(readFileSync(path)))
  else throw Error("non-regular runtime input")
}
for (const name of packages) collect("node_modules/"+name)
collect("package.json")
collect("bun.lock")
if (packages.includes("pdf-lib")) collect("backend/package.json")
function inspect(dir) {
  for (const name of readdirSync(dir,{withFileTypes:true})) {
    const path=dir+"/"+name.name
    if (name.name==="node_modules") {
      if (!name.isDirectory()) throw Error("unexpected dependency link")
      if (path!=="./node_modules" && packages.some(pkg=>existsSync(path+"/"+pkg)))
        throw Error("shadowed runtime dependency")
    }
    if (name.isDirectory()) inspect(path)
  }
}
inspect(".")
console.log(hash(rows.sort().join("\n")))
"""
    actual = output('docker','run','--rm','--network=none','--entrypoint','bun',image_id,'-e',script)
    require(actual==expected, 'image runtime mismatch')


def prepare_api(m, folder):
    src = folder/'src'
    pins = approved_inputs(m)
    unpack(folder/'api.tar',src,True,pins)
    install = prepare_dependencies(src,pins) if m.get('dependencies') else ''
    base = 'memoly-test-api:'+m['api']
    image = 'memoly-test-api:'+m['source']
    generate = '''
COPY --chown=bun:bun backend/prisma/ /app/backend/prisma/
RUN rm -rf /app/backend/src/generated/prisma && chown bun:bun /app/backend/src/generated
USER bun
RUN bun --bun /app/node_modules/prisma/build/index.js generate && test -s src/generated/prisma/client.ts
''' if m['migration'] else ''
    (src/'Dockerfile').write_text('FROM '+base+'''
USER root
RUN mv /app/backend/src /tmp/previous-src && mkdir /app/backend/src && mv /tmp/previous-src/generated /app/backend/src/generated && mv /app/packages/contracts/src /tmp/previous-contracts && rm -rf /tmp/previous-src /tmp/previous-contracts
'''+install+generate+'''
COPY --chown=bun:bun backend/src/ /app/backend/src/
COPY --chown=bun:bun packages/contracts/src/ /app/packages/contracts/src/
COPY --chown=bun:bun deploy/test/ /app/backend/
USER bun
CMD ["bun","preview.ts"]
''')
    if output('docker','image','ls','--quiet',image):
        image_id = output('docker','image','inspect',image,'-f','{{.Id}}')
        require((folder/'retry-image').read_text() == image_id, 'immutable image mismatch')
    else:
        image_id = output('docker','build','--quiet','--network=none','--pull=false',src)
        require(re.fullmatch('sha256:[a-f0-9]{64}',image_id), 'invalid image')
        (folder/'retry-image').write_text(image_id)
        run('docker','image','tag',image_id,image)
    if m['migration']:
        verify_image(image_id,m['schema'])
    if m.get('dependencies'):
        verify_dependencies(image_id,src,pins)
    old = Path('compose.override.yml').read_text()
    require(old.count('image: '+base)==2, 'override drift')
    (folder/'before.yml').write_text(old)
    (folder/'new.yml').write_text(old.replace('image: '+base,'image: '+image))
    run('docker','compose','-f','compose.yml','-f',folder/'new.yml','run','--rm','--no-deps','-T','api','bun','-e',
        '''const e=process.env,d=new URL(e.DATABASE_URL);
if(e.NODE_ENV!=="test" || e.WEBAPP_ORIGIN!=="https://test.memoly.ru" || e.MAX_ENABLED!=="false" ||
 e.TELEGRAM_ENABLED!=="false" || e.MAX_BOT_TOKEN || e.TELEGRAM_BOT_TOKEN || e.PRIVATE_STORAGE_DRIVER!=="filesystem" ||
 d.protocol!=="postgresql:" || d.host!=="db:5432" || d.username!=="memoly_test" || d.pathname!=="/memoly_test" || d.search || d.hash || e.COOKIE_SECURE!=="true") throw Error("isolation");
const {createBackendRuntime}=await import("./src/runtime");const rt=createBackendRuntime();
const {assertMediaProcessorRuntime}=await import("./src/modules/media");await assertMediaProcessorRuntime(rt.env);await rt.close()''')
    return image_id


def backup(folder):
    db = folder/'before.dump'
    with db.open('xb') as f:
        run('docker','exec','memoly-test-db-1','pg_dump','-Fc','-U','postgres','-d','memoly_test',stdout=f)
    with db.open('rb') as f:
        run('docker','exec','-i','memoly-test-db-1','pg_restore','--list',stdin=f,stdout=subprocess.DEVNULL)
    with db.open('rb') as f:
        run('docker','exec','-i','memoly-test-db-1','pg_restore','--file=/dev/null',stdin=f)
    run('tar','-cf',folder/'media.tar','media')
    run('tar','-tf',folder/'media.tar',stdout=subprocess.DEVNULL)
    with (folder/'backups.sha256').open('x') as f:
        for name in ('media.tar','before.dump','before.yml','new.yml'):
            f.write(digest(folder/name)+'  '+str(folder/name)+'\n')
    run('sha256sum','-c','--quiet',folder/'backups.sha256')
    require(digest('compose.override.yml')==digest(folder/'before.yml'), 'override changed during backup')


def migrate(folder, image, src, target):
    require(output('docker','image','inspect','memoly-test-api:'+src,'-f','{{.Id}}')==image, 'image changed')
    pending = folder/'sql-unconfirmed'
    pending.touch(exist_ok=False)
    try:
        run('docker','compose','-f','compose.yml','-f',folder/'new.yml','run','--rm','--no-deps','-T',
            '--name','memoly-test-prisma','api','bun','--bun','/app/node_modules/prisma/build/index.js','migrate','deploy')
    finally:
        # A lost CLI acknowledgement can leave either a completed migration or an unsafe partial state.
        quiescent()
        pending.rename(folder/('schema-'+str(schema_version())))
    require((folder/f'schema-{target}').is_file(), 'migration not completed')


def switch_api(config, sha, image):
    require(output('docker','image','inspect','memoly-test-api:'+sha,'-f','{{.Id}}')==image, 'image changed')
    temp = ROOT/'.preview-config.next'
    shutil.copyfile(config,temp)
    temp.replace('compose.override.yml')
    run('docker','compose','up','-d','--no-deps','api','mediaworker')
    time.sleep(4)
    check_services(sha,image)


def point(name, dest):
    tmp = RELEASES/('.next-'+str(os.getpid()))
    tmp.symlink_to(dest)
    tmp.replace(RELEASES/name)


def stop_book_writers():
    # A failed compose up may already have started either writer.
    try:
        run('docker','compose','stop','api','mediaworker')
        quiescent()
    except (subprocess.CalledProcessError,ValueError):
        try:
            run('docker','stop','memoly-test-api-1','memoly-test-mediaworker-1')
        finally:
            quiescent()


def publish(m, folder):
    src = m['source']
    dest = Path(tempfile.mkdtemp(prefix=src+'.',dir=RELEASES))
    old = os.readlink(RELEASES/'current')
    previous_image = output('docker','image','inspect','memoly-test-api:'+m['api'],'-f','{{.Id}}')
    switched = False
    writers_possible = False
    guard = folder.parent/WRITERS_73
    try:
        unpack(folder/'web.tar',dest)
        require((dest/'index.html').stat().st_size and (dest/'preview-version.txt').read_text() == src+'\n', 'static version')
        image = prepare_api(m,folder) if m['backend'] else previous_image
        preflight(m)
        (folder/'previous').write_text(old+'\n')
        (folder/'image.id').write_text(image+'\n')
        if m['backend']:
            if m['migration']:
                switched=True
                run('docker','compose','stop','api','mediaworker')
                quiescent()
            backup(folder)
            preflight(m,stopped=m['migration'])
            if m['migration'] and expected_schema(m,folder)==PREVIOUS[m['schema']]:
                migrate(folder,image,src,m['schema'])
            switched=True
            if m['migration'] and m['schema']==73:
                # The previous code cannot purge private book files or jobs. Block all
                # subsequent releases, including another SHA, until acceptance is complete.
                with guard.open('x') as pending:
                    pending.write(src+'\n')
                writers_possible = True
            switch_api(folder/'new.yml',src,image)
        point('previous',old)
        point('current',dest.name)
        require(output('docker','exec','memoly-test-preview-1','cat','/preview/current/preview-version.txt')==src,'static probe')
        check_services(src if m['backend'] else m['api'],image)
        if m['migration']:
            require(schema_version()==m['schema'], 'post-switch schema drift')
        (folder/'published').write_text(str(int(time.time()))+'\n')
        if writers_possible:
            guard.unlink()
    except BaseException:
        if writers_possible:
            try:
                stop_book_writers()
            except Exception as error:
                raise ValueError('schema 73 writer shutdown unconfirmed; manual recovery required') from error
            raise ValueError('schema 73 writers stopped; manual recovery required')
        if os.readlink(RELEASES/'current') == dest.name:
            point('current',old)
        if switched:
            if m['migration']:
                require(not (folder/'sql-unconfirmed').exists() and
                        not output('docker','ps','-aq','--filter','name=^/memoly-test-prisma$'), 'uncertain migration')
                require(schema_version()==expected_schema(m,folder), 'unsafe rollback state')
            switch_api(folder/'before.yml',m['api'],previous_image)
        raise
    finally:
        if os.readlink(RELEASES/'current') != dest.name:
            shutil.rmtree(dest)
    print('TEST '+src)


def reserve(folder, final, m):
    require(not (final.parent/WRITERS_73).exists(), 'schema 73 manual recovery required')
    if final.exists():
        require(final.is_dir() and not final.is_symlink() and (final/'failed').is_file()
                and not (final/'published').exists() and not (final/'sql-unconfirmed').exists(),
                'duplicate or unfinished release')
        old = json.loads((final/'manifest').read_text())
        bound = ('tree','source','instance','policy','backend','api','web','profile','schema','migration',
                 'size','split','digest')
        require(old.get('dependencies',False)==m.get('dependencies',False) and all(old[k] == m[k] for k in bound) and
                all(digest(final/name)==digest(folder/name) for name in ('web.tar','api.tar')), 'retry inputs changed')
        for name in ('retry-image','schema-'+str(m['schema'])):
            if (final/name).is_file():
                shutil.copyfile(final/name,folder/name)
        final.rename(final.with_name(final.name+'.failed-'+str(time.time_ns())))
    folder.rename(final)


def main():
    os.umask(0o077)
    require(Path.cwd().resolve()==ROOT and os.getuid()==0, 'TEST only')
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        folder = Path(temp)
        m = read_package(sys.stdin.buffer, folder, ROOT/'publisher.pub', (ROOT/'publisher.policy').read_text().strip())
        with open('.publish.lock','a') as lock, open('/opt/memoly/.selectel-deploy.lock','r+') as host:
            for file in (lock,host):
                fcntl.flock(file,fcntl.LOCK_EX|fcntl.LOCK_NB)
            preflight(m)
            final = ROOT/'builds'/m['source']
            reserve(folder,final,m)
            try:
                publish(m,final)
            except Exception:
                if (final.parent/WRITERS_73).exists():
                    raise
                preflight(m)
                (final/'failed').touch()
                raise


if __name__ == '__main__':
    main()
