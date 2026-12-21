"""Attendance identifies people by WHO THEY ARE, not by what they are called.

The defect being pinned here had two halves, and both were silent — the report
looked right either way:

  * RENAMING SPLIT A PERSON IN TWO. The attendance table was keyed by
    (date, name), so correcting a spelling at 2pm left the morning behind in the
    old row and started a fresh one from the rename. The person appeared twice,
    once with half their hours, and one of the two rows could be left stuck as
    "currently inside" for ever.

  * TWO PEOPLE WHO SHARE A NAME WERE ONE PERSON. Two Priya Sharmas were one row:
    their hours added together, their arrival time whichever of them came first,
    their in/out counts summed. On an attendance record that somebody may be
    asked to produce months later, that is not a display bug.

What the fix rests on, and what these tests are mostly about, is one rule: a
name becomes an identity only when EXACTLY ONE person has it. Two people of one
name, or none, and the row keeps a "name:" key that says out loud it is held
together by a name and nothing stronger. There is no guessing step.

Pure stdlib — a real SQLite file in tmp_path, no Postgres, no Redis, no GPU.

    cd ai/activity-monitor && PYTHONPATH=src python -m pytest tests/test_attendance_identity.py -q
"""
import sqlite3

from activity_monitor.attendance import AttendanceWatcher
from activity_monitor.store import ActivityStore

BASE = 1_000_000.0          # fixed clock — every offset lands in one local day
PRIYA_A = "11111111-1111-1111-1111-111111111111"
PRIYA_B = "22222222-2222-2222-2222-222222222222"
RAHUL = "33333333-3333-3333-3333-333333333333"


def _store(tmp_path, name="activity.db"):
    return ActivityStore(tmp_path / name)


def _watcher(store):
    """The line-crossing watcher, without its subscriber thread: record_crossing
    is the same entry point a real crossing takes."""
    return AttendanceWatcher("redis://unused", store=store)


def _cross(watcher, *, direction, ts, name=None, person_id=None, camera="cam1", **extra):
    watcher.record_crossing(camera, {"direction": direction, "ts": ts, "name": name,
                                     "person_id": person_id, **extra})


def _day(store, ts=BASE):
    from activity_monitor.ledger import _local_date
    return store.load_attendance(_local_date(ts))


# ── the rule everything rests on ────────────────────────────────────────────

def test_a_unique_name_becomes_that_person(tmp_path):
    store = _store(tmp_path)
    store.sync_person_directory([(RAHUL, "Rahul Sharma")])
    assert store.person_key_for_name("Rahul Sharma") == RAHUL


def test_a_shared_name_never_becomes_an_identity(tmp_path):
    store = _store(tmp_path)
    store.sync_person_directory([(PRIYA_A, "Priya Sharma"), (PRIYA_B, "Priya Sharma")])
    # Not PRIYA_A, not PRIYA_B, not a coin toss. The honest answer is "a name".
    assert store.person_key_for_name("Priya Sharma") == "name:Priya Sharma"


def test_a_name_nobody_has_stays_a_name(tmp_path):
    store = _store(tmp_path)
    store.sync_person_directory([(RAHUL, "Rahul Sharma")])
    assert store.person_key_for_name("Someone Else") == "name:Someone Else"
    assert store.person_key_for_name("") == "name:"


def test_a_deleted_person_stops_resolving(tmp_path):
    # The directory is replaced, not merged: a person removed from the gallery
    # must stop turning a name into an id that no longer exists.
    store = _store(tmp_path)
    store.sync_person_directory([(RAHUL, "Rahul Sharma")])
    store.sync_person_directory([(PRIYA_A, "Priya Sharma")])
    assert store.person_key_for_name("Rahul Sharma") == "name:Rahul Sharma"


# ── a rename mid-visit ──────────────────────────────────────────────────────

def test_a_rename_mid_visit_gives_one_row(tmp_path):
    store = _store(tmp_path)
    store.sync_person_directory([(RAHUL, "Rahul Shrama")])
    w = _watcher(store)

    _cross(w, direction="in", ts=BASE, name="Rahul Shrama", person_id=RAHUL)
    # ... the spelling is corrected in the middle of his visit ...
    store.sync_person_directory([(RAHUL, "Rahul Sharma")])
    store.refresh_names([(RAHUL, "Rahul Sharma")])
    _cross(w, direction="out", ts=BASE + 3600, name="Rahul Sharma", person_id=RAHUL)

    rows = _day(store)
    assert len(rows) == 1, rows                       # one person, not two
    row = rows[RAHUL]
    assert row["name"] == "Rahul Sharma"              # under the current name
    assert row["in_count"] == 1 and row["out_count"] == 1
    assert row["currently_inside"] is False           # nothing left stuck inside
    assert 3599 <= row["total_inside_sec"] <= 3601    # the WHOLE visit, not half


def test_a_rename_does_not_repeat_the_in_out_entries(tmp_path):
    store = _store(tmp_path)
    store.sync_person_directory([(RAHUL, "Rahul Shrama")])
    w = _watcher(store)

    _cross(w, direction="in", ts=BASE, name="Rahul Shrama", person_id=RAHUL)
    store.sync_person_directory([(RAHUL, "Rahul Sharma")])
    store.refresh_names([(RAHUL, "Rahul Sharma")])
    _cross(w, direction="out", ts=BASE + 600, name="Rahul Sharma", person_id=RAHUL)

    feed = store.recent_crossings(limit=50)
    assert len(feed) == 2                              # one in, one out. Not four.
    assert [c["direction"] for c in feed] == ["out", "in"]
    # The feed reads under the new name too, so a day's history is not half in
    # one spelling and half in the other.
    assert {c["name"] for c in feed} == {"Rahul Sharma"}
    assert {c["person_key"] for c in feed} == {RAHUL}


def test_earlier_days_show_the_new_name(tmp_path):
    store = _store(tmp_path)
    store.upsert_attendance("2026-12-01", RAHUL, {"name": "Rahul Shrama", "in_count": 1})
    store.upsert_attendance("2026-12-02", RAHUL, {"name": "Rahul Shrama", "in_count": 1})
    store.add_crossing(person_key=RAHUL, name="Rahul Shrama", stream="cam1",
                       direction="in", ts=BASE, date="2026-12-01")

    store.refresh_names([(RAHUL, "Rahul Sharma")])

    assert store.load_attendance("2026-12-01")[RAHUL]["name"] == "Rahul Sharma"
    assert store.load_attendance("2026-12-02")[RAHUL]["name"] == "Rahul Sharma"
    assert store.recent_crossings(limit=5)[0]["name"] == "Rahul Sharma"


def test_refreshing_names_is_idempotent(tmp_path):
    store = _store(tmp_path)
    store.upsert_attendance("2026-12-01", RAHUL, {"name": "Rahul Sharma", "in_count": 1})
    assert store.refresh_names([(RAHUL, "Rahul Sharma")]) == 0   # nothing to change
    assert store.load_attendance("2026-12-01")[RAHUL]["name"] == "Rahul Sharma"


# ── two people, one name ────────────────────────────────────────────────────

def test_two_people_with_the_same_name_stay_separate(tmp_path):
    store = _store(tmp_path)
    store.sync_person_directory([(PRIYA_A, "Priya Sharma"), (PRIYA_B, "Priya Sharma")])
    w = _watcher(store)

    _cross(w, direction="in", ts=BASE, name="Priya Sharma", person_id=PRIYA_A)
    _cross(w, direction="out", ts=BASE + 1800, name="Priya Sharma", person_id=PRIYA_A)
    _cross(w, direction="in", ts=BASE + 60, name="Priya Sharma", person_id=PRIYA_B)

    rows = _day(store)
    assert set(rows) == {PRIYA_A, PRIYA_B}
    # One went home, the other is still here. Keyed by name they were one row
    # that was both at once, with an hour and a half of combined time on it.
    assert rows[PRIYA_A]["currently_inside"] is False
    assert rows[PRIYA_B]["currently_inside"] is True
    assert 1799 <= rows[PRIYA_A]["total_inside_sec"] <= 1801
    assert rows[PRIYA_B]["total_inside_sec"] == 0
    assert rows[PRIYA_A]["in_count"] == 1 and rows[PRIYA_B]["in_count"] == 1


def test_a_name_with_no_id_on_the_frame_is_resolved_the_same_way(tmp_path):
    # Older pipeline builds publish a name and no person_id. One Rahul resolves;
    # the two Priyas cannot, and must not be forced onto one of them.
    store = _store(tmp_path)
    store.sync_person_directory([(RAHUL, "Rahul Sharma"),
                                 (PRIYA_A, "Priya Sharma"), (PRIYA_B, "Priya Sharma")])
    w = _watcher(store)

    _cross(w, direction="in", ts=BASE, name="Rahul Sharma")
    _cross(w, direction="in", ts=BASE + 10, name="Priya Sharma")

    rows = _day(store)
    assert RAHUL in rows
    assert "name:Priya Sharma" in rows
    assert PRIYA_A not in rows and PRIYA_B not in rows


def test_an_unrecognised_person_is_not_given_a_person_row(tmp_path):
    store = _store(tmp_path)
    w = _watcher(store)
    _cross(w, direction="in", ts=BASE, name=None, key="#7")
    _cross(w, direction="in", ts=BASE + 1, name="Unknown", key="#8")

    assert _day(store) == {}                       # no attendance row for a stranger
    assert len(store.recent_crossings(limit=10)) == 2   # but the feed still has them


# ── moving the rows that were already there ─────────────────────────────────

def _old_shape_db(path):
    """An activity.db as it was before this change: attendance keyed by name."""
    conn = sqlite3.connect(path)
    conn.executescript(
        "CREATE TABLE attendance ("
        " date TEXT NOT NULL, name TEXT NOT NULL, camera TEXT,"
        " first_entry_ts REAL, last_event_ts REAL, in_count INTEGER DEFAULT 0,"
        " out_count INTEGER DEFAULT 0, total_inside_sec REAL DEFAULT 0,"
        " currently_inside INTEGER DEFAULT 0, current_entered_at REAL,"
        " PRIMARY KEY (date, name));"
        "CREATE TABLE crossings ("
        " id INTEGER PRIMARY KEY AUTOINCREMENT, person_key TEXT, name TEXT, stream TEXT,"
        " direction TEXT NOT NULL, ts REAL NOT NULL, date TEXT NOT NULL, duration_sec REAL);"
    )
    conn.execute("INSERT INTO attendance(date,name,in_count,total_inside_sec) VALUES"
                 "('2026-12-01','Rahul Sharma',2,7200)")
    conn.execute("INSERT INTO attendance(date,name,in_count,total_inside_sec) VALUES"
                 "('2026-12-01','Priya Sharma',1,3600)")
    conn.execute("INSERT INTO crossings(person_key,name,stream,direction,ts,date) VALUES"
                 "('Rahul Sharma','Rahul Sharma','cam1','in',1000000.0,'2026-12-01')")
    conn.commit()
    conn.close()


def test_an_old_database_is_migrated_and_backed_up(tmp_path):
    path = tmp_path / "activity.db"
    _old_shape_db(path)

    store = ActivityStore(path)

    rows = store.load_attendance("2026-12-01")
    # Carried over under a name-shaped key, NOT under a guessed id: this step
    # runs without the face service and cannot know who is who.
    assert set(rows) == {"name:Rahul Sharma", "name:Priya Sharma"}
    assert rows["name:Rahul Sharma"]["in_count"] == 2
    assert rows["name:Rahul Sharma"]["total_inside_sec"] == 7200
    assert rows["name:Rahul Sharma"]["name"] == "Rahul Sharma"
    # The file is copied before the table is rewritten — this is the one step
    # that redeploying the old version cannot undo.
    assert list(tmp_path.glob("activity.db.bak-attendance-*")), "no backup was taken"


def test_migrating_twice_changes_nothing(tmp_path):
    path = tmp_path / "activity.db"
    _old_shape_db(path)
    ActivityStore(path).close()
    before = sorted(tmp_path.glob("activity.db.bak-attendance-*"))

    store = ActivityStore(path)                     # a second start, e.g. a restart

    assert set(store.load_attendance("2026-12-01")) == {"name:Rahul Sharma", "name:Priya Sharma"}
    assert sorted(tmp_path.glob("activity.db.bak-attendance-*")) == before


def test_old_rows_move_onto_a_person_once_the_name_is_unambiguous(tmp_path):
    path = tmp_path / "activity.db"
    _old_shape_db(path)
    store = ActivityStore(path)
    # Rahul is unique; there are two Priyas.
    store.sync_person_directory([(RAHUL, "Rahul Sharma"),
                                 (PRIYA_A, "Priya Sharma"), (PRIYA_B, "Priya Sharma")])

    moved = store.resolve_person_keys()

    rows = store.load_attendance("2026-12-01")
    assert RAHUL in rows and rows[RAHUL]["in_count"] == 2
    # Priya's row is KEPT, not deleted and not assigned to one of them.
    assert "name:Priya Sharma" in rows
    assert rows["name:Priya Sharma"]["total_inside_sec"] == 3600
    assert moved["moved"] >= 1
    # The feed follows the same move.
    assert store.recent_crossings(limit=5)[0]["person_key"] == RAHUL


def test_resolving_twice_adds_nothing(tmp_path):
    path = tmp_path / "activity.db"
    _old_shape_db(path)
    store = ActivityStore(path)
    store.sync_person_directory([(RAHUL, "Rahul Sharma")])
    store.resolve_person_keys()
    first = store.load_attendance("2026-12-01")

    store.resolve_person_keys()

    assert store.load_attendance("2026-12-01") == first


def test_resolving_never_merges_two_rows_for_one_day(tmp_path):
    # The person already has a row under their id for that day, AND an older row
    # under their name. Adding the two together would invent hours nobody was on
    # site, so the old row is left exactly where it is and counted.
    store = _store(tmp_path)
    store.upsert_attendance("2026-12-01", RAHUL, {"name": "Rahul Sharma", "in_count": 1,
                                                  "total_inside_sec": 3600})
    store.upsert_attendance("2026-12-01", "name:Rahul Sharma",
                            {"name": "Rahul Sharma", "in_count": 1, "total_inside_sec": 1800})
    store.sync_person_directory([(RAHUL, "Rahul Sharma")])

    out = store.resolve_person_keys()

    rows = store.load_attendance("2026-12-01")
    assert rows[RAHUL]["total_inside_sec"] == 3600      # untouched
    assert rows["name:Rahul Sharma"]["total_inside_sec"] == 1800
    assert out["blocked"] == 1


# ── a restart ───────────────────────────────────────────────────────────────

def test_a_restart_adds_no_duplicates(tmp_path):
    path = tmp_path / "activity.db"
    store = ActivityStore(path)
    store.sync_person_directory([(RAHUL, "Rahul Sharma")])
    w = _watcher(store)
    _cross(w, direction="in", ts=BASE, name="Rahul Sharma", person_id=RAHUL)
    _cross(w, direction="out", ts=BASE + 600, name="Rahul Sharma", person_id=RAHUL)
    before = _day(store)
    store.close()

    store2 = ActivityStore(path)
    w2 = _watcher(store2)
    _cross(w2, direction="in", ts=BASE + 7200, name="Rahul Sharma", person_id=RAHUL)

    rows = _day(store2)
    assert set(rows) == {RAHUL}                     # still one row for one person
    assert rows[RAHUL]["in_count"] == before[RAHUL]["in_count"] + 1
    assert rows[RAHUL]["currently_inside"] is True


def test_the_summary_says_who_as_well_as_what_they_are_called(tmp_path):
    # The gateway scopes these rows to one organisation, and the report groups
    # by them — both need the key, not only the name.
    store = _store(tmp_path)
    w = _watcher(store)
    _cross(w, direction="in", ts=BASE, name="Priya Sharma", person_id=PRIYA_A)

    people = w.summary(BASE + 10)["people"]
    assert len(people) == 1
    assert people[0]["person_key"] == PRIYA_A
    assert people[0]["name"] == "Priya Sharma"


def test_a_reset_by_name_prefix_still_finds_its_rows(tmp_path):
    # The prefix is a NAME prefix and the table is now keyed by person, so the
    # reset has to match on the row's name rather than on its key.
    store = _store(tmp_path)
    w = _watcher(store)
    _cross(w, direction="in", ts=BASE, name="TEST Rahul", person_id=RAHUL)
    _cross(w, direction="in", ts=BASE + 1, name="Priya Sharma", person_id=PRIYA_A)

    w.reset("TEST")

    rows = _day(store)
    assert PRIYA_A in rows
    assert RAHUL not in rows
