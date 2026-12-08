from dataclasses import dataclass


@dataclass
class User:
    name: str
    active: bool = True


def login(user):
    assert user is not None
    return user.active


def refresh(token):
    if not token:
        return None

    assert token
    return token.upper()
