"""Install the pinned Chinese BGE ONNX weights for local KnowKnow vector search."""
from hashlib import sha256
import json
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import urlopen
import shutil

ROOT = Path(__file__).resolve().parents[1]
REV = '75c43b069aac4d136ba6bc1122f995fedcfd2781'
BASE = 'https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/' + REV
FILES = {
    'model.onnx': (BASE+'/onnx/model_quantized.onnx', '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc'),
    'config.json': (BASE+'/config.json', 'd4193ead3a810fd694fa8a31d7fc72fbaebc0668b603e398734bf2f6538ff42f'),
    'tokenizer.json': ('https://huggingface.co/BAAI/bge-small-zh-v1.5/resolve/main/tokenizer.json',
                       '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26')
}


def install():
    dest = ROOT/'data/models/bge-small-zh-v1.5'
    dest.mkdir(parents=True,exist_ok=True)
    for name,(url,digest) in FILES.items():
        target = dest/name
        if target.is_file() and sha256(target.read_bytes()).hexdigest() == digest:
            continue
        with NamedTemporaryFile(dir=dest,delete=False) as tmp:
            staging = Path(tmp.name)
        try:
            with urlopen(url,timeout=120) as src, staging.open('wb') as out:
                shutil.copyfileobj(src,out)
            if sha256(staging.read_bytes()).hexdigest() != digest:
                raise ValueError(f'{name} 权重校验失败')
            staging.replace(target)
        finally:
            staging.unlink(missing_ok=True)
    (dest/'meta.json').write_text(json.dumps(dict(dim=512,max_length=512)))
    print('已准备本地向量模型',dest)


if __name__ == '__main__':
    install()
