"""Use the original KnowKnow encoder in its model runtime; the server stays dependency-free."""
import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime
from transformers import AutoTokenizer


class LocalEncoder:
    """BGE CLS pooling and normalization, using local model files only."""
    def __init__(self, folder):
        self.limit = json.loads((folder/'meta.json').read_text()).get('max_length', 512)
        self.tokenizer = AutoTokenizer.from_pretrained(folder, local_files_only=True)
        self.model = onnxruntime.InferenceSession(str(folder/'model.onnx'), providers=['CPUExecutionProvider'])

    def encode(self, texts):
        batch = self.tokenizer(texts, padding=True, truncation=True, max_length=self.limit, return_tensors='np')
        inputs = {item.name: np.asarray(batch[item.name], dtype=np.int64) for item in self.model.get_inputs()}
        cls = self.model.run(None, inputs)[0][:, 0, :]
        norms = np.linalg.norm(cls, axis=1, keepdims=True)
        return (cls / np.maximum(norms, 1e-12)).astype(np.float32)


if __name__ == '__main__':
    model = LocalEncoder(Path(sys.argv[1]))
    for line in sys.stdin:
        request = json.loads(line)
        texts, batch = request['texts'], request['batch_size']
        vectors = []
        for offset in range(0, len(texts), batch):
            vectors.extend(model.encode(texts[offset:offset + batch]).tolist())
        print(json.dumps(vectors,allow_nan=False),flush=True)
