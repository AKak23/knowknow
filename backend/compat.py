"""Read previous installations without writing any legacy identifiers."""
import hashlib
import json
import re
import os
from . import store


def previous_name():
    path = store.ROOT / 'config/compat.local.json'
    if not path.is_file():
        return ''
    name = json.loads(path.read_text(encoding='utf-8')).get('previous_name', '')
    if not re.fullmatch('[a-z][a-z0-9]*', name) or name == 'knowknow':
        return ''
    return name


PREVIOUS_NAME = previous_name()


def setting(name, default):
    if PREVIOUS_NAME:
        default = os.environ.get(PREVIOUS_NAME.upper() + '_' + name, default)
    return os.environ.get('KNOWKNOW_' + name, default)


def engine_path():
    configured = setting('ENGINE_DIR', '')
    if configured:
        return store.ROOT / configured
    suffix = 'ontology_ai/app/unstructured/backend'
    preferred = store.ROOT.parent / 'knowknow-local-dev' / suffix
    if not PREVIOUS_NAME:
        return preferred
    previous = store.ROOT.parent / (PREVIOUS_NAME + '-local-dev') / suffix
    return previous if not preferred.exists() and previous.is_dir() else preferred


def workspace_tokens(path):
    """Map an existing tab's draft key only for the same file in the renamed checkout."""
    path = path.resolve()
    inode = path.stat().st_ino

    def token(candidate):
        return hashlib.sha256(f'{candidate}:{inode}'.encode()).hexdigest()[:20]

    previous = None
    root = store.ROOT.resolve()
    if PREVIOUS_NAME and root.name == 'knowknow-workbench' and path.is_relative_to(root):
        previous = token(root.with_name(PREVIOUS_NAME + '-workbench') / path.relative_to(root))
    return token(path), previous
