"""Reproduce artifact swaps and failed rollback checks without a Docker daemon."""
import argparse
from contextlib import contextmanager
import io
import json
import tarfile
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

if __package__:
    from . import ci_bundle as ci
else:
    import ci_bundle as ci


class BundleTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.args = argparse.Namespace(bundle=self.root, sha='a' * 40, run='42', attempt='1', arch='amd64',
                                       jar=self.root / 'verified.jar', local_jdk=False)
        self.args.jar.write_bytes(b'verified')
        (self.root / 'candidate.tar').write_bytes(b'image')
        self.image = 'sha256:' + 'b' * 64
        self.record = ci.identity(self.args) | dict(image_id=self.image,
            jar_sha256=ci.digest(self.args.jar), tar_sha256=ci.digest(self.root / 'candidate.tar'))
        ci.write_manifest(self.root, self.record)

    def test_exact_identity_and_jar_required_when_supplied(self):
        self.assertEqual(ci.verify(self.args), self.record)
        for key, changed in [('sha', 'c' * 40), ('run', '43'), ('attempt', '2'), ('arch', 'arm64'), ('local_jdk', True)]:
            with self.subTest(key=key), patch.object(self.args, key, changed), self.assertRaises(ci.Failure):
                ci.verify(self.args)
        self.args.jar.write_bytes(b'other build')
        with self.assertRaises(ci.Failure):
            ci.verify(self.args)

    def test_ci_attempt_required_and_legacy_local_jdk_preserved(self):
        with patch.object(self.args, 'attempt', None):
            with self.assertRaisesRegex(ci.Failure, 'attempt'):
                ci.identity(self.args)
            with patch.object(self.args, 'local_jdk', True):
                legacy = ci.identity(self.args)
                self.assertNotIn('attempt', legacy)
                self.assertNotIn('attempt', ci.labels_for(legacy))
                self.assertEqual(legacy['tag'], 'subway-alert:local-jdk-' + 'a' * 40 + '-42-amd64')

    def test_other_attempt_stops_before_docker_load(self):
        with patch.object(self.args, 'attempt', '2'), patch.object(ci, 'docker') as engine:
            with self.assertRaisesRegex(ci.Failure, 'provenance'):
                ci.load(self.args)
            engine.assert_not_called()

    def test_modified_tar_or_manifest_stops_before_load(self):
        for name in ['candidate.tar', 'manifest.json', 'SHA256SUMS']:
            with self.subTest(name=name), patch.object(ci, 'docker') as engine:
                file = self.root / name
                orig = file.read_bytes()
                file.write_bytes(orig + b' ')
                with self.assertRaises(ci.Failure):
                    ci.verify(self.args)
                file.write_bytes(orig)
                engine.assert_not_called()

    def test_recomputed_checksums_do_not_bypass_labels_or_source(self):
        for key, changed in [('repo', 'other/server'), ('tag', 'server:latest'),
                             ('image_id', '1234'), ('arch', 'arm64'), ('tar_sha256', 'a' * 64)]:
            with self.subTest(key=key):
                ci.write_manifest(self.root, self.record | {key: changed})
                with self.assertRaises(ci.Failure):
                    ci.verify(self.args)

    def test_repacked_archive_must_only_name_the_expected_tag(self):
        path = self.root / 'candidate.tar'
        for tags in [[self.record['tag'], 'other:tag'], ['other:tag']]:
            with tarfile.open(path, 'w') as tar:
                payload = json.dumps([{'RepoTags': tags}]).encode()
                entry = tarfile.TarInfo('manifest.json')
                entry.size = len(payload)
                tar.addfile(entry, io.BytesIO(payload))
            ci.write_manifest(self.root, self.record | {'tar_sha256': ci.digest(path)})
            with patch.object(ci, 'docker') as engine, self.assertRaisesRegex(ci.Failure, 'tar-tag'):
                ci.load(self.args)
            engine.assert_not_called()

    def test_loaded_id_and_labels_checked_separately(self):
        for name in ['image_id', 'arch', 'jar_sha256', 'sha', 'run', 'attempt', 'runtime']:
            with self.subTest(name=name), patch.object(ci, 'inspect_image',
                    return_value=self.record | {name: 'unexpected'}), self.assertRaises(ci.Failure):
                ci.verify_image(self.record)

    def test_metadata_rejects_untrusted_or_ambiguous_values(self):
        for key, changed in [('sha', 'HEAD'), ('run', '-4'), ('arch', 'x86_64')]:
            with self.subTest(key=key), patch.object(self.args, key, changed), self.assertRaises(ci.Failure):
                ci.identity(self.args)

    def test_failed_restore_blocks_otherwise_passing_candidate(self):
        report = {}
        with patch.object(ci, 'container'), patch.object(ci, 'probe',
                side_effect=[None, None, ci.Failure('restore')]), patch.object(ci, 'docker'):
            with self.assertRaisesRegex(ci.Failure, 'restore'):
                ci.rehearse(self.record, report)
        self.assertEqual(report['rollback'], 'failed')

    def test_failure_still_restarts_previous_instance_and_fails_the_gate(self):
        events = []
        @contextmanager
        def container(record, token):
            name = 'candidate' if token else 'baseline'
            events.append('create-' + name)
            try:
                yield name
            finally:
                events.append('remove-' + name)

        def probe(container, token):
            events.append('probe-' + container)
            if container == 'candidate':
                raise ci.Failure('simulated failure')

        with patch.object(ci, 'container', container), patch.object(ci, 'probe', probe), \
                patch.object(ci, 'docker', side_effect=lambda action, *a: events.append(action)):
            with self.assertRaisesRegex(ci.Failure, 'simulated failure'):
                ci.rehearse(self.record)
        self.assertEqual(events, ['create-baseline', 'probe-baseline', 'stop', 'create-candidate',
                                 'probe-candidate', 'remove-candidate', 'start', 'probe-baseline',
                                 'remove-baseline'])


if __name__ == '__main__':
    unittest.main()
