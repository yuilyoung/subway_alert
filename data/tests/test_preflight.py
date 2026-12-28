"""No Docker, local credentials, cloud SDKs or network needed."""
import contextlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'deploy'))
import preflight


class OfflinePreflightTests(unittest.TestCase):
    def run_cli(self, *arguments):
        with tempfile.TemporaryDirectory() as work:
            result = subprocess.run(
                [sys.executable, '-IB', str(ROOT / 'deploy/preflight.py'), *arguments],
                env={'FCM_ENABLED': 'true', 'SEOUL_SUBWAY_KEY': 'fake-never-echo',
                     'SUBWAY_API_TOKENS': 'fake-never-echo', 'COMPOSE_FILE': 'ignore.yaml'},
                cwd=work, capture_output=True, text=True, timeout=10, check=False)
            self.assertEqual(list(Path(work).iterdir()), [])
        self.assertNotIn('fake-never-echo', result.stdout + result.stderr)
        self.assertEqual(result.stderr, '')
        return result

    def test_offline_defaults_never_approve_release(self):
        result = self.run_cli()
        self.assertEqual(result.returncode, 0)
        for marker in ('TEST PASS', 'RELEASE BLOCKED', '127.0.0.1', '840', '1,000', 'FCM', '120초'):
            self.assertIn(marker, result.stdout)
        release = self.run_cli('--require-release', '--json')
        self.assertEqual(release.returncode, 1)
        report = json.loads(release.stdout)
        self.assertEqual(report['test'], 'PASS')
        self.assertEqual(report['release'], 'BLOCKED')
        self.assertTrue({'live', 'fcm', 'quota', 'resources'} <= report['blockers'].keys())

    def test_template_and_source_drift_fails_without_echoing_the_mutation(self):
        cases = [
            ('compose.yaml', 'host_ip: 127.0.0.1', 'host_ip: 0.0.0.0'),
            ('compose.yaml', '    environment:', '      - "9090:8080"\n    environment:'),
            ('compose.yaml', 'FCM_ENABLED: "false"', '# FCM_ENABLED: "false"\n      FCM_ENABLED: "true"'),
            ('compose.yaml', 'SEOUL_SUBWAY_KEY: "sample"', 'SEOUL_SUBWAY_KEY: "fake-never-echo"'),
            ('compose.yaml', '    environment:', '    //unknown: 1\n    environment:'),
            ('compose.yaml', '    init: true', '    init: true\n    scale: 2'),
            ('compose.yaml', '    read_only: true', '    read_only: false'),
            ('compose.device.yaml', 'ports: !override', 'ports:'),
            ('compose.device.yaml', 'read_only: true', 'read_only: false'),
            ('compose.device.yaml', 'DEVICE_FIREBASE_PROJECT_ID:?', 'DEVICE_FIREBASE_PROJECT_ID:-'),
            ('compose.device.yaml', 'DEVICE_SEOUL_SUBWAY_KEY:-sample', 'DEVICE_SEOUL_SUBWAY_KEY:-fake-never-echo'),
            ('.github/workflows/ci.yml', 'default: false', 'default: true'),
            ('.github/workflows/ci.yml', "if: github.event_name == 'workflow_dispatch' && inputs.firebase_android",
             'if: always()'),
            ('SeoulTrainProvider.java', 'DAILY_LIVE_PAGES = 1000', 'DAILY_LIVE_PAGES = 1200'),
            ('SeoulTrainProvider.java', 'if(!sample)reserveLivePage();', '// if(!sample)reserveLivePage();'),
            ('SeoulTrainProvider.java', 'if(!sample)reserveLivePage();', '/* if(!sample)reserveLivePage(); */'),
            ('SeoulTrainProvider.java', 'pagesUsed++;', ''),
            ('ApiRateLimits.java', 'liveUsed++;', ''),
            ('ApiRateLimits.java', 'today.isAfter(liveDate)', '!today.equals(liveDate)'),
            ('ApiRateLimits.java', 'today.isBefore(liveDate)', 'false'),
            ('ApiAccessFilter.java', 'if(key<0)', 'if(false)'),
            ('ApiAccessFilter.java', 'if(tokenHashes.isEmpty())', 'if(false)'),
            ('NotificationConfiguration.java', '!"true".equalsIgnoreCase(enabled)', 'false'),
            ('mobile/app.config.js', 'const googleServicesFile=', '// const googleServicesFile='),
            ('mobile/app.config.js', 'process.env.GOOGLE_SERVICES_JSON;', 'null;'),
            ('MonitorScheduler.java', 'SeoulTrainProvider.sample(', 'SeoulTrainProvider.configured('),
            ('MonitorService.java', '!"TEST".equals(req.mode())', '!"LIVE".equals(req.mode())'),
            ('DispatchBudget.java', 'BATCH=10', 'BATCH=100'),
            ('DispatchBudget.java', 'CAPACITY=2*BATCH', 'CAPACITY=50*BATCH'),
            ('MonitorScheduler.java', 'public void dispatch(){service.dispatchWaiting();}', 'public void dispatch(){poll();}'),
            ('MonitorService.java', '|| ttlMillis==0)', ')'),
            ('MonitorService.java', 'Duration.between(checked,cutoff).toNanos()-elapsed', 'Long.MAX_VALUE'),
            ('FirebaseNotificationGateway.java', '.setTtl(envelope.ttlMillis())', '.setTtl(30_000L)'),
            ('MonitorService.java', 's.delivery="SENDING";persist(s);', 's.delivery="SENDING";'),
            ('SeoulTrainProvider.java', 'HttpClient.Redirect.NEVER', 'HttpClient.Redirect.ALWAYS'),
            ('SeoulTrainProvider.java', 'if(!https &&', 'if(false &&'),
            ('ApiRateLimits.java', 'liveUsed>=240', 'liveUsed>=600'),
        ]
        original = preflight.read_public
        for filename, old, new in cases:
            def changed(path):
                text = original(path)
                if str(path).endswith(filename):
                    self.assertIn(old, text)
                    return text.replace(old, new, 1)
                return text

            with self.subTest(filename=filename, marker=old), patch.object(preflight, 'read_public', changed):
                report = preflight.audit()
                self.assertEqual(report['test'], 'FAIL')
                self.assertEqual(report['release'], 'BLOCKED')
                self.assertNotIn('fake-never-echo', json.dumps(report))

    def test_formatted_firebase_opt_in_preserves_behavior_but_unconditional_use_fails(self):
        original = preflight.read_public
        formatted = """module.exports = ({ config }) => {
          const googleServicesFile = process.env.GOOGLE_SERVICES_JSON;
          return {
            ...config,
            android: { ...config.android, ...(googleServicesFile ? { googleServicesFile } : {}) },
          };
        };"""
        for text, expected in (
            (formatted, True),
            (formatted.replace('...config.android,', '...config.android, googleServicesFile: "x",'), False),
            (formatted.replace('googleServicesFile ?', 'true ?'), False),
            (formatted.replace('process.env.GOOGLE_SERVICES_JSON', 'undefined'), False),
            (formatted + 'module.exports = () => ({});', False),
        ):
            with self.subTest(text=text), patch.object(
                preflight, 'read_public', lambda path: text if path == 'mobile/app.config.js' else original(path)
            ):
                self.assertEqual(preflight.audit()['checks']['firebase'], expected)

    def test_offline_entry_point_blocks_source_drift_and_reports_actual_lower_limits(self):
        original = preflight.read_public

        def reduced(path):
            return original(path).replace('liveUsed>=240', 'liveUsed>=200')

        with patch.object(preflight, 'read_public', reduced):
            report = preflight.audit()
        self.assertEqual(report['test'], 'PASS')
        self.assertIn('800회/일', ' '.join(report['defaults']))

        def exposed(path):
            return original(path).replace('host_ip: 127.0.0.1', 'host_ip: fake-never-echo')

        out = io.StringIO()
        with patch.object(preflight, 'read_public', exposed), contextlib.redirect_stdout(out):
            self.assertEqual(preflight.main(['--json']), 1)
        self.assertNotIn('fake-never-echo', out.getvalue())
        report = json.loads(out.getvalue())
        self.assertFalse(report['checks']['compose.yaml'])
        self.assertEqual(report['defaults'], [])

    def test_poll_accounting_with_and_without_optional_receipts(self):
        simple = 'this(gateway,Clock.systemUTC(),600);'
        store = ('this(gateway,Clock.systemUTC(),600,store);'
                 'this(gateway,Clock.systemUTC(),600,MonitorReceiptStore.memory());')
        for constructors in (simple, store):
            for check, charge in (
                ('if(budgetUsed>=dailyLimit){return;}', '++budgetUsed;'),
                ('return date.isBefore(day) || (date.equals(day) && used>=limit);'
                 'if(budget.blockedOn(today,dailyLimit))return;',
                 'budget=new PollBudget(today,today.isAfter(budget.day())?1:budget.used()+1);'),
            ):
                with self.subTest(charge=charge, store=constructors == store):
                    self.assertEqual(preflight.poll_limit(constructors + check + charge), 600)
                    self.assertEqual(preflight.poll_limit(constructors + check), 0)
                    self.assertEqual(preflight.poll_limit(constructors + charge), 0)
        self.assertEqual(preflight.poll_limit(store.replace('600,store', '1200,store') + check + charge), 0)

    def test_rejects_unsupported_options_without_repeating_input(self):
        result = subprocess.run(
            [sys.executable, '-IB', str(ROOT / 'deploy/preflight.py'), '--token=fake-never-echo'],
            env={}, capture_output=True, text=True, timeout=10, check=False)
        self.assertEqual(result.returncode, 2)
        self.assertNotIn('fake-never-echo', result.stdout + result.stderr)

    def test_missing_or_linked_public_template_is_not_read_or_approved(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(preflight, 'ROOT', Path(folder)):
            target = Path(folder) / 'other'
            target.write_text('fake-never-echo', encoding='utf-8')
            (Path(folder) / 'compose.yaml').symlink_to(target)
            with patch.object(Path, 'read_text', side_effect=AssertionError('Unexpected read')):
                result = preflight.audit()
            self.assertEqual(result['test'], 'FAIL')
            self.assertNotIn('fake-never-echo', json.dumps(result))


if __name__ == '__main__':
    unittest.main()
