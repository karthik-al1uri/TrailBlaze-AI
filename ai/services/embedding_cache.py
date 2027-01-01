"""LRU cache of query embeddings around any LangChain Embeddings object."""

import time
from typing import List

from langchain_core.embeddings import Embeddings

from ai.services.cache import TTLCache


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
