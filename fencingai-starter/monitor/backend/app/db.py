"""SQLite storage for athletes and their sessions (progress dashboard)."""
import json
import os
import sqlite3
import time
from pathlib import Path

from .analysis.common import MONITOR_DIR

DATA_DIR = Path(os.environ.get("MONITOR_DATA_DIR") or (MONITOR_DIR / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "monitor.db"


def conn():
    c = sqlite3.connect(DB_PATH)
    c.row_factory = sqlite3.Row
    return c


def init():
    with conn() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS athletes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT UNIQUE NOT NULL,
            created_at REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            athlete_id INTEGER NOT NULL REFERENCES athletes(id),
            title TEXT,
            source_name TEXT,
            model TEXT,
            analysis_id TEXT,
            created_at REAL NOT NULL,
            metrics_json TEXT NOT NULL,
            report_json TEXT
        );
        """)


def get_or_create_athlete(name):
    name = name.strip()
    with conn() as c:
        row = c.execute("SELECT id FROM athletes WHERE name = ? COLLATE NOCASE", (name,)).fetchone()
        if row:
            return row["id"]
        cur = c.execute("INSERT INTO athletes (name, created_at) VALUES (?, ?)", (name, time.time()))
        return cur.lastrowid


def add_session(athlete_name, title, source_name, model, analysis_id, metrics, report):
    aid = get_or_create_athlete(athlete_name)
    with conn() as c:
        cur = c.execute(
            "INSERT INTO sessions (athlete_id, title, source_name, model, analysis_id, created_at, metrics_json, report_json)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (aid, title, source_name, model, analysis_id, time.time(), json.dumps(metrics), json.dumps(report)))
        return cur.lastrowid


def list_athletes():
    with conn() as c:
        rows = c.execute("""SELECT a.id, a.name, COUNT(s.id) AS sessions, MAX(s.created_at) AS last_session
                            FROM athletes a LEFT JOIN sessions s ON s.athlete_id = a.id
                            GROUP BY a.id ORDER BY a.name COLLATE NOCASE""").fetchall()
        return [dict(r) for r in rows]


def athlete_sessions(athlete_id):
    with conn() as c:
        rows = c.execute("""SELECT id, title, source_name, model, analysis_id, created_at, metrics_json
                            FROM sessions WHERE athlete_id = ? ORDER BY created_at""", (athlete_id,)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["metrics"] = json.loads(d.pop("metrics_json"))
        out.append(d)
    return out


def get_session_report(session_id):
    with conn() as c:
        r = c.execute("SELECT report_json FROM sessions WHERE id = ?", (session_id,)).fetchone()
    return json.loads(r["report_json"]) if r and r["report_json"] else None


def delete_session(session_id):
    with conn() as c:
        cur = c.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
        return cur.rowcount > 0


init()
