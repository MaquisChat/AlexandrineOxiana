-- Saved comments live apart from the record and annotations. As with annotations, encrypted
-- projects use the in-memory tables only. Existing captures require opt-in (R1040 D(b)):
-- leave these tables empty and preserve any outstanding rebuild mark.
CREATE VIRTUAL TABLE comment_text USING fts5(
  source_id UNINDEXED,
  project_id UNINDEXED,
  comments,
  comment_bigrams,
  tokenize = 'unicode61 remove_diacritics 2'
);
INSERT INTO comment_text (comment_text, rank) VALUES ('secure-delete', 1);
CREATE TABLE comment_chunks (
  source_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  fts_rowid INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  PRIMARY KEY (source_id, seq)
);
CREATE INDEX comment_chunks_rowid ON comment_chunks (fts_rowid);
ALTER TABLE sources ADD COLUMN comments_partial INTEGER NOT NULL DEFAULT 0;
