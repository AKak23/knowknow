"""Internal contract for human decisions. Implementations own storage and permissions."""
from dataclasses import dataclass
from typing import Mapping, Optional, Protocol, Sequence


@dataclass(frozen=True)
class ReviewItem:
    """Stable within a provider, even if the originating conversation is deleted."""
    id: str
    subject_id: str
    title: str
    status: str
    revision: int
    base_version: Optional[int] = None


class ReviewProvider(Protocol):
    """One provider per kind of work, bound to the current user's access scope."""
    kind: str

    def list_items(self, *, subject_id: Optional[str] = None,
                   status: Optional[str] = None, cursor: Optional[str] = None,
                   limit: int = 50) -> tuple[Sequence[ReviewItem], Optional[str]]:
        """Return accessible items and an opaque cursor for the next page."""
        ...

    def detail(self, item_id: str) -> tuple[ReviewItem, Mapping[str, object]]:
        """Load current evidence and applicable actions from the owning domain."""
        ...

    def decide(self, item_id: str, *, revision: int, action: str,
               details: Mapping[str, object]) -> ReviewItem:
        """Recheck access, item revision and applicable business version before writing."""
        ...
