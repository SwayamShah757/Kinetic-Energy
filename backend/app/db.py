"""SQLite storage. One file, no server to run. Each call opens its own short connection."""
import json
import logging
import sqlite3
import time
import uuid
from contextlib import contextmanager

from . import config

log = logging.getLogger("app.db")
SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL, name TEXT NOT NULL,
  birth_year INTEGER NOT NULL, guardian_email TEXT, plan TEXT NOT NULL DEFAULT 'free', created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires REAL NOT NULL);
CREATE TABLE IF NOT EXISTS profiles(
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS videos(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, filename TEXT NOT NULL,
  path TEXT NOT NULL, playback_path TEXT NOT NULL, info TEXT NOT NULL, created REAL NOT NULL, expires REAL NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS analyses(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, video_id TEXT,
  sport TEXT NOT NULL, event TEXT NOT NULL, engine TEXT NOT NULL, options TEXT NOT NULL, status TEXT NOT NULL,
  stage TEXT NOT NULL, progress REAL NOT NULL DEFAULT 0, error TEXT, remote_job_id TEXT, pose_path TEXT,
  result TEXT, created REAL NOT NULL, finished REAL);
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  analysis_id TEXT, role TEXT NOT NULL, content TEXT NOT NULL, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS usage(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, engine TEXT NOT NULL, created REAL NOT NULL);
CREATE INDEX IF NOT EXISTS analyses_user ON analyses(user_id, created);
CREATE INDEX IF NOT EXISTS messages_user ON messages(user_id, id);
"""
JSON_COLUMNS = ("data", "info", "options", "result")


def new_id():
    return uuid.uuid4().hex


@contextmanager
def connect():
    con = sqlite3.connect(config.DATA_DIR / "app.db", timeout=15)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys=ON")
    con.execute("PRAGMA secure_delete=ON")          # overwrite deleted rows with zeros
    try:
        with con:           # commits, or rolls back on an exception
            yield con
    finally:
        con.close()


def init():
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    config.DATA_DIR.chmod(0o700)                    # only the account that runs the server can read athletes' data
    for name in ("videos", "poses", "tmp"):
        (config.DATA_DIR / name).mkdir(exist_ok=True)
    with connect() as con:
        con.execute("PRAGMA journal_mode=WAL")
        con.executescript(SCHEMA)
        cols = {r[1] for r in con.execute("PRAGMA table_info(users)")}
        if "google_sub" not in cols:      # Google Sign-In: link accounts by Google's stable user id
            con.execute("ALTER TABLE users ADD COLUMN google_sub TEXT")
        if "avatar_url" not in cols:
            con.execute("ALTER TABLE users ADD COLUMN avatar_url TEXT")
        con.execute("CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL")


def forget():
    """Call after a deletion: empties the write-ahead log, which can still hold the deleted text."""
    with connect() as con:
        if con.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0]:
            log.warning("the write-ahead log is busy; the hourly cleanup empties it")


def _row(row):
    if row is None:
        return None
    out = dict(row)
    for key in JSON_COLUMNS:
        if out.get(key):
            out[key] = json.loads(out[key])
    return out


def _encode(values):
    return {k: json.dumps(v) if k in JSON_COLUMNS and v is not None else v for k, v in values.items()}


def one(sql, *args):
    with connect() as con:
        return _row(con.execute(sql, args).fetchone())


def many(sql, *args):
    with connect() as con:
        return [_row(r) for r in con.execute(sql, args).fetchall()]


def run(sql, *args):
    with connect() as con:
        return con.execute(sql, args).rowcount


def insert(table, **values):
    values = _encode(values)
    names = ",".join(values)
    marks = ",".join("?" * len(values))
    run(f"INSERT INTO {table}({names}) VALUES({marks})", *values.values())      # names come from code, never from users


def update(table, row_id, **values):
    values = _encode(values)
    sets = ",".join(f"{k}=?" for k in values)
    return run(f"UPDATE {table} SET {sets} WHERE id=?", *values.values(), row_id)


def now():
    return time.time()
