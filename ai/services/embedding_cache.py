"""LRU cache of query embeddings around any LangChain Embeddings object."""

import threading
import time
from typing import Callable, List, Optional

from langchain_core.embeddings import Embeddings

from ai.services.cache import TTLCache


class LazyEmbeddings(Embeddings):
    """Builds the real embeddings object (and imports its heavy libraries) on first use.

    FAISS.load_local only needs an object to keep; nothing is embedded until a query arrives,
    so the warm-up does not pay for importing langchain_openai and openai (slow on a throttled
    Cloud Run CPU). The first query pays it, while the request has full CPU.
    """

    def __init__(self, factory: Callable[[], Embeddings]) -> None:
        self._factory = factory
        self._inner: Optional[Embeddings] = None
        self._lock = threading.Lock()

    @property
    def inner(self) -> Embeddings:
        if self._inner is None:
            with self._lock:
                if self._inner is None:
                    self._inner = self._factory()
        return self._inner

    @property
    def built(self) -> bool:
        return self._inner is not None

    def embed_query(self, text: str) -> List[float]:
        return self.inner.embed_query(text)

    def embed_documents(self, texts: List[str]) -> List[List[float]]:
        return self.inner.embed_documents(texts)


class CachedEmbeddings(Embeddings):
    """LRU cache for embed_query (the same question embeds once); documents pass through."""

    def __init__(self, inner: Embeddings, maxsize: int = 512) -> None:
        self.inner = inner
        self.cache = TTLCache(maxsize, None)

    def embed_query(self, text: str) -> List[float]:
        from ai.langgraph.timing import record

        key = text
        hit = self.cache.get(key)
        if hit is not None:
            record("embedding", 0.0)
            return hit
        t0 = time.perf_counter()
        vec = self.inner.embed_query(text)
        record("embedding", time.perf_counter() - t0)
        self.cache.set(key, vec)
        return vec

    def embed_documents(self, texts: List[str]) -> List[List[float]]:
        return self.inner.embed_documents(texts)
