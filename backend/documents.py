"""Material readers and page-grounded evidence chunks."""
import io
import json
import re
import shutil
import subprocess
import uuid
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

from .knowknow_engine.blocks import Block, normalize_text
from .knowknow_engine.chunking import choose_strategy


def office_pages(raw, ext):
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        if sum(x.file_size for x in archive.infolist()) > 60 * 1024**2:
            raise ValueError("Office 文档解压后过大")
        def xml(path):
            return ET.fromstring(archive.read(path))
        def texts(el):
            return ''.join(t.text or '' for t in el.findall('.//{*}t'))
        if ext == 'docx':
            return ['\n'.join(texts(p) for p in xml('word/document.xml').iterfind('.//{*}p'))]
        if ext == 'pptx':
            slides = sorted((n for n in archive.namelist() if re.fullmatch(r'ppt/slides/slide\d+\.xml', n)),
                            key=lambda n: int(re.search(r'(\d+)\.xml', n)[1]))
            return ['\n'.join(texts(p) for p in xml(n).iterfind('.//{*}p')) for n in slides]
        strings = [texts(e) for e in xml('xl/sharedStrings.xml')] if 'xl/sharedStrings.xml' in archive.namelist() else []
        pages = []
        for sheet in sorted(n for n in archive.namelist() if re.fullmatch(r'xl/worksheets/sheet\d+\.xml', n)):
            rows = []
            for row in xml(sheet).iterfind('.//{*}row'):
                values = []
                for c in row:
                    value = c.findtext('{*}v') or ''
                    values.append(strings[int(value)] if c.get('t') == 's' else texts(c) or value)
                rows.append('\t'.join(values))
            pages.append('\n'.join(rows))
        return pages


def read_pages(name, raw, *, format_triples=True):
    ext = Path(name).suffix.lower().strip('.')
    if ext in ('docx', 'xlsx', 'pptx'):
        try:
            return office_pages(raw, ext)
        except (zipfile.BadZipFile, KeyError, IndexError, ET.ParseError) as e:
            raise ValueError('Office 文件损坏或格式不符') from e
    if ext == 'pdf':
        binary = shutil.which('pdftotext')
        if not binary:
            raise ValueError('PDF 解析需要 Poppler 的 pdftotext，可先导出为 TXT')
        p = subprocess.run([binary, '-layout', '-', '-'], input=raw, capture_output=True, timeout=60)
        if p.returncode:
            raise ValueError('PDF 无法读取，请检查密码或文件格式')
        return p.stdout.decode('utf-8').rstrip('\f').split('\f')
    if ext not in ('txt', 'md', 'csv', 'tsv', 'json'):
        raise ValueError('支持 PDF、DOCX、XLSX、PPTX、TXT、Markdown、CSV、TSV、JSON')
    for encoding in ('utf-8-sig', 'gb18030'):
        try:
            value = raw.decode(encoding)
            if '\x00' in value:
                raise ValueError('请使用 UTF-8 或 GB18030 编码')
            if ext == 'json' and format_triples:
                data = json.loads(value)
                rows = data.get('triples', data.get('关系', [data])) if isinstance(data, dict) else data
                if isinstance(rows, list):
                    lines = []
                    for row in rows:
                        parts = [row.get('source') or row.get('主体'), row.get('relation') or row.get('label') or row.get('关系'), row.get('target') or row.get('客体')] if isinstance(row, dict) else row
                        lines.append('\t'.join(parts) if isinstance(parts,list) and len(parts)==3 and all(isinstance(s,str) for s in parts) else json.dumps(row,ensure_ascii=False))
                    value = '\n'.join(lines)
            return [value]
        except UnicodeDecodeError:
            continue
    raise ValueError('无法识别文本编码')


def parse(name, raw):
    pages = read_pages(name, raw)
    if sum(map(len, pages)) > 3_000_000:
        raise ValueError('解析文本超过 300 万字，请拆分材料')
    chunks = []
    for page, value in enumerate(pages, 1):
        blocks = [Block('para', s.strip(), page=page) for s in normalize_text(value).splitlines() if s.strip()]
        if not blocks:
            continue
        result, _ = choose_strategy(blocks)
        for unit in result.chunks:
            chunks.append(dict(id='c_'+uuid.uuid4().hex, page=page, section=unit.heading_path or f'材料第 {page} 页', text=unit.text, ents=[]))
    if not chunks:
        raise ValueError('没有可检索的正文，扫描件请先做 OCR')
    return dict(id='d_'+uuid.uuid4().hex, name=name, kind=Path(name).suffix[1:].upper(), pages=len(pages),
                size=f'{len(raw):,} B', chunks=chunks, uploaded=True)
