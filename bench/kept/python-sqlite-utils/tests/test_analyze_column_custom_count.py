"""
Integration tests for Table.analyze_column() against a real SQLite connection
where the application has registered its own count() aggregate.

SQLite lets an application-defined function replace a built-in one with the
same name and number of arguments, so count(*) then runs the Python
aggregate. Python's sqlite3 module returns NULL from an aggregate whose step()
was never called, so a "count the rows" aggregate reports NULL rather than 0
when a WHERE clause matches nothing. analyze_column() must still work: the
single-value shortcut is only for "exactly one value and no nulls", and a NULL
null-count is simply not equal to zero.
"""

from sqlite_utils.db import Database


class RowCount:
    "A count(*) replacement that counts rows the way the built-in does"

    def __init__(self):
        self.rows = 0

    def step(self):
        self.rows += 1

    def finalize(self):
        return self.rows


def _db_with_custom_count(values):
    db = Database(memory=True)
    db.conn.create_aggregate("count", 0, RowCount)
    db.execute("create table t (id integer primary key, v)")
    for value in values:
        db.execute("insert into t (v) values (?)", [value])
    return db


def test_custom_count_reports_null_for_an_empty_match():
    # Confirms the premise the other tests rely on: the override is in use
    db = _db_with_custom_count(["a", "a"])
    try:
        assert db.execute("select count(*) from t").fetchone()[0] == 2
        assert (
            db.execute("select count(*) from t where v is null").fetchone()[0]
            is None
        )
    finally:
        db.close()


def test_single_value_column_with_custom_count_does_not_raise():
    db = _db_with_custom_count(["a", "a", "a"])
    try:
        details = db.table("t").analyze_column("v")
        assert details.table == "t"
        assert details.column == "v"
        assert details.total_rows == 3
        assert details.num_distinct == 1
        assert details.most_common == [("a", 3)]
        assert details.least_common is None
    finally:
        db.close()


def test_single_numeric_value_with_custom_count_and_small_limit():
    db = _db_with_custom_count([7, 7])
    try:
        details = db.table("t").analyze_column("v", common_limit=1)
        assert details.total_rows == 2
        assert details.num_distinct == 1
        assert details.most_common == [(7, 2)]
        assert details.least_common is None
    finally:
        db.close()


def test_custom_count_with_real_nulls_still_counts_null_group():
    db = _db_with_custom_count(["a", None, "a", None, None])
    try:
        details = db.table("t").analyze_column("v")
        assert details.total_rows == 5
        assert details.num_null == 3
        assert details.num_distinct == 1
        assert details.most_common == [(None, 3), ("a", 2)]
        assert details.least_common is None
    finally:
        db.close()
