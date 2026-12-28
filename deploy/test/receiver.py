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
    require(m['version'] == 1 and m['profile'] in ('content', 'fast', 'standard', 'full'), 'profile')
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


def unpack(file, root, server=False):
    # Keep the archive parser bounded without exporting that cap to Docker's Go runtime.
    previous = resource.getrlimit(resource.RLIMIT_AS)
    soft, hard = previous
    cap = 192 * 1024**2
    try:
        resource.setrlimit(resource.RLIMIT_AS, (cap if soft == resource.RLIM_INFINITY else min(cap, soft), hard))
        unpack_bounded(file, root, server)
    finally:
        resource.setrlimit(resource.RLIMIT_AS, previous)


def unpack_bounded(file, root, server):
    budget = 128 * 1024**2
    with tarfile.open(file, 'r|') as archive:
        for i, member in enumerate(archive):
            p = PurePosixPath(member.name)
            budget -= member.size
            require(i < 5000 and budget >= 0 and member.size >= 0 and not p.is_absolute()
                    and '..' not in p.parts and (member.isdir() or member.isreg()), 'unsafe archive')
            if server and not member.isdir():
                require(str(p).startswith(('backend/src/', 'packages/contracts/src/'))
                        or str(p) in ('deploy/test/preview.ts', 'deploy/test/profiles.html'), 'server path')
                require(not str(p).startswith('backend/src/generated/') and not p.name.startswith('.env'), 'generated path')
            target = root/p
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with target.open('xb') as dst:
                    shutil.copyfileobj(archive.extractfile(member), dst)
                target.chmod(0o644)
    for path in [root, *root.rglob('*')]:
        if path.is_dir():
            path.chmod(0o755)


def preflight(m):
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
    check_services(m['api'], image)
    lines = [m['web']] + ['memoly-test-api:'+m['api']+' '+image+' true']*2
    lines += [digest(name)+'  '+name for name in ('compose.override.yml','next.caddy','compose.yml')]
    require(hashlib.sha256('\n'.join(lines).encode()).hexdigest() == m['instance'], 'stale instance')
    require(output('docker','inspect','memoly-test-db-1','-f','{{range $k,$v:=.NetworkSettings.Networks}}{{$k}}{{end}}')
            == 'memoly-test_private', 'database network')
    require(output('docker','exec','memoly-test-db-1','psql','-U','postgres','-d','memoly_test','-Atc',
        "select count(*), max(migration_name), count(*) filter (where finished_at is null or rolled_back_at is not null) from _prisma_migrations")
        == '70|20261228094000_question_history|0', 'schema drift')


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

def prepare_api(m, folder):
    src = folder/'src'
    unpack(folder/'api.tar',src,True)
    base = 'memoly-test-api:'+m['api']
    image = 'memoly-test-api:'+m['source']
    (src/'Dockerfile').write_text('FROM '+base+'''
USER root
RUN mv /app/backend/src /tmp/previous-src && mkdir /app/backend/src && mv /tmp/previous-src/generated /app/backend/src/generated && mv /app/packages/contracts/src /tmp/previous-contracts && rm -rf /tmp/previous-src /tmp/previous-contracts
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
    old = Path('compose.override.yml').read_text()
    require(old.count('image: '+base)==2, 'override drift')
    (folder/'before.yml').write_text(old)
    (folder/'new.yml').write_text(old.replace('image: '+base,'image: '+image))
    run('docker','compose','-f','compose.yml','-f',folder/'new.yml','run','--rm','--no-deps','-T','api','bun','-e',
        '''const e=process.env,d=new URL(e.DATABASE_URL);
if(e.NODE_ENV!=="test" || e.WEBAPP_ORIGIN!=="https://test.memoly.ru" || e.MAX_ENABLED!=="false" ||
 e.TELEGRAM_ENABLED!=="false" || e.MAX_BOT_TOKEN || e.TELEGRAM_BOT_TOKEN || e.PRIVATE_STORAGE_DRIVER!=="filesystem" ||
 d.host!=="db:5432" || d.username!=="memoly_test" || d.pathname!=="/memoly_test" || d.search || e.COOKIE_SECURE!=="true") throw Error("isolation");
const {createBackendRuntime}=await import("./src/runtime");const rt=createBackendRuntime();
const {assertMediaProcessorRuntime}=await import("./src/modules/media");await assertMediaProcessorRuntime(rt.env);await rt.close()''')
    db = folder/'before.dump'
    with db.open('xb') as f:
        run('docker','exec','memoly-test-db-1','pg_dump','-Fc','-U','postgres','-d','memoly_test',stdout=f)
    with db.open('rb') as f:
        run('docker','exec','-i','memoly-test-db-1','pg_restore','--list',stdin=f,stdout=subprocess.DEVNULL)
    run('tar','-cf',folder/'media.tar','media')
    run('tar','-tf',folder/'media.tar',stdout=subprocess.DEVNULL)
    with (folder/'backups.sha256').open('x') as f:
        for name in ('media.tar','before.dump','before.yml','new.yml'):
            f.write(digest(folder/name)+'  '+str(folder/name)+'\n')
    run('sha256sum','-c','--quiet',folder/'backups.sha256')
    return image_id


def switch_api(config, sha, image):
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


def publish(m, folder):
    src = m['source']
    dest = Path(tempfile.mkdtemp(prefix=src+'.',dir=RELEASES))
    old = os.readlink(RELEASES/'current')
    previous_image = output('docker','image','inspect','memoly-test-api:'+m['api'],'-f','{{.Id}}')
    switched = False
    try:
        unpack(folder/'web.tar',dest)
        require((dest/'index.html').stat().st_size and (dest/'preview-version.txt').read_text() == src+'\n', 'static version')
        image = prepare_api(m,folder) if m['backend'] else previous_image
        preflight(m)
        (folder/'previous').write_text(old+'\n')
        (folder/'image.id').write_text(image+'\n')
        if m['backend']:
            switched=True
            switch_api(folder/'new.yml',src,image)
        point('previous',old)
        point('current',dest.name)
        require(output('docker','exec','memoly-test-preview-1','cat','/preview/current/preview-version.txt')==src,'static probe')
        check_services(src if m['backend'] else m['api'],image)
        (folder/'published').write_text(str(int(time.time()))+'\n')
    except BaseException:
        if os.readlink(RELEASES/'current') == dest.name:
            point('current',old)
        if switched:
            switch_api(folder/'before.yml',m['api'],previous_image)
        raise
    finally:
        if os.readlink(RELEASES/'current') != dest.name:
            shutil.rmtree(dest)
    print('TEST '+src)


def reserve(folder, final, m):
    if final.exists():
        require(final.is_dir() and not final.is_symlink() and (final/'failed').is_file()
                and not (final/'published').exists(), 'duplicate or unfinished release')
        old = json.loads((final/'manifest').read_text())
        require(all(old[k] == m[k] for k in ('tree', 'source', 'instance', 'policy', 'backend'))
                and digest(final/'api.tar') == digest(folder/'api.tar'), 'retry inputs changed')
        if (final/'retry-image').is_file():
            shutil.copyfile(final/'retry-image',folder/'retry-image')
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
                preflight(m)
                (final/'failed').touch()
                raise


if __name__ == '__main__':
    main()
