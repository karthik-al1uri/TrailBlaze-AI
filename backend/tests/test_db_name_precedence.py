"""Test database selection precedence (no database needed)."""

import pytest

from backend.conftest import resolve_db_name

DOTENV = {"TEST_MONGO_DB_NAME": "trailblaze"}


def test_exported_ci_name_beats_dotenv():
    assert resolve_db_name({"MONGO_DB_NAME": "trailblaze_ci"}, DOTENV) == "trailblaze_ci"


def test_exported_test_name_beats_dotenv():
    assert resolve_db_name({"MONGO_DB_NAME": "x_test"}, DOTENV) == "x_test"


def test_matching_exports_are_fine():
    env = {"MONGO_DB_NAME": "a_ci", "TEST_MONGO_DB_NAME": "a_ci"}
    assert resolve_db_name(env, DOTENV) == "a_ci"


def test_conflicting_exports_fail_fast():
    env = {"MONGO_DB_NAME": "a_ci", "TEST_MONGO_DB_NAME": "b_ci"}
    with pytest.raises(pytest.UsageError, match="Conflicting"):
        resolve_db_name(env, DOTENV)


def test_non_throwaway_mongo_db_name_is_ignored():
    assert resolve_db_name({"MONGO_DB_NAME": "prod"}, {}) == "trailblaze"
    assert resolve_db_name({"MONGO_DB_NAME": "prod"}, {"TEST_MONGO_DB_NAME": "dotenv_ci"}) == "dotenv_ci"


def test_test_env_then_dotenv_then_default():
    assert resolve_db_name({"TEST_MONGO_DB_NAME": "e"}, DOTENV) == "e"
    assert resolve_db_name({}, DOTENV) == "trailblaze"
    assert resolve_db_name({}, {}) == "trailblaze"
