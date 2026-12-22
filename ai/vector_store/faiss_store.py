"""
FAISS vector store builder and retriever.
Creates embeddings from trail documents and provides similarity search.
"""

import os
from typing import List, Dict, Any

from langchain_openai import OpenAIEmbeddings
from langchain_community.vectorstores import FAISS
from langchain_core.documents import Document


def _get_embeddings() -> OpenAIEmbeddings:
    """Return an OpenAI embeddings instance using env config."""
    model = os.getenv("OPENAI_EMBEDDING_MODEL", "text-embedding-3-small")
    return OpenAIEmbeddings(model=model)


def build_faiss_index(trail_docs: List[Dict[str, Any]]) -> FAISS:
    """
    Build a FAISS index from a list of trail document dicts.

    Each dict must have a 'text' field for embedding and may include
    arbitrary metadata fields (id, name, location, difficulty, etc.).
    """
    documents = []
    for doc in trail_docs:
        metadata = {k: v for k, v in doc.items() if k != "text"}
        documents.append(Document(page_content=doc["text"], metadata=metadata))

    embeddings = _get_embeddings()
    faiss_index = FAISS.from_documents(documents, embeddings)
    return faiss_index
