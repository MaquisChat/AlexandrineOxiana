-- Index schema v6 (FR-1108 (2)).
--
-- collections, tags, participants, sessions, consents: only a whole rebuild wrote these tables, no later
-- change kept them true (a deleted participant's code, a withdrawn consent's row, an old collection name
-- stayed until some whole rebuild), and nothing read them. They are dropped; a rebuild no longer writes
-- them. Memberships (source_collections, source_tags) stay: search reads them.
--
-- No rebuild is asked for and no stamp is moved: every row the index answers from is as it was. The
-- connection has secure_delete on before this runs, so the dropped pages are zeroed in the file.
DROP TABLE IF EXISTS collections;
DROP TABLE IF EXISTS tags;
DROP TABLE IF EXISTS participants;
DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS consents;
