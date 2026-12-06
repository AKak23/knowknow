"""Use the original KnowKnow encoder in its model runtime; the server stays dependency-free."""
import json
import sys
from pathlib import Path

from encoder import LocalEncoder


if __name__ == '__main__':
    model = LocalEncoder(Path(sys.argv[1]))
    request = json.load(sys.stdin)
    texts, batch = request['texts'], request['batch_size']
    vectors = []
    for offset in range(0, len(texts), batch):
        vectors.extend(model.encode(texts[offset:offset + batch]).tolist())
    json.dump(vectors, sys.stdout, allow_nan=False)
