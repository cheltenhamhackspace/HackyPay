from pathlib import Path
import os
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))

# config.py validates SumUp credentials at import — tests need valid-format dummies
os.environ.setdefault("SUMUP_API_TOKEN", "sup_sk_dummydummydummy123")
os.environ.setdefault("SUMUP_MERCHANT_CODE", "dummymerchant")
os.environ.setdefault("SUMUP_READER_ID", "rdr_dummy123")

import pytest


@pytest.fixture(autouse=True)
def isolated_journal(tmp_path, monkeypatch):
    monkeypatch.setenv("PAYMENT_DB", str(tmp_path / "test.sqlite3"))
    monkeypatch.delattr("requests.sessions.Session.request")
