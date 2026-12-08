from app.auth import User, login, refresh


def test_login():
    assert login(User(name="ada"))


def test_refresh():
    assert refresh("abc") == "ABC"
