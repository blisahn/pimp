CREATE TABLE memories(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER REFERENCES projects ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('note','decision')),
    text TEXT NOT NULL,
    reason TEXT,
    decided_on TEXT,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
    proposal_id TEXT UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK((kind='note' AND reason IS NULL AND decided_on IS NULL)
       OR (kind='decision' AND decided_on IS NOT NULL))
);
CREATE INDEX memories_project ON memories(project_id);

CREATE TABLE memory_skips(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER REFERENCES projects ON DELETE CASCADE,
    text TEXT NOT NULL,
    skipped_at TEXT NOT NULL
);
