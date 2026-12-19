"""Read previous installations without writing any legacy identifiers."""
import hashlib
import os
from . import store


def setting(name, default):
    return os.environ.get('KNOWKNOW_' + name, os.environ.get('LEGACY_' + name, default))


def engine_path():
    configured = setting('ENGINE_DIR', '')
    if configured:
        return store.ROOT / configured
    suffix = 'ontology_ai/app/unstructured/backend'
    preferred = store.ROOT.parent / 'knowknow-local-dev' / suffix
    previous = store.ROOT.parent / 'legacy-local-dev' / suffix
    return previous if not preferred.exists() and previous.is_dir() else preferred


def workspace_tokens(path):
    """Map an existing tab's draft key only for the same file in the renamed checkout."""
    path = path.resolve()
    inode = path.stat().st_ino

    def token(candidate):
        return hashlib.sha256(f'{candidate}:{inode}'.encode()).hexdigest()[:20]

    previous = None
    root = store.ROOT.resolve()
    if root.name == 'knowknow-workbench' and path.is_relative_to(root):
        previous = token(root.with_name('legacy-workbench') / path.relative_to(root))
    return token(path), previous
