"""Read previous installations without writing any legacy identifiers."""
import os
from . import store


def setting(name, default):
    return os.environ.get('KNOWKNOW_' + name, os.environ.get('LEGACY_' + name, default))


def engine_path():
    suffix = 'ontology_ai/app/unstructured/backend'
    preferred = store.ROOT.parent / 'knowknow-local-dev' / suffix
    previous = store.ROOT.parent / 'legacy-local-dev' / suffix
    return previous if not preferred.exists() and previous.is_dir() else preferred
