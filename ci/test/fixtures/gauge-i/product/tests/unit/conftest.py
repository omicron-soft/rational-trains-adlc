import pytest


@pytest.fixture(scope="session", autouse=True)
def identity(record_testsuite_property):
    record_testsuite_property("component", "shop")
    record_testsuite_property("target", "py3.12")
