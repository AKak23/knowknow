"""Package only the three demo ontologies, their approved source files and selected QA turns."""
from pathlib import Path
import gzip
import json
import os
import shutil
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend import store

CASES = {
    '家庭宽带新装办理说明本体': ('家庭宽带', ['办理家庭宽带需要满足哪些条件？']),
    '农业演示 · 温室水肥与设备联动': ('农业温室', [
        '二期记录中 TANK-02 的当前液位是多少？',
        'TANK-02 的低液位规则在什么条件下触发？补液到多少，谁确认配方？']),
    '医药演示 · 江湾仓批次效期与处置': ('医药效期', [
        '江湾仓的批次 JW-061 被列为什么预警？对新客户如何发货？',
        '按集团制度，剩余有效期 65 天应列哪个等级？江湾仓为 JW-061 登记的限发工单编号是什么？',
        'JW-000 的库存为零，是否纳入近效期统计？批号保留多久？']),
}


def export(source, target):
    with store.connection(source) as src, store.connection(target, True) as dest:
        catalog = store.catalog(src)
        for name, (folder, questions) in CASES.items():
            matches = [o for o in catalog['ontologies'] if o['name'] == name]
            if len(matches) != 1:
                raise ValueError(f'需要唯一的已验收本体：{name}')
            owner = matches[0]['id']
            info, graph = store.published(src, owner)
            evidence = {}
            for key in graph['docs']:
                row = src.execute('SELECT * FROM docs WHERE id=?', (key,)).fetchone()
                doc = json.loads(row['data'])
                file = ROOT / 'examples' / folder / Path(doc['name']).name
                if row['original'] != file.read_bytes():
                    raise ValueError(f'上传件与演示材料不一致：{file}')
                dest.execute('INSERT INTO docs VALUES(?,?,?)', tuple(row))
                evidence.update({c['id']: c['text'] for c in doc['chunks']})
            row = src.execute('SELECT * FROM versions WHERE owner=? AND v=?', (owner, info['version'])).fetchone()
            dest.execute('INSERT INTO versions VALUES(?,?,?,?,?)', tuple(row))
            for question in questions:
                selected = None
                for record in catalog['records']:
                    chat = record['data']
                    if record['kind'] != 'chat' or chat.get('scope') != owner:
                        continue
                    for turn in chat.get('turns', []):
                        answer = turn.get('answer') or {}
                        if (turn.get('q') == question and answer.get('versions') == {owner: info['version']}
                                and answer.get('claims') and all(c['quote'] and c['quote'] in evidence.get(c['source'], '')
                                for c in answer['claims'])):
                            selected = (chat, turn)
                if selected is None:
                    raise ValueError(f'缺少已保存且引文可核验的回答：{question}')
                chat, turn = selected
                clean = dict(id=chat['id'], title=question, when=chat['when'], scope=owner,
                             project=None, references=[], turns=[turn])
                store.record(dest, 'chat', clean['id'], 0, clean)


if __name__ == '__main__':
    source = ROOT / 'data/scenario-demo/workbench.sqlite3'
    with tempfile.TemporaryDirectory() as temp:
        db = Path(temp) / 'demo.sqlite3'
        store.init(db)
        export(source, db)
        out = ROOT / 'examples/演示快照.sqlite3.gz'
        with tempfile.NamedTemporaryFile(dir=out.parent, delete=False) as f:
            staging = Path(f.name)
        try:
            with db.open('rb') as src, gzip.open(staging, 'wb') as dest:
                shutil.copyfileobj(src, dest)
            os.replace(staging, out)
        finally:
            staging.unlink(missing_ok=True)
