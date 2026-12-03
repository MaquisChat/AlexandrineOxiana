-- Index schema v4 (FR-833, R863): nothing of a destroyed text stays in the index.
--
-- FTS5 by default leaves a deleted row's terms in its older segments until they are merged: a text cleared from the
-- index after a destruction would still be in the bytes of library.sqlite. FTS5's own `secure-delete` option removes a
-- deleted row's terms from the segments at once. It is set on every on-disk full-text table that holds a library's
-- text (stored in the table's own %_config, so it lasts); an encrypted project's text is only in memory (R30).
INSERT INTO source_text (source_text, rank) VALUES ('secure-delete', 1);
INSERT INTO annotation_text (annotation_text, rank) VALUES ('secure-delete', 1);

-- An index written by the older code can hold a destroyed text's words (a destruction kept them as the source's text).
-- An index that already holds sources is marked as needing a rebuild (R161 a), so each library's index is rebuilt once,
-- at its first open with this version: a rebuild writes a new file (made by these migrations while it is empty, so
-- it is never marked itself), and only a completed rebuild clears the mark. A mark already there is kept.
INSERT OR IGNORE INTO meta (key, value) SELECT 'needsRebuild', 'destroyed-text' WHERE EXISTS (SELECT 1 FROM sources);
