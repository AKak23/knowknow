from pathlib import Path
import tempfile
import unittest

from backend import demo_support, library_management, store


class ManagementTest(unittest.TestCase):
    def test_renamed_demo_keeps_sources_and_deleted_demo_stays_deleted(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'db'
            store.init(path)
            demo_support.install(path)
            owner=demo_support.snapshot()[0][0][0]
            with store.connection(path,True) as db:
                info,graph=store.published(db,owner)
                renamed=library_management.rename(db,dict(owner=owner,version=info['version'],name='新名称'))
                self.assertEqual(store.published(db,owner)[1],graph)
                self.assertEqual(demo_support.reviewed(db,owner)['name'],renamed['name'])
                with self.assertRaises(store.Conflict):
                    library_management.delete(db,'ontology',owner,info['version'])
                library_management.delete(db,'ontology',owner,renamed['version'])
            demo_support.install(path)
            with store.connection(path) as db:
                self.assertIsNone(demo_support.reviewed(db,owner))
                with self.assertRaises(ValueError):
                    store.published(db,owner)
                for key in graph['docs']:
                    self.assertEqual(store.document(db,key)['id'],key)
