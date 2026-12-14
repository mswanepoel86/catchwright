from pkg.core import add


def test_add(two):
    assert add(two, 1) == 3
