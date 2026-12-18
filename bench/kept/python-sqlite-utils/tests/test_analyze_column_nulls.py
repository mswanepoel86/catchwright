"""
Integration tests for Table.analyze_column() handling of nulls and mixed types.

Each test writes real rows into a real SQLite database (in memory, or a file
in tmp_path for the CLI) and checks the ColumnDetails computed from it.
"""

import json

import pytest
from click.testing import CliRunner

from sqlite_utils import cli
from sqlite_utils.db import Database


def _insert_values(db, values, table="t", column="v"):
    db.execute(f"create table [{table}] (id integer primary key, [{column}])")
    for value in values:
        db.execute(f"insert into [{table}] ([{column}]) values (?)", [value])
    return db.table(table)


# One distinct value shortcut must not be taken when nulls are present


def test_one_value_plus_nulls_reports_null_group_separately(fresh_db):
    table = _insert_values(fresh_db, ["a", "a", None])
    details = table.analyze_column("v")
    assert details.total_rows == 3
    assert details.num_null == 1
    assert details.num_distinct == 1
    assert details.most_common == [("a", 2), (None, 1)]
    assert details.least_common is None


def test_one_value_plus_several_nulls_reports_both_counts(fresh_db):
    table = _insert_values(fresh_db, [None, "a", None, None])
    details = table.analyze_column("v")
    assert details.num_null == 3
    assert details.num_distinct == 1
    assert details.most_common == [(None, 3), ("a", 1)]
    assert details.least_common is None


def test_one_value_no_nulls_uses_total_row_count(fresh_db):
    table = _insert_values(fresh_db, ["a", "a", "a"])
    details = table.analyze_column("v")
    assert details.num_null == 0
    assert details.num_distinct == 1
    assert details.most_common == [("a", 3)]
    assert details.least_common is None


def test_single_row_table_reports_its_value(fresh_db):
    table = _insert_values(fresh_db, ["only"])
    details = table.analyze_column("v")
    assert details.total_rows == 1
    assert details.num_null == 0
    assert details.num_distinct == 1
    assert details.most_common == [("only", 1)]
    assert details.least_common is None


def test_empty_table_has_no_common_values(fresh_db):
    table = _insert_values(fresh_db, [])
    details = table.analyze_column("v")
    assert details.total_rows == 0
    assert details.num_null == 0
    assert details.num_distinct == 0
    assert details.most_common is None
    assert details.least_common is None


def test_all_null_column(fresh_db):
    table = _insert_values(fresh_db, [None, None, None])
    details = table.analyze_column("v")
    assert details.num_null == 3
    assert details.num_distinct == 0
    assert details.most_common == [(None, 3)]
    assert details.least_common is None


# Ties on count are broken by SQLite type order: null, numbers, text, blobs


def test_null_tied_with_text_sorts_without_error(fresh_db):
    table = _insert_values(fresh_db, ["a", "a", "b", None])
    details = table.analyze_column("v", common_limit=2)
    # Most common: highest count first, ties in reverse type order
    assert details.most_common == [("a", 2), (None, 1)]
    # Least common: three groups > limit of 2, so it is computed
    assert details.least_common == [(None, 1), ("b", 1)]


def test_number_and_text_tie_most_common_puts_text_first(fresh_db):
    table = _insert_values(fresh_db, [5, "x", 5, "x", None])
    details = table.analyze_column("v")
    assert details.num_distinct == 2
    assert details.most_common == [("x", 2), (5, 2), (None, 1)]


def test_number_and_text_tie_least_common_puts_number_first(fresh_db):
    table = _insert_values(fresh_db, [1, "x", "y", "y", "y", 2.5, 2.5, 2.5])
    details = table.analyze_column("v", common_limit=2)
    assert details.num_distinct == 4
    assert details.least_common == [(1, 1), ("x", 1)]
    assert details.most_common == [("y", 3), (2.5, 3)]


def test_text_and_blob_tie_most_common_puts_blob_first(fresh_db):
    table = _insert_values(fresh_db, [b"\x01\x02", "x", b"\x01\x02", "x", 7])
    details = table.analyze_column("v")
    assert details.most_common == [(b"\x01\x02", 2), ("x", 2), (7, 1)]


def test_text_and_blob_tie_least_common_puts_text_first(fresh_db):
    table = _insert_values(fresh_db, [b"\xff", "x", "z", "z", 3, 3])
    details = table.analyze_column("v", common_limit=2)
    assert details.least_common == [("x", 1), (b"\xff", 1)]


def test_all_types_tied_sort_in_sqlite_type_order(fresh_db):
    table = _insert_values(fresh_db, [b"\x00", "s", 4, None, "s2", 2])
    details = table.analyze_column("v", common_limit=10)
    # 6 rows, 5 distinct non-null values plus a null group
    assert details.num_distinct == 5
    assert details.most_common == [
        (b"\x00", 1),
        ("s2", 1),
        ("s", 1),
        (4, 1),
        (2, 1),
        (None, 1),
    ]
    # 6 groups <= limit of 10: least_common is not computed
    assert details.least_common is None


def test_least_common_of_all_types_tied(fresh_db):
    table = _insert_values(
        fresh_db, [b"\x00", "s", 4, None, "s2", 2, "big", "big", "big"]
    )
    details = table.analyze_column("v", common_limit=6)
    assert details.least_common == [
        (None, 1),
        (2, 1),
        (4, 1),
        ("s", 1),
        ("s2", 1),
        (b"\x00", 1),
    ]


# value_truncate leaves nulls as null


def test_value_truncate_leaves_null_unchanged(fresh_db):
    table = _insert_values(fresh_db, ["None", None, None, "abcdefgh", "abcdefgh"])
    details = table.analyze_column("v", value_truncate=3, common_limit=2)
    # The null group must stay a real null, distinct from the text "None"
    assert details.most_common == [("abc...", 2), (None, 2)]
    assert details.least_common == [("Non...", 1), ("abc...", 2)]


def test_value_truncate_null_vs_text_none_most_common(fresh_db):
    table = _insert_values(fresh_db, [None, None, None, "None", 12345678])
    details = table.analyze_column("v", value_truncate=4)
    assert details.most_common == [(None, 3), ("None", 1), (12345678, 1)]


def test_cli_save_stores_null_not_text_none(tmp_path):
    path = str(tmp_path / "data.db")
    db = Database(path)
    try:
        _insert_values(db, ["a", "a", "b", None, None, None])
    finally:
        db.close()
    result = CliRunner().invoke(
        cli.cli, ["analyze-tables", path, "t", "-c", "v", "--save"]
    )
    assert result.exit_code == 0, result.output
    db = Database(path)
    try:
        row = db["_analyze_tables_"].get(("t", "v"))
    finally:
        db.close()
    assert row["num_null"] == 3
    assert row["num_distinct"] == 2
    assert json.loads(row["most_common"]) == [[None, 3], ["a", 2], ["b", 1]]
    assert row["least_common"] is None


# least_common counts the null group when deciding whether to skip


@pytest.mark.parametrize(
    "common_limit,expected_least",
    [
        # 3 distinct + null = 4 groups: more than the limit of 3
        (3, [(None, 1), ("c", 2), ("b", 3)]),
        # 4 groups fit within a limit of 4: no need to compute least_common
        (4, None),
    ],
)
def test_least_common_counts_null_group(fresh_db, common_limit, expected_least):
    values = ["a"] * 4 + ["b"] * 3 + ["c"] * 2 + [None]
    table = _insert_values(fresh_db, values)
    details = table.analyze_column("v", common_limit=common_limit)
    assert details.num_distinct == 3
    assert details.num_null == 1
    assert details.least_common == expected_least


def test_value_not_missing_from_both_lists_when_null_adds_a_group(fresh_db):
    values = ["a"] * 4 + ["b"] * 3 + ["c"] * 2 + [None]
    table = _insert_values(fresh_db, values)
    details = table.analyze_column("v", common_limit=3)
    seen = {v for v, _ in details.most_common} | {v for v, _ in details.least_common}
    assert seen == {"a", "b", "c", None}


def test_least_common_without_nulls_computed_when_distinct_exceeds_limit(fresh_db):
    values = ["a"] * 4 + ["b"] * 3 + ["c"] * 2 + ["d"]
    table = _insert_values(fresh_db, values)
    details = table.analyze_column("v", common_limit=3)
    assert details.num_null == 0
    assert details.num_distinct == 4
    assert details.most_common == [("a", 4), ("b", 3), ("c", 2)]
    assert details.least_common == [("d", 1), ("c", 2), ("b", 3)]


def test_least_common_without_nulls_skipped_when_distinct_equals_limit(fresh_db):
    values = ["a"] * 3 + ["b"] * 2 + ["c"]
    table = _insert_values(fresh_db, values)
    details = table.analyze_column("v", common_limit=3)
    assert details.most_common == [("a", 3), ("b", 2), ("c", 1)]
    assert details.least_common is None
