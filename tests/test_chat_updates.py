from pathlib import Path
import tempfile
import unittest

from backend import chat_updates, demo_support, documents, library_management, ontology, source_removal, store


class ChatUpdatesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / 'db'
        store.init(self.path)

    def test_private_heads_are_isolated_and_version_checked(self):
        with store.connection(self.path, True) as db:
            store.record(db, 'chat', 'editing', 0, {})
            info, graph = store.published(db, 'o1')
            old = graph['concepts'][0]
            request = dict(chat='editing', owner='o1', version=info['version'], mode='local',
                           api='version', operation='rename', node=old['id'], layer='concepts',
                           old=old['name'], name='业务类别')
            first = chat_updates.change(db, request)
            self.assertEqual(chat_updates.snapshots(db, 'other', ['o1']), {})
            self.assertEqual(store.published(db, 'o1')[1], graph)
            with self.assertRaises(store.Conflict):
                chat_updates.change(db, request)
            with self.assertRaises(store.Conflict):
                chat_updates.snapshots(db, 'editing', ['o1'], {})
            with self.assertRaisesRegex(ValueError, '已有此名称'):
                chat_updates.change(db, dict(request, old='业务类别', previous=first['id'],
                                             name=graph['concepts'][1]['name']))
            ontology.edit(db, dict(request, name='公共类别'))
            with self.assertRaises(store.Conflict):
                chat_updates.change(db, dict(request, previous=first['id'], mode='publish-draft'))
            chat_updates.change(db, dict(request, previous=first['id'], mode='discard'))
            self.assertFalse(chat_updates.snapshots(db, 'editing', ['o1']))
            self.assertEqual(store.published(db, 'o1')[0]['version'], info['version']+1)
            library_management.delete(db, 'chat', 'editing', 1)
            self.assertFalse(db.execute('SELECT 1 FROM chat_edits').fetchone())
            with self.assertRaises(store.Conflict):
                store.record(db, 'chat', 'editing', 0, {})

    def test_deletion_preserves_independent_support_in_every_current_graph(self):
        with store.connection(self.path, True) as db:
            docs = []
            for s in ('开通验收依赖授时平台。\n单据审核依赖报单系统。', '开通验收依赖授时平台。'):
                doc = documents.parse('受理.txt', s.encode())
                db.execute('INSERT INTO docs VALUES(?,?,?)', (doc['id'], store.dumps(doc), s.encode()))
                docs.append(doc)
            deleted, kept = docs
            key = deleted['id']
            owners = [ontology.material_change(db, dict(name=n, template='blank', docs=[d['id'] for d in docs]))['id']
                      for n in ('受理', '验收')]
            stale = source_removal.impact(db, key)
            store.record(db, 'membership', key, 0, ['p1'])
            with self.assertRaises(store.Conflict):
                source_removal.delete(db, key, stale)
            deps = source_removal.impact(db, key)
            self.assertEqual(set(deps['owners']), set(owners))
            db.execute('INSERT INTO chunk_vectors VALUES(?,?,?,?)', (key, 'v', 'test', b'123'))
            db.execute('INSERT INTO vector_errors VALUES(?,?)', (key,'test'))
            source_removal.delete(db, key, deps)
            for owner in owners:
                info, g = store.published(db, owner)
                self.assertEqual(info['version'], 2)
                self.assertEqual(g['docs'], [kept['id']])
                self.assertEqual({n['name'] for n in g['instances']}, {'开通验收','授时平台'})
                self.assertEqual(g['edges'][0]['chunks'], [kept['chunks'][0]['id']])
                with self.assertRaises(store.Conflict):
                    ontology.edit(db, dict(owner=owner, version=2, operation='rollback', target=1))
            for table in ('chunk_vectors','vector_errors'):
                self.assertFalse(db.execute('SELECT 1 FROM '+table+' WHERE doc=?', (key,)).fetchone())
            with self.assertRaises(ValueError):
                store.document(db,key)

    def test_demo_install_respects_deleted_sources_and_chats(self):
        demo_support.install(self.path)
        _, files, chats, _ = demo_support.snapshot()
        key, chat = files[0][0], chats[0][1]
        with store.connection(self.path, True) as db:
            source_removal.delete(db, key, source_removal.impact(db, key))
            library_management.delete(db, 'chat', chat, chats[0][2])
        demo_support.install(self.path)
        with store.connection(self.path) as db:
            self.assertFalse(db.execute('SELECT 1 FROM docs WHERE id=?',(key,)).fetchone())
            self.assertFalse(db.execute("SELECT 1 FROM records WHERE kind='chat' AND id=?",(chat,)).fetchone())
