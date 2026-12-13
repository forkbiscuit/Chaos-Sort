CREATE TABLE collections (
  user_id TEXT PRIMARY KEY NOT NULL,
  payload TEXT NOT NULL,
  revision TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
