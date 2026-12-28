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
    return dict(version=1, api='a'*40, web='b'*40, checked='c'*40, tree='d'*40, source='e'*40,
                policy='a'*64, instance='b'*64, digest=hashlib.sha256(b'payload').hexdigest(),
                issued=now, verifiedAt=now, size=7, split=7, backend=False, profile='fast')


class ReceiverTests(unittest.TestCase):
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
        m=record()
        with tempfile.TemporaryDirectory() as d:
            old=Path(d)/'build'
            new=Path(d)/'candidate'
            old.mkdir()
            new.mkdir()
            for folder in (old,new):
                (folder/'api.tar').write_bytes(b'api')
                (folder/'manifest').write_text(json.dumps(m))
            (old/'retry-image').write_text('image')
            with self.assertRaises(ValueError):
                r.reserve(new,old,m)
            (old/'failed').touch()
            with self.assertRaises(ValueError):
                r.reserve(new,old,{**m,'tree':'changed'})
            r.reserve(new,old,m)
            self.assertEqual((old/'retry-image').read_text(),'image')
            self.assertFalse((old/'failed').exists())

    def test_post_switch_failure_restores_both_components(self):
        with tempfile.TemporaryDirectory() as d,patch.object(r,'RELEASES',Path(d)),patch.object(r,'preflight'),\
             patch.object(r,'prepare_api',return_value='new'),patch.object(r,'switch_api') as switch,\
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


if __name__ == '__main__':
    unittest.main()
