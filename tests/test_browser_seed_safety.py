"""Browser fixtures must never erase a caller-selected database."""
import os
import subprocess
import sys
from pathlib import Path


def test_browser_seed_refuses_any_other_database(tmp_path):
    database = tmp_path / 'must-survive.db'
    database.write_text('unrelated database sentinel', encoding='utf-8')
    root = Path(__file__).resolve().parents[1]
    result = subprocess.run(
        [sys.executable, 'frontend/e2e/seed_e2e.py'], cwd=root,
        env={**os.environ, 'E2E_DATABASE_URL': f'sqlite:///{database}'},
        capture_output=True, text=True, timeout=30, check=False,
    )
    assert result.returncode != 0
    assert 'Browser seeding is restricted' in result.stderr
    assert database.read_text(encoding='utf-8') == 'unrelated database sentinel'
