import hashlib
import io
import json
from pathlib import Path
import tempfile
import tarfile
import time
import unittest
from unittest.mock import patch
import receiver as r


def record():
    now=int(time.time()*1000)
    return dict(version=2, schema=70, migration=False, api='a'*40, web='b'*40, checked='c'*40, tree='d'*40, source='e'*40,
                policy='a'*64, instance='b'*64, digest=hashlib.sha256(b'payload').hexdigest(),
                issued=now, verifiedAt=now, size=7, split=7, backend=False, profile='fast')


class ReceiverTests(unittest.TestCase):
    def test_partial_or_mismatched_migrations_are_never_a_retry(self):
        baseline='first|sum'
        ready='first|sum\nsecond|sum'
        states={70:(hashlib.sha256(baseline.encode()).hexdigest(),'catalog-70'),
                72:(hashlib.sha256(ready.encode()).hexdigest(),'catalog-72')}
        for ledger,catalog,expected in [(baseline,'catalog-70',70),(ready,'catalog-72',72),
                                        (ready,'catalog-70',None),(baseline,'catalog-72',None),
                                        (ready+'\nfailed','catalog-72',None),('first|bad','catalog-70',None)]:
            with patch.object(r,'SCHEMAS',states),patch.object(r,'output',side_effect=[ledger,catalog]):
                if expected:
                    self.assertEqual(r.schema_version(),expected)
                else:
                    with self.assertRaisesRegex(ValueError,'schema drift'):
                        r.schema_version()

    def test_server_archive_separates_signed_schema_and_refuses_drift(self):
        path='backend/prisma/schema.prisma'
        migration='backend/prisma/migrations/20261228120000_gift_events/migration.sql'
        entries={path:b'schema',migration:b'sql'}
        pins={p:hashlib.sha256(data).hexdigest() for p,data in entries.items()}
        for contents,mode,valid in [(entries,False,False),(entries,True,True),({path:b'schema'},True,False),
                                    ({**entries,path:b'new'},True,False),({**entries,'backend/prisma.config.ts':b'x'},True,False),
                                    ({**entries,'backend/prisma/migrations/other/migration.sql':b'x'},True,False)]:
            with tempfile.TemporaryDirectory() as d:
                folder=Path(d)
                with tarfile.open(folder/'input.tar','w') as archive:
                    for name,data in contents.items():
                        info=tarfile.TarInfo(name)
                        info.size=len(data)
                        archive.addfile(info,io.BytesIO(data))
                if valid:
                    r.unpack(folder/'input.tar',folder/'src',True,pins if mode else None)
                    self.assertEqual((folder/'src'/migration).read_bytes(),b'sql')
                else:
                    with self.assertRaises(ValueError):
                        r.unpack(folder/'input.tar',folder/'src',True,pins if mode else None)

    def test_only_full_backend_may_upgrade_to_72(self):
        m={**record(), 'schema':72,'migration':True,'backend':True,'split':3,'profile':'full'}
        r.validate(m,m['issued'])
        for changes in (dict(version=1),dict(profile='standard'),dict(schema=70),dict(schema=71),
                        dict(migration=1),dict(backend=False,split=7)):
            with self.assertRaises(ValueError):
                r.validate({**m,**changes},m['issued'])
        static={**record(),'schema':72}
        r.validate(static,static['issued'])

    def test_73_and_dependency_only_rollout_require_full_and_exact_inputs(self):
        for version in (72,73):
            m={**record(),'schema':version,'migration':version==73,'dependencies':True,
               'backend':True,'split':3,'profile':'full'}
            r.validate(m,m['issued'])
            for changes in (dict(profile='standard'),dict(schema=70),dict(schema=74),
                            dict(migration=1),dict(dependencies=1),dict(backend=False,split=7)):
                with self.assertRaises(ValueError):
                    r.validate({**m,**changes},m['issued'])
            if version==73:
                with self.assertRaises(ValueError):
                    r.validate({**m,'dependencies':False},m['issued'])
                static={**record(),'schema':73}
                r.validate(static,static['issued'])
                audit={**m,'migration':False}
                r.validate(audit,m['issued'])
                self.assertEqual(r.approved_inputs(audit),r.AUDITED)
                self.assertEqual(set(r.AUDITED),{'package.json','bun.lock','backend/package.json','patch.tar','pdf.tar'})
                for field in ('package.json','bun.lock','patch.tar'):
                    self.assertNotEqual(r.AUDITED[field],r.BOOKS[field])
                for changes in (dict(profile='standard'),dict(backend=False,split=7)):
                    with self.assertRaises(ValueError):
                        r.validate({**audit,**changes},m['issued'])
            else:
                with self.assertRaises(ValueError):
                    r.validate({**m,'migration':True},m['issued'])

    def test_dependency_bundle_is_rejected_before_unpack_and_markers_are_target_specific(self):
        m={**record(),'schema':73,'migration':True,'dependencies':True}
        self.assertEqual(r.approved_inputs(m),r.BOOKS)
        self.assertEqual(r.approved_inputs({**m,'schema':72,'migration':False}),r.PATCH)
        self.assertEqual(r.approved_inputs({**m,'schema':72,'dependencies':False}),r.UPGRADE)
        with tempfile.TemporaryDirectory() as d:
            folder=Path(d)
            (folder/'schema-72').touch()
            self.assertEqual(r.expected_schema(m,folder),72)
            (folder/'schema-73').touch()
            self.assertEqual(r.expected_schema(m,folder),73)
            (folder/'patch.tar').write_bytes(b'tampered')
            with patch.object(r,'unpack') as unpack,self.assertRaisesRegex(ValueError,'runtime bundle'):
                r.prepare_dependencies(folder,r.BOOKS)
            unpack.assert_not_called()

    def test_real_entry_preserves_subprocess_limits_before_and_after_unpack(self):
        before=r.resource.getrlimit(r.resource.RLIMIT_AS)
        limit=192*1024**2
        expected=limit if before[0]==r.resource.RLIM_INFINITY else min(limit,before[0])
        observed=[]
        def inspect(*args):
            observed.append(r.resource.getrlimit(r.resource.RLIMIT_AS))
            if len(observed)==2:
                raise ValueError('bad archive')
        with patch.object(r,'unpack_bounded',side_effect=inspect):
            r.unpack('site',None)
            self.assertEqual(r.resource.getrlimit(r.resource.RLIMIT_AS),before)
            with self.assertRaisesRegex(ValueError,'bad archive'):
                r.unpack('api',None,True)
        self.assertEqual(observed,[(expected,before[1])]*2)
        self.assertEqual(r.resource.getrlimit(r.resource.RLIMIT_AS),before)
        with patch.object(r.os,'getuid',return_value=0),patch.object(r,'ROOT',Path.cwd()), \
             patch.object(r.tempfile,'TemporaryDirectory',side_effect=RuntimeError('before preflight')), \
             patch.object(r.os,'umask'),patch.object(r.resource,'setrlimit') as set_limit:
            with self.assertRaisesRegex(RuntimeError,'before preflight'):
                r.main()
            set_limit.assert_not_called()

    def test_expired_wrong_mode_and_malformed(self):
        m=record()
        r.validate(m,m['issued'])
        for changes in (dict(issued=0),dict(verifiedAt=0),dict(profile='skip'),dict(source='../bad'),
                        dict(split=3),dict(size=r.LIMIT+1),dict(backend=True,split=3)):
            with self.assertRaises(ValueError):
                r.validate({**m,**changes},m['issued'])

    def test_transport(self):
        m=record()
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            r.run('openssl','genpkey','-algorithm','ED25519','-out',root/'key')
            r.run('openssl','pkey','-in',root/'key','-pubout','-out',root/'pub')
            doc=json.dumps(m).encode()
            (root/'doc').write_bytes(doc)
            sig=r.run('openssl','pkeyutl','-sign','-inkey',root/'key','-rawin','-in',root/'doc',stdout=r.subprocess.PIPE).stdout
            data=sig+doc+b'\npayload'
            with tempfile.TemporaryDirectory(dir=root) as work:
                self.assertEqual(r.read_package(io.BytesIO(data),Path(work),root/'pub',m['policy']),m)
            for bad in (b'old',data+b'x',data[:-1],data[:-1]+b'x',data.replace(b'fast',b'full')):
                with tempfile.TemporaryDirectory(dir=root) as work,self.assertRaises((ValueError,r.subprocess.CalledProcessError)):
                    r.read_package(io.BytesIO(bad),Path(work),root/'pub',m['policy'])

    def test_refuse_traversal_links_and_arbitrary_server_files(self):
        for name,kind in [('../file',tarfile.REGTYPE),('/file',tarfile.REGTYPE),('backend/src/link',tarfile.SYMTYPE),
                         ('backend/src/hard',tarfile.LNKTYPE),('Dockerfile',tarfile.REGTYPE),('backend/src/generated/key',tarfile.REGTYPE)]:
            with tempfile.TemporaryDirectory() as d:
                f=Path(d)/'input.tar'
                with tarfile.open(f,'w') as archive:
                    entry=tarfile.TarInfo(name)
                    entry.type=kind
                    archive.addfile(entry)
                with self.assertRaises(ValueError):
                    r.unpack(f,Path(d)/'src',True)

    def test_only_confirmed_failed_same_input_can_retry(self):
        for target in (72,73):
            with self.subTest(target=target):
                self.check_retry(target)

    def check_retry(self,target):
        m={**record(),'schema':target,'migration':True,'dependencies':target==73,'profile':'full','backend':True,'split':3,
           'size':6,'digest':hashlib.sha256(b'webapi').hexdigest()}
        with tempfile.TemporaryDirectory() as d:
            old=Path(d)/'build'
            new=Path(d)/'candidate'
            old.mkdir()
            new.mkdir()
            for folder in (old,new):
                (folder/'web.tar').write_bytes(b'web')
                (folder/'api.tar').write_bytes(b'api')
                (folder/'manifest').write_text(json.dumps(m))
            (old/'retry-image').write_text('image')
            (old/f'schema-{target}').touch()
            with self.assertRaises(ValueError):
                r.reserve(new,old,m)
            (old/'failed').touch()
            with self.assertRaises(ValueError):
                r.reserve(new,old,{**m,'tree':'changed'})
            with self.assertRaises(ValueError):
                r.reserve(new,old,{**m,'migration':False,'schema':target})
            with self.assertRaises(ValueError):
                r.reserve(new,old,{**m,'dependencies':not m['dependencies']})
            (new/'web.tar').write_bytes(b'bad')
            with self.assertRaisesRegex(ValueError,'retry inputs changed'):
                r.reserve(new,old,{**m,'digest':hashlib.sha256(b'badapi').hexdigest()})
            (new/'web.tar').write_bytes(b'web')
            with self.assertRaisesRegex(ValueError,'retry inputs changed'):
                r.reserve(new,old,{**m,'split':2})
            (old/'web.tar').write_bytes(b'bad')
            with self.assertRaisesRegex(ValueError,'retry inputs changed'):
                r.reserve(new,old,m)
            (old/'web.tar').write_bytes(b'web')
            r.reserve(new,old,{**m,'issued':m['issued']+1000})
            self.assertEqual((old/'retry-image').read_text(),'image')
            self.assertTrue((old/f'schema-{target}').is_file())
            self.assertFalse((old/'failed').exists())

    def test_post_switch_failure_restores_both_components(self):
        with tempfile.TemporaryDirectory() as d,patch.object(r,'RELEASES',Path(d)),patch.object(r,'preflight'),\
             patch.object(r,'prepare_api',return_value='new'),patch.object(r,'backup'),patch.object(r,'switch_api') as switch,\
             patch.object(r,'output',side_effect=['old','unexpected']):
            m={**record(),'backend':True}
            folder=Path(d)
            (folder/'current').symlink_to('before')
            with tarfile.open(folder/'web.tar','w') as archive:
                for name,data in [('index.html',b'abc'),('preview-version.txt',(m['source']+'\n').encode())]:
                    info=tarfile.TarInfo(name)
                    info.size=len(data)
                    archive.addfile(info,io.BytesIO(data))
            with self.assertRaisesRegex(ValueError,'static probe'):
                r.publish(m,folder)
            self.assertEqual(r.os.readlink(folder/'current'),'before')
            self.assertEqual(switch.call_count,2)
            switch.assert_called_with(folder/'before.yml',m['api'],'old')

    def test_backup_before_sql_recovery_and_retry_without_reapplication(self):
        for before,target in [(70,72),(72,73)]:
            with self.subTest(target=target):
                self.check_upgrade(before,target)

    def check_upgrade(self,before,target):
        scenarios=['failed-backup','busy','partial','uncertain','lost-ack','rollback','retry']
        if target==73:
            scenarios.extend(['partial-start','post-start-unknown','stop-failure','stop-unknown'])
        for scenario in scenarios:
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory() as d:
                root=Path(d)
                folder=root/'build'
                folder.mkdir()
                m={**record(),'schema':target,'migration':True,'dependencies':target==73,'profile':'full','backend':True,'split':3}
                (root/'current').symlink_to('before')
                with tarfile.open(folder/'web.tar','w') as archive:
                    for name,data in [('index.html',b'abc'),('preview-version.txt',(m['source']+'\n').encode())]:
                        info=tarfile.TarInfo(name)
                        info.size=len(data)
                        archive.addfile(info,io.BytesIO(data))
                calls=[]
                guard=root/'writers-73-unconfirmed'
                started=False
                def start(config,sha,image):
                    nonlocal started
                    if sha==m['source'] and target==73:
                        self.assertEqual(guard.read_text().strip(),m['source'])
                        started=True
                        if scenario=='partial-start':
                            raise ValueError('only one writer started')
                        (root/'private-artifact').write_bytes(b'new book')

                if scenario=='retry':
                    (folder/f'schema-{target}').touch()
                def command(*args,**kw):
                    if 'stop' in args:
                        calls.append('stop')
                        if started and scenario=='stop-failure' and 'compose' in args:
                            raise r.subprocess.CalledProcessError(1,args)
                        if started:
                            self.assertEqual(args[-2:],('memoly-test-api-1','memoly-test-mediaworker-1')
                                             if 'compose' not in args else ('api','mediaworker'))
                    if 'migrate' in args:
                        self.assertEqual(calls,['stop','backup'])
                        calls.append('SQL')
                        if scenario in ('partial','lost-ack'):
                            raise ValueError('CLI failed')
                def backup(_):
                    self.assertEqual(calls,['stop'])
                    calls.append('backup')
                    if scenario=='failed-backup':
                        raise ValueError('bad backup')
                def version():
                    if started and scenario=='post-start-unknown':
                        raise ValueError('cannot confirm schema')
                    if scenario=='partial' and 'SQL' in calls:
                        raise ValueError('schema drift')
                    if scenario=='uncertain':
                        return before
                    return target if 'SQL' in calls or scenario=='retry' else before
                def idle():
                    if started:
                        calls.append('quiescent')
                        if scenario=='stop-unknown':
                            raise ValueError('writer still active')
                    if scenario=='busy' or (scenario=='uncertain' and 'SQL' in calls):
                        raise ValueError('writer')
                def probe(*args):
                    if 'image' in args:
                        return 'new' if 'memoly-test-api:'+m['source'] in args else 'old'
                    if 'cat' in args:
                        return 'stale' if scenario in ('rollback','stop-failure','stop-unknown') else m['source']
                    return ''
                with patch.object(r,'RELEASES',root),patch.object(r,'prepare_api',return_value='new'), \
                     patch.object(r,'run',side_effect=command),patch.object(r,'output',side_effect=probe), \
                     patch.object(r,'preflight'),patch.object(r,'backup',side_effect=backup), \
                     patch.object(r,'schema_version',side_effect=version),patch.object(r,'check_services'), \
                     patch.object(r,'quiescent',side_effect=idle), \
                     patch.object(r,'switch_api',side_effect=start) as switch:
                    if scenario=='retry':
                        r.publish(m,folder)
                        self.assertNotIn('SQL',calls)
                        self.assertTrue((folder/'published').is_file())
                        self.assertFalse(guard.exists())
                    elif target==73 and scenario in ('rollback','partial-start','post-start-unknown','stop-failure','stop-unknown'):
                        reason='shutdown unconfirmed' if scenario=='stop-unknown' else 'writers stopped'
                        with self.assertRaisesRegex(ValueError,reason+'; manual recovery'):
                            r.publish(m,folder)
                        switch.assert_called_once_with(folder/'new.yml',m['source'],'new')
                        self.assertEqual(guard.read_text().strip(),m['source'])
                        self.assertEqual(calls[-2:],['stop','quiescent'])
                        if scenario=='stop-unknown':
                            self.assertEqual(calls[-4:],['stop','quiescent','stop','quiescent'])
                        self.assertFalse((folder/'published').exists())
                        self.assertTrue((folder/'schema-73').is_file())
                        if scenario!='partial-start':
                            self.assertEqual((root/'private-artifact').read_bytes(),b'new book')
                        (folder/'failed').touch()
                        for final in (folder,root/'different-release'):
                            with self.assertRaisesRegex(ValueError,'manual recovery'):
                                r.reserve(root/'candidate',final,m)
                    else:
                        with self.assertRaises(ValueError):
                            r.publish(m,folder)
                        self.assertEqual(r.os.readlink(root/'current'),'before')
                        self.assertFalse(guard.exists())
                        self.assertEqual((folder/f'schema-{target}').is_file(),scenario in ('lost-ack','rollback'))
                        if scenario in ('busy','failed-backup'):
                            self.assertNotIn('SQL',calls)
                        if scenario in ('partial','uncertain'):
                            switch.assert_not_called()
                        else:
                            switch.assert_called_with(folder/'before.yml',m['api'],'old')


if __name__ == '__main__':
    unittest.main()
