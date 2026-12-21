"""SQLite persistence for the activity ledger — durable across restarts.

Two tables:
  * phone_sessions  — one row per completed on_phone session (the "how many
    times / how long" evidence log).
  * daily_activity  — per-person, per-day rolled-up totals (upserted, so a
    mid-day restart resumes the running totals instead of losing them).

Writes are serialized under a lock (low write rate: sessions close infrequently,
daily totals flush ~every 30s). WAL mode keeps reads non-blocking.
"""
from __future__ import annotations

import json
import logging
import sqlite3
import threading
from pathlib import Path

log = logging.getLogger("activity_monitor.store")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS phone_sessions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  person_key   TEXT NOT NULL,
  name         TEXT,
  stream       TEXT,
  date         TEXT NOT NULL,
  start_ts     REAL NOT NULL,
  end_ts       REAL NOT NULL,
  duration_sec REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_sessions_date ON phone_sessions(date);
CREATE INDEX IF NOT EXISTS ix_sessions_end  ON phone_sessions(end_ts);

CREATE TABLE IF NOT EXISTS daily_activity (
  date            TEXT NOT NULL,
  person_key      TEXT NOT NULL,
  name            TEXT,
  stream          TEXT,
  working_sec     REAL DEFAULT 0,
  not_working_sec REAL DEFAULT 0,
  on_phone_sec    REAL DEFAULT 0,
  talking_sec     REAL DEFAULT 0,
  phone_sessions  INTEGER DEFAULT 0,
  first_seen      REAL,
  last_seen       REAL,
  PRIMARY KEY (date, person_key)
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS crossings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  person_key   TEXT,
  name         TEXT,
  stream       TEXT,
  direction    TEXT NOT NULL,   -- 'in' | 'out'
  ts           REAL NOT NULL,
  date         TEXT NOT NULL,
  duration_sec REAL             -- time inside, on an 'out'
);
CREATE INDEX IF NOT EXISTS ix_crossings_date ON crossings(date);
CREATE INDEX IF NOT EXISTS ix_crossings_ts   ON crossings(ts);

-- Per-person, per-day attendance summary (the intelligent roll-up).
--
-- KEYED BY THE PERSON, NOT BY THEIR NAME. The key used to be (date, name),
-- which made a name an identity. Two consequences, both silent:
--   * renaming somebody split their day in two -- the old row stayed behind
--     with their morning in it and a new row started from the rename;
--   * two different people who happen to share a name were ONE row, so their
--     hours, their arrival time and their in/out counts were added together.
-- `person_key` is the person's id in the face service. Where a row cannot be
-- traced to exactly one person it is "name:<the name>", which is honest about
-- what it is rather than pretending to be an identity.
--
-- `name` is still here, and is now DISPLAY ONLY: it is refreshed from the face
-- service so that earlier days show a person's current name.
CREATE TABLE IF NOT EXISTS attendance (
  date               TEXT NOT NULL,
  person_key         TEXT NOT NULL,
  name               TEXT,
  camera             TEXT,
  first_entry_ts     REAL,
  last_event_ts      REAL,
  in_count           INTEGER DEFAULT 0,
  out_count          INTEGER DEFAULT 0,
  total_inside_sec   REAL DEFAULT 0,
  currently_inside   INTEGER DEFAULT 0,
  current_entered_at REAL,
  PRIMARY KEY (date, person_key)
);
CREATE INDEX IF NOT EXISTS ix_attendance_name ON attendance(name);

-- Who the face service knows about, refreshed on every sync.
--
-- It exists so that the two paths that write attendance agree about who a
-- person is. The recognition poller reads person ids straight from the face
-- database; the line-crossing watcher only ever sees what the pipeline
-- publishes, so when a frame carries no id it has to turn a name into one --
-- and it must do that the SAME way the poller does, or one person ends up with
-- two rows for one day.
CREATE TABLE IF NOT EXISTS person_directory (
  person_id  TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  updated_at REAL
);
CREATE INDEX IF NOT EXISTS ix_person_directory_name ON person_directory(name);

-- Policy alerts (watchlist / stranger / after-hours). `dedup_key` is UNIQUE so a
-- given (subject, type, session) fires ONCE — that's the per-identity cooldown.
CREATE TABLE IF NOT EXISTS alerts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  date         TEXT NOT NULL,
  ts           REAL NOT NULL,
  tier         TEXT NOT NULL,     -- 'info' | 'warning' | 'critical'
  type         TEXT NOT NULL,     -- 'watchlist' | 'stranger' | 'after_hours'
  subject      TEXT,              -- person name, or NULL/'Unknown'
  camera       TEXT,
  detail       TEXT,
  dedup_key    TEXT UNIQUE,
  acknowledged INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_alerts_ts ON alerts(ts);
"""


class ActivityStore:
    def __init__(self, path: str | Path):
        self.path = str(path)
        Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self.path, check_same_thread=False)
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.executescript(_SCHEMA)
        self._conn.commit()
        self._migrate_attendance_key()
        log.info("activity store ready at %s", self.path)

    # -- schema migration --------------------------------------------------
    def _migrate_attendance_key(self) -> None:
        """Move an existing attendance table from (date, name) to (date, person_key).

        SQLite cannot change a primary key in place, so the table is rebuilt:
        create the new shape, copy every row into it, drop the old one, rename.
        All of it in ONE transaction, so an interruption leaves the old table
        untouched rather than half a new one.

        THE DATABASE FILE IS COPIED FIRST. This is the only step in the whole
        change that cannot be undone by deploying the previous version, and the
        table it rewrites is the attendance record -- the thing somebody may be
        asked to produce months from now. A WAL checkpoint runs before the copy,
        because a plain file copy of a WAL database can otherwise miss committed
        rows that are still only in the -wal file.

        Every row is copied with person_key = "name:<name>" and NOT with a
        guessed id: this step runs without the face service, so it cannot know
        whether a name belongs to one person or to three. Turning those keys
        into real ids is a separate, repeatable step (resolve_person_keys),
        which only acts where the answer is unambiguous.

        Safe to run twice: it does nothing once person_key exists.
        """
        import shutil
        import time as _time

        cols = [r[1] for r in self._conn.execute("PRAGMA table_info(attendance)").fetchall()]
        if not cols or "person_key" in cols:
            return

        rows = int(self._conn.execute("SELECT COUNT(*) FROM attendance").fetchone()[0])
        backup = f"{self.path}.bak-attendance-{int(_time.time())}"
        try:
            self._conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            self._conn.commit()
            shutil.copy2(self.path, backup)
        except Exception:
            log.exception("attendance migration: could not back up %s -- NOT migrating", self.path)
            return

        try:
            with self._conn:                       # one transaction
                self._conn.execute(
                    "CREATE TABLE attendance_new ("
                    " date TEXT NOT NULL,"
                    " person_key TEXT NOT NULL,"
                    " name TEXT,"
                    " camera TEXT,"
                    " first_entry_ts REAL,"
                    " last_event_ts REAL,"
                    " in_count INTEGER DEFAULT 0,"
                    " out_count INTEGER DEFAULT 0,"
                    " total_inside_sec REAL DEFAULT 0,"
                    " currently_inside INTEGER DEFAULT 0,"
                    " current_entered_at REAL,"
                    " PRIMARY KEY (date, person_key))"
                )
                self._conn.execute(
                    "INSERT INTO attendance_new"
                    " (date,person_key,name,camera,first_entry_ts,last_event_ts,"
                    "  in_count,out_count,total_inside_sec,currently_inside,current_entered_at)"
                    " SELECT date, 'name:' || name, name, camera, first_entry_ts, last_event_ts,"
                    "        in_count, out_count, total_inside_sec, currently_inside, current_entered_at"
                    " FROM attendance"
                )
                self._conn.execute("DROP TABLE attendance")
                self._conn.execute("ALTER TABLE attendance_new RENAME TO attendance")
                self._conn.execute("CREATE INDEX IF NOT EXISTS ix_attendance_name ON attendance(name)")
        except Exception:
            log.exception("attendance migration FAILED -- the backup is at %s", backup)
            raise

        log.warning("attendance migrated to person_key: %d rows carried over, backup at %s",
                    rows, backup)

    def add_session(self, *, person_key, name, stream, date, start_ts, end_ts, duration_sec):
        with self._lock:
            self._conn.execute(
                "INSERT INTO phone_sessions(person_key,name,stream,date,start_ts,end_ts,duration_sec)"
                " VALUES(?,?,?,?,?,?,?)",
                (person_key, name, stream, date, start_ts, end_ts, duration_sec),
            )
            self._conn.commit()

    def upsert_daily(self, date: str, key: str, agg: dict):
        """Overwrite the per-day row with the ledger's current absolute totals
        (the ledger holds authoritative running totals in memory)."""
        with self._lock:
            self._conn.execute(
                """INSERT INTO daily_activity
                     (date,person_key,name,stream,working_sec,not_working_sec,
                      on_phone_sec,talking_sec,phone_sessions,first_seen,last_seen)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?)
                   ON CONFLICT(date,person_key) DO UPDATE SET
                     name=excluded.name, stream=excluded.stream,
                     working_sec=excluded.working_sec,
                     not_working_sec=excluded.not_working_sec,
                     on_phone_sec=excluded.on_phone_sec,
                     talking_sec=excluded.talking_sec,
                     phone_sessions=excluded.phone_sessions,
                     first_seen=excluded.first_seen,
                     last_seen=excluded.last_seen""",
                (date, key, agg.get("name"), agg.get("stream"),
                 agg["working_sec"], agg["not_working_sec"], agg["on_phone_sec"],
                 agg["talking_sec"], agg["phone_sessions"],
                 agg["first_seen"], agg["last_seen"]),
            )
            self._conn.commit()

    def load_daily(self, date: str) -> dict:
        """{person_key: agg} for one day — used to resume after a restart."""
        with self._lock:
            cur = self._conn.execute(
                "SELECT person_key,name,stream,working_sec,not_working_sec,on_phone_sec,"
                "talking_sec,phone_sessions,first_seen,last_seen FROM daily_activity WHERE date=?",
                (date,),
            )
            rows = cur.fetchall()
        out = {}
        for r in rows:
            out[r[0]] = {
                "name": r[1], "stream": r[2], "working_sec": r[3], "not_working_sec": r[4],
                "on_phone_sec": r[5], "talking_sec": r[6], "phone_sessions": r[7],
                "first_seen": r[8], "last_seen": r[9],
            }
        return out

    def history(self, days: int = 7) -> dict:
        """Per-person daily totals across the most recent `days` days present in
        the store. Returns {days:[...], people:[{key,name,by_date,totals}]}."""
        with self._lock:
            dates = [r[0] for r in self._conn.execute(
                "SELECT DISTINCT date FROM daily_activity ORDER BY date DESC LIMIT ?",
                (max(1, days),),
            ).fetchall()]
            if not dates:
                return {"days": [], "people": []}
            placeholders = ",".join("?" * len(dates))
            rows = self._conn.execute(
                f"SELECT date,person_key,name,working_sec,not_working_sec,on_phone_sec,"
                f"talking_sec,phone_sessions FROM daily_activity WHERE date IN ({placeholders})",
                dates,
            ).fetchall()
        people: dict[str, dict] = {}
        for date, key, name, w, nw, op, tk, ps in rows:
            pk = name or key
            p = people.setdefault(pk, {
                "key": key, "name": name, "by_date": {},
                "totals": {"working_sec": 0.0, "not_working_sec": 0.0,
                           "on_phone_sec": 0.0, "talking_sec": 0.0, "phone_sessions": 0},
            })
            p["by_date"][date] = {"working_sec": w, "not_working_sec": nw,
                                  "on_phone_sec": op, "talking_sec": tk, "phone_sessions": ps}
            p["totals"]["working_sec"] += w or 0
            p["totals"]["not_working_sec"] += nw or 0
            p["totals"]["on_phone_sec"] += op or 0
            p["totals"]["talking_sec"] += tk or 0
            p["totals"]["phone_sessions"] += ps or 0
        return {
            "days": sorted(dates),
            "people": sorted(people.values(), key=lambda x: -x["totals"]["on_phone_sec"]),
        }

    def recent_sessions(self, limit: int = 100, date: str | None = None) -> list[dict]:
        q = ("SELECT person_key,name,stream,date,start_ts,end_ts,duration_sec FROM phone_sessions"
             + (" WHERE date=?" if date else "")
             + " ORDER BY end_ts DESC LIMIT ?")
        args = (date, limit) if date else (limit,)
        with self._lock:
            rows = self._conn.execute(q, args).fetchall()
        return [{"person_key": r[0], "name": r[1], "stream": r[2], "date": r[3],
                 "start_ts": r[4], "end_ts": r[5], "duration_sec": r[6]} for r in rows]

    # -- settings (line config etc.) --------------------------------------
    def get_setting(self, key: str):
        with self._lock:
            r = self._conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        if not r:
            return None
        try:
            return json.loads(r[0])
        except Exception:
            return None

    def all_lines(self) -> dict:
        """{camera_code: line} for every saved in/out line — so the watcher can
        reload them all on start, not just the cameras in config."""
        with self._lock:
            rows = self._conn.execute("SELECT key,value FROM settings WHERE key LIKE 'line:%'").fetchall()
        out = {}
        for k, v in rows:
            cam = k[len("line:"):]
            try:
                out[cam] = json.loads(v)
            except Exception:
                out[cam] = None
        return out

    def set_setting(self, key: str, value) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO settings(key,value) VALUES(?,?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (key, json.dumps(value)),
            )
            self._conn.commit()

    # -- crossings (in/out log) -------------------------------------------
    def add_crossing(self, *, person_key, name, stream, direction, ts, date, duration_sec=None) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO crossings(person_key,name,stream,direction,ts,date,duration_sec) "
                "VALUES(?,?,?,?,?,?,?)",
                (person_key, name, stream, direction, ts, date, duration_sec),
            )
            self._conn.commit()

    def count_crossings(self, date: str, direction: str | None = None,
                        named: bool | None = None) -> int:
        q = "SELECT COUNT(*) FROM crossings WHERE date=?"
        args: list = [date]
        if direction:
            q += " AND direction=?"; args.append(direction)
        if named is True:
            q += " AND name IS NOT NULL"
        elif named is False:
            q += " AND name IS NULL"
        with self._lock:
            return int(self._conn.execute(q, args).fetchone()[0])

    def recent_crossings(self, limit: int = 50, date: str | None = None) -> list[dict]:
        q = ("SELECT person_key,name,stream,direction,ts,duration_sec FROM crossings"
             + (" WHERE date=?" if date else "")
             + " ORDER BY ts DESC LIMIT ?")
        args = (date, limit) if date else (limit,)
        with self._lock:
            rows = self._conn.execute(q, args).fetchall()
        return [{"person_key": r[0], "name": r[1], "stream": r[2], "direction": r[3],
                 "ts": r[4], "duration_sec": r[5]} for r in rows]

    # -- policy alerts -----------------------------------------------------
    def add_alert(self, *, date, ts, tier, type, subject, camera, detail, dedup_key) -> bool:
        """Insert an alert. Returns True if it's new, False if this
        (subject, type, session) already fired — the UNIQUE dedup_key IS the
        per-identity cooldown."""
        with self._lock:
            try:
                self._conn.execute(
                    "INSERT INTO alerts(date,ts,tier,type,subject,camera,detail,dedup_key) "
                    "VALUES(?,?,?,?,?,?,?,?)",
                    (date, ts, tier, type, subject, camera, detail, dedup_key),
                )
                self._conn.commit()
                return True
            except sqlite3.IntegrityError:
                return False

    def recent_alerts(self, limit: int = 100, date: str | None = None,
                      tier: str | None = None) -> list[dict]:
        q = "SELECT id,date,ts,tier,type,subject,camera,detail,acknowledged FROM alerts"
        cond, args = [], []
        if date:
            cond.append("date=?"); args.append(date)
        if tier:
            cond.append("tier=?"); args.append(tier)
        if cond:
            q += " WHERE " + " AND ".join(cond)
        q += " ORDER BY ts DESC LIMIT ?"; args.append(limit)
        with self._lock:
            rows = self._conn.execute(q, args).fetchall()
        return [{"id": r[0], "date": r[1], "ts": r[2], "tier": r[3], "type": r[4],
                 "subject": r[5], "camera": r[6], "detail": r[7], "acknowledged": bool(r[8])}
                for r in rows]

    def count_alerts(self, date: str, tier: str | None = None) -> int:
        q = "SELECT COUNT(*) FROM alerts WHERE date=?"
        args = [date]
        if tier:
            q += " AND tier=?"; args.append(tier)
        with self._lock:
            return int(self._conn.execute(q, args).fetchone()[0])

    def ack_alert(self, alert_id: int) -> None:
        with self._lock:
            self._conn.execute("UPDATE alerts SET acknowledged=1 WHERE id=?", (alert_id,))
            self._conn.commit()

    def clear_alerts(self) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM alerts")
            self._conn.commit()

    # -- attendance summary (per-person, per-day) -------------------------
    @staticmethod
    def name_key(name: str) -> str:
        """The key for somebody we cannot trace to exactly one person.

        Deliberately not just the name: a reader has to be able to tell a real
        identity from a stand-in, and "name:Priya Sharma" says out loud that
        this row is held together by a name and nothing stronger.
        """
        return f"name:{(name or '').strip()}"

    def upsert_attendance(self, date: str, person_key: str, rec: dict) -> None:
        """Write one person's day. `person_key` identifies them; `rec['name']`
        is only what to show."""
        with self._lock:
            self._conn.execute(
                """INSERT INTO attendance
                     (date,person_key,name,camera,first_entry_ts,last_event_ts,in_count,out_count,
                      total_inside_sec,currently_inside,current_entered_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?)
                   ON CONFLICT(date,person_key) DO UPDATE SET
                     name=excluded.name,
                     camera=excluded.camera,
                     first_entry_ts=excluded.first_entry_ts,
                     last_event_ts=excluded.last_event_ts,
                     in_count=excluded.in_count, out_count=excluded.out_count,
                     total_inside_sec=excluded.total_inside_sec,
                     currently_inside=excluded.currently_inside,
                     current_entered_at=excluded.current_entered_at""",
                (date, person_key, rec.get("name"), rec.get("camera"),
                 rec.get("first_entry_ts"), rec.get("last_event_ts"),
                 rec.get("in_count", 0), rec.get("out_count", 0), rec.get("total_inside_sec", 0.0),
                 1 if rec.get("currently_inside") else 0, rec.get("current_entered_at")),
            )
            self._conn.commit()

    # -- who the face service knows about ---------------------------------
    def sync_person_directory(self, people) -> int:
        """Replace the directory with (person_id, name) pairs from the face service.

        Replaced rather than merged: somebody deleted from the gallery must stop
        resolving, or their name would go on turning into an id that no longer
        exists. Attendance rows already written keep their key -- the record of
        a day that happened does not change because a person was removed later.
        """
        import time as _time
        rows = [(str(pid), str(nm or "").strip(), _time.time())
                for pid, nm in (people or []) if pid and str(nm or "").strip()]
        with self._lock:
            with self._conn:
                self._conn.execute("DELETE FROM person_directory")
                if rows:
                    self._conn.executemany(
                        "INSERT OR REPLACE INTO person_directory(person_id,name,updated_at) VALUES(?,?,?)",
                        rows,
                    )
        return len(rows)

    def person_key_for_name(self, name: str) -> str:
        """One name -> one person, or a name-shaped stand-in.

        THE ONE RULE THIS WHOLE CHANGE RESTS ON: a name becomes an identity only
        when exactly one person has it. Two Priya Sharmas, or none, and the row
        keeps a "name:" key. Guessing here is how one person's hours end up on
        another person's record, which is the defect being fixed -- so when the
        answer is not certain, there is no answer.
        """
        wanted = (name or "").strip()
        if not wanted:
            return self.name_key(wanted)
        with self._lock:
            rows = self._conn.execute(
                "SELECT person_id FROM person_directory WHERE name=? LIMIT 2", (wanted,),
            ).fetchall()
        return str(rows[0][0]) if len(rows) == 1 else self.name_key(wanted)

    def resolve_person_keys(self) -> dict:
        """Upgrade "name:" keys to real person ids where the name is unambiguous.

        This is the one-time move of rows written before attendance knew about
        person ids -- and it is written to be run on every sync, not once: a
        name that was ambiguous in March may be unique today, and a row that
        could not be resolved then should be resolved when it can be. Nothing is
        ever downgraded, and a row that cannot be resolved is left exactly as it
        is.

        Two rows for the same person on the same day (one already under their
        id, one still under their name) cannot be merged automatically -- adding
        the hours together would invent time nobody was on site -- so the
        unresolvable one is left alone and counted.
        """
        moved = blocked = 0
        with self._lock:
            with self._conn:
                pairs = self._conn.execute(
                    "SELECT DISTINCT a.person_key, a.name FROM attendance a"
                    " WHERE a.person_key LIKE 'name:%' AND a.name IS NOT NULL",
                ).fetchall()
                for key, nm in pairs:
                    ids = self._conn.execute(
                        "SELECT person_id FROM person_directory WHERE name=? LIMIT 2", (nm,),
                    ).fetchall()
                    if len(ids) != 1:
                        continue
                    pid = str(ids[0][0])
                    clash = self._conn.execute(
                        "SELECT COUNT(*) FROM attendance x WHERE x.person_key=?"
                        " AND x.date IN (SELECT date FROM attendance WHERE person_key=?)",
                        (pid, key),
                    ).fetchone()[0]
                    if clash:
                        blocked += 1
                        continue
                    cur = self._conn.execute(
                        "UPDATE attendance SET person_key=? WHERE person_key=?", (pid, key))
                    moved += cur.rowcount or 0
                    self._conn.execute(
                        "UPDATE crossings SET person_key=? WHERE person_key=? OR (person_key IS NULL AND name=?)",
                        (pid, key, nm))
                # Crossings written before this change hold the NAME as their key.
                orphans = self._conn.execute(
                    "SELECT DISTINCT name FROM crossings WHERE name IS NOT NULL"
                    " AND (person_key IS NULL OR person_key = name)",
                ).fetchall()
                for (nm,) in orphans:
                    ids = self._conn.execute(
                        "SELECT person_id FROM person_directory WHERE name=? LIMIT 2", (nm,),
                    ).fetchall()
                    pid = str(ids[0][0]) if len(ids) == 1 else self.name_key(nm)
                    self._conn.execute(
                        "UPDATE crossings SET person_key=? WHERE name=?"
                        " AND (person_key IS NULL OR person_key = name)",
                        (pid, nm))
        if moved or blocked:
            log.info("attendance keys resolved: %d rows moved onto a person id, %d left by name",
                     moved, blocked)
        return {"moved": moved, "blocked": blocked}

    def refresh_names(self, people) -> int:
        """Show a person's CURRENT name on every day they appear.

        Without this, renaming somebody leaves last week reading under the old
        name and today under the new one, and the report looks like two people
        again -- which is the thing the person_key was supposed to end.
        """
        updated = 0
        with self._lock:
            with self._conn:
                for pid, nm in (people or []):
                    pid, nm = str(pid), str(nm or "").strip()
                    if not pid or not nm:
                        continue
                    for table in ("attendance", "crossings"):
                        cur = self._conn.execute(
                            f"UPDATE {table} SET name=? WHERE person_key=?"
                            " AND (name IS NULL OR name<>?)",
                            (nm, pid, nm))
                        updated += cur.rowcount or 0
        if updated:
            log.info("attendance: refreshed the stored name on %d rows", updated)
        return updated

    def clear_attendance(self, prefix: str | None = None) -> None:
        """Delete attendance + crossings — all of them, or only names starting
        with `prefix` (used for test cleanup / an admin 'reset today')."""
        with self._lock:
            if prefix:
                like = prefix + "%"
                self._conn.execute("DELETE FROM attendance WHERE name LIKE ?", (like,))
                self._conn.execute("DELETE FROM crossings WHERE name LIKE ?", (like,))
            else:
                self._conn.execute("DELETE FROM attendance")
                self._conn.execute("DELETE FROM crossings")
            self._conn.commit()

    def load_attendance(self, date: str) -> dict:
        """{person_key: row} for one day. Keyed by the person, so a rename does
        not open a second row and two people of one name stay two rows."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT person_key,name,camera,first_entry_ts,last_event_ts,in_count,out_count,"
                "total_inside_sec,currently_inside,current_entered_at FROM attendance WHERE date=?",
                (date,),
            ).fetchall()
        out = {}
        for r in rows:
            out[r[0]] = {
                "person_key": r[0], "name": r[1], "camera": r[2],
                "first_entry_ts": r[3], "last_event_ts": r[4],
                "in_count": r[5], "out_count": r[6], "total_inside_sec": r[7],
                "currently_inside": bool(r[8]), "current_entered_at": r[9],
            }
        return out

    def close(self):
        with self._lock:
            try:
                self._conn.close()
            except Exception:
                pass
