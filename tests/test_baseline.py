import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from backend import compat, store


class Baseline(unittest.TestCase):
    def test_empty_reopen_and_profile_guard(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / 'workbench.sqlite3'
            for _ in range(2):
                store.init(path, seed=False, profile='work')
                with store.connection(path) as db:
                    result = store.catalog(db)
                    self.assertFalse(result['graphs'] or result['docs'] or result['records'])
            with self.assertRaises(ValueError):
                store.init(path, profile='demo')
            with store.connection(path) as db:
                self.assertFalse(store.catalog(db)['graphs'])

    def test_old_data_kept_and_samples_not_reinstalled(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / 'workbench.sqlite3'
            store.init(path)
            with store.connection(path) as db:
                expected = store.catalog(db)
                self.assertEqual(len(expected['graphs']), 2)
            with self.assertRaises(ValueError):
                store.init(path, profile='demo')
            store.init(path, seed=False, profile='work')
            with store.connection(path) as db:
                self.assertEqual(store.catalog(db), expected)

    def test_old_scenario_snapshot_reopens_as_demo(self):
        from examples.start_demo import initialize
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / 'workbench.sqlite3'
            initialize(path.parent)
            store.init(path, profile='demo')
            with self.assertRaises(ValueError):
                store.init(path, seed=False, profile='work')

    @patch.object(compat, "PREVIOUS_NAME", "legacy")
    def test_workspace_draft_key_follows_renamed_checkout(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)/'legacy-workbench'
            folder.mkdir()
            (folder/'db').touch()
            with patch.object(store,'ROOT',folder):
                old, _ = compat.workspace_tokens(folder/'db')
            moved = folder.rename(Path(tmp)/'knowknow-workbench')
            with patch.object(store,'ROOT',moved):
                current, previous = compat.workspace_tokens(moved/'db')
                self.assertNotEqual(current,old)
                self.assertEqual(previous,old)
                external = Path(tmp)/'db'
                external.touch()
                self.assertIsNone(compat.workspace_tokens(external)[1])

    @patch.object(compat, "PREVIOUS_NAME", "legacy")
    def test_legacy_ontology(self):
        from backend import ontology_formats
        for fmt in ('legacy-ontology/1', 'knowknow-ontology/1'):
            data, label, _ = ontology_formats.read(store.dumps(dict(format=fmt, graph={})))
            self.assertEqual(label, 'KnowKnow JSON')
            self.assertEqual(data['graph'], {})

    @patch.object(compat, "PREVIOUS_NAME", "legacy")
    def test_explicit_empty_config_wins(self):
        with patch.dict(os.environ, {'LEGACY_ONTOLOGY_URL': 'legacy'}, clear=True):
            self.assertEqual(compat.setting('ONTOLOGY_URL', ''), 'legacy')
            os.environ['KNOWKNOW_ONTOLOGY_URL'] = ''
            self.assertEqual(compat.setting('ONTOLOGY_URL', ''), '')
