from app.jobs import order


def test_monthly_total():
    assert sum(order(str(i), 100).total_cents for i in range(30)) == 3000
