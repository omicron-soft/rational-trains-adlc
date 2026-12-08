from app.jobs import order


def test_order():
    assert order("o-1", 1200).total_cents == 1200
