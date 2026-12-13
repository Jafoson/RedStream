import functools
import json
import os
import secrets
import sqlite3

from werkzeug.security import check_password_hash, generate_password_hash

from ..config import ANIWORLD_CONFIG_DIR
from ..logger import get_logger

logger = get_logger(__name__)

DB_PATH = ANIWORLD_CONFIG_DIR / "aniworld.db"

_CREATE_TABLE = """\
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin', 'user')),
    auth_method TEXT NOT NULL DEFAULT 'local',
    sso_subject TEXT,
    sso_issuer TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
"""

_CREATE_SSO_INDEX = """\
CREATE UNIQUE INDEX IF NOT EXISTS idx_sso_identity
ON users (sso_issuer, sso_subject)
WHERE sso_issuer IS NOT NULL AND sso_subject IS NOT NULL;
"""

_CREATE_API_TOKENS_TABLE = """\
CREATE TABLE IF NOT EXISTS api_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
"""


def get_db():
    ANIWORLD_CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    # A writer (download progress, watch progress, cast heartbeats) used to
    # block every reader in the default rollback-journal mode, and a busy
    # moment surfaced as "database is locked" after sqlite3's 5 s default.
    # WAL (set once in init_db) lets reads run alongside the one writer;
    # synchronous=NORMAL is the safe pairing for WAL and saves an fsync per
    # commit; the longer busy timeout rides out the rare writer-vs-writer wait.
    conn = sqlite3.connect(str(DB_PATH), timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA synchronous=NORMAL")
    return conn


def _migrate_db(conn):
    rows = conn.execute("PRAGMA table_info(users)").fetchall()
    columns = {r["name"] for r in rows}

    if "auth_method" not in columns:
        conn.execute(
            "ALTER TABLE users ADD COLUMN auth_method TEXT NOT NULL DEFAULT 'local'"
        )
    if "sso_subject" not in columns:
        conn.execute("ALTER TABLE users ADD COLUMN sso_subject TEXT")
    if "sso_issuer" not in columns:
        conn.execute("ALTER TABLE users ADD COLUMN sso_issuer TEXT")

    conn.execute(_CREATE_SSO_INDEX)
    conn.commit()


def init_db():
    conn = get_db()
    try:
        try:
            conn.execute("PRAGMA journal_mode=WAL")
        except sqlite3.OperationalError as exc:
            logger.warning("Could not switch the database to WAL mode: %s", exc)
        conn.execute(_CREATE_TABLE)
        conn.execute(_CREATE_SSO_INDEX)
        conn.execute(_CREATE_API_TOKENS_TABLE)
        conn.commit()
        _migrate_db(conn)
    finally:
        conn.close()

    if not has_any_admin():
        env_user = os.environ.get("ANIWORLD_WEB_ADMIN_USER", "").strip()
        env_pass = os.environ.get("ANIWORLD_WEB_ADMIN_PASS", "").strip()
        if env_user and env_pass:
            create_user(env_user, env_pass, role="admin")
            logger.info("Auto-created admin user '%s' from environment", env_user)


def has_any_admin():
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'"
        ).fetchone()
        return row["cnt"] > 0
    finally:
        conn.close()


def create_user(username, password, role="user"):
    conn = get_db()
    try:
        cur = conn.execute(
            "INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)",
            (username, generate_password_hash(password), role),
        )
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


@functools.cache
def _dummy_password_hash():
    return generate_password_hash(secrets.token_hex(16))


def verify_user(username, password):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT id, username, password_hash, role, auth_method FROM users WHERE username = ?",
            (username,),
        ).fetchone()
        if not row:
            # Hash anyway so the response time does not reveal which usernames exist
            check_password_hash(_dummy_password_hash(), password)
            return None, "Invalid username or password."
        if row["auth_method"] != "local":
            return None, "This account uses SSO. Please use the SSO login button."
        if check_password_hash(row["password_hash"], password):
            return {
                "id": row["id"],
                "username": row["username"],
                "role": row["role"],
            }, None
        return None, "Invalid username or password."
    finally:
        conn.close()


def find_or_create_sso_user(
    issuer, subject, username, admin_username=None, admin_subject=None
):
    def _should_be_admin():
        if admin_subject and subject == admin_subject:
            return True
        if admin_username and username == admin_username:
            return True
        return False

    conn = get_db()
    try:
        row = conn.execute(
            "SELECT id, username, role FROM users WHERE sso_issuer = ? AND sso_subject = ?",
            (issuer, subject),
        ).fetchone()

        if row:
            user = {"id": row["id"], "username": row["username"], "role": row["role"]}
            if _should_be_admin() and row["role"] != "admin":
                conn.execute(
                    "UPDATE users SET role = 'admin' WHERE id = ?", (row["id"],)
                )
                conn.commit()
                user["role"] = "admin"
            return user

        # Check for username conflict with local users
        existing = conn.execute(
            "SELECT id, auth_method FROM users WHERE username = ?",
            (username,),
        ).fetchone()
        if existing:
            raise ValueError(
                f"Username '{username}' is already taken by a local account."
            )

        role = "admin" if _should_be_admin() else "user"
        cur = conn.execute(
            "INSERT INTO users (username, password_hash, role, auth_method, sso_subject, sso_issuer) "
            "VALUES (?, ?, ?, 'oidc', ?, ?)",
            (username, "", role, subject, issuer),
        )
        conn.commit()
        return {"id": cur.lastrowid, "username": username, "role": role}
    finally:
        conn.close()


def list_users():
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT id, username, role, auth_method, created_at FROM users ORDER BY id"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def delete_user(user_id):
    conn = get_db()
    try:
        row = conn.execute("SELECT role FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            return False, "User not found"
        if row["role"] == "admin":
            cnt = conn.execute(
                "SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'"
            ).fetchone()["cnt"]
            if cnt <= 1:
                return False, "Cannot delete the last admin"
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        conn.commit()
        return True, None
    finally:
        conn.close()


def update_user_role(user_id, new_role):
    if new_role not in ("admin", "user"):
        return False, "Invalid role"
    conn = get_db()
    try:
        row = conn.execute("SELECT role FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            return False, "User not found"
        if row["role"] == "admin" and new_role != "admin":
            cnt = conn.execute(
                "SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'"
            ).fetchone()["cnt"]
            if cnt <= 1:
                return False, "Cannot demote the last admin"
        conn.execute("UPDATE users SET role = ? WHERE id = ?", (new_role, user_id))
        conn.commit()
        return True, None
    finally:
        conn.close()


# ===== API Tokens =====


def create_api_token(user_id):
    import secrets as _secrets

    token = _secrets.token_urlsafe(32)
    conn = get_db()
    try:
        conn.execute(
            "INSERT INTO api_tokens (token, user_id) VALUES (?, ?)",
            (token, user_id),
        )
        conn.commit()
        return token
    finally:
        conn.close()


def validate_api_token(token):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT u.id, u.username, u.role FROM api_tokens t "
            "JOIN users u ON u.id = t.user_id WHERE t.token = ?",
            (token,),
        ).fetchone()
        if not row:
            return None
        return {"id": row["id"], "username": row["username"], "role": row["role"]}
    finally:
        conn.close()


def delete_api_token(token):
    conn = get_db()
    try:
        conn.execute("DELETE FROM api_tokens WHERE token = ?", (token,))
        conn.commit()
    finally:
        conn.close()


# ===== Web-App Access Requests =====
# Gates the RedStream TV web app behind an out-of-band approval: a browser that
# has no token yet asks for access, and an admin approves/denies it from the
# server terminal (`aniworld --web-requests` / `--web-approve` / `--web-deny`
# / `--web-revoke`). This is independent of the dashboard's own username/
# password or SSO login.

_CREATE_WEB_ACCESS_REQUESTS_TABLE = """\
CREATE TABLE IF NOT EXISTS web_access_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL UNIQUE,
    ip_address TEXT,
    user_agent TEXT,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'approved', 'denied', 'revoked')),
    token TEXT,
    requested_at TEXT NOT NULL DEFAULT (datetime('now')),
    decided_at TEXT
);
"""


# kind = 'webapp': a browser asking to use the TV web app at all (approval
#   issues a normal api_tokens bearer token, see approve_web_access_request).
# kind = 'admin': an already-approved web app browser asking to open the admin
#   dashboard (/verwaltung). Approval issues a separate admin token that is
#   only ever stored hashed (token_hash) once the browser has picked it up, and
#   is only valid for /api/admin/* — never the other way round. It stays valid
#   for that browser until it is revoked (dashboard logout or --web-revoke).
#   Admin requests can only be approved from the server terminal, never from
#   the dashboard itself.
WEB_ACCESS_KINDS = ("webapp", "admin")

# Short code shown both in the browser and in `aniworld --web-requests`, so
# the admin can tell which pending request is the one in front of them.
_ACCESS_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def _new_access_code():
    return "".join(secrets.choice(_ACCESS_CODE_ALPHABET) for _ in range(6))


def _hash_token(token):
    import hashlib

    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def init_web_access_requests_db():
    ANIWORLD_CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    conn = get_db()
    try:
        conn.execute(_CREATE_WEB_ACCESS_REQUESTS_TABLE)
        for column in (
            "kind TEXT NOT NULL DEFAULT 'webapp'",
            "code TEXT",
            "token_hash TEXT",
            "expires_at TEXT",
        ):
            try:
                conn.execute(f"ALTER TABLE web_access_requests ADD COLUMN {column}")
            except Exception:
                pass  # column already exists
        # Requests made before codes existed get one now, so every row in
        # --web-requests / the dashboard can be matched against a browser.
        for row in conn.execute(
            "SELECT id FROM web_access_requests WHERE code IS NULL"
        ).fetchall():
            conn.execute(
                "UPDATE web_access_requests SET code = ? WHERE id = ?",
                (_new_access_code(), row["id"]),
            )
        conn.commit()
    finally:
        conn.close()


def create_web_access_request(device_id, ip_address, user_agent, kind="webapp"):
    """Store a pending request; returns its confirmation code."""
    if kind not in WEB_ACCESS_KINDS:
        raise ValueError(f"unknown access request kind: {kind}")
    code = _new_access_code()
    conn = get_db()
    try:
        conn.execute(
            "INSERT INTO web_access_requests (device_id, ip_address, user_agent, kind, code) "
            "VALUES (?, ?, ?, ?, ?)",
            (device_id, ip_address, user_agent, kind, code),
        )
        conn.commit()
        return code
    finally:
        conn.close()


def get_web_access_request(device_id, kind="webapp"):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT * FROM web_access_requests WHERE device_id = ? AND kind = ?",
            (device_id, kind),
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def get_web_access_request_by_id(request_id):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT * FROM web_access_requests WHERE id = ?", (request_id,)
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def pick_up_admin_token(device_id):
    """Hand an approved admin token to the browser exactly once.

    Afterwards only its hash is kept, so the plaintext can't be read back out
    of the database (or polled a second time by someone who learned the
    device_id).
    """
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT id, token FROM web_access_requests "
            "WHERE device_id = ? AND kind = 'admin' AND status = 'approved'",
            (device_id,),
        ).fetchone()
        if not row or not row["token"]:
            return None
        conn.execute(
            "UPDATE web_access_requests SET token = NULL WHERE id = ?", (row["id"],)
        )
        conn.commit()
        return row["token"]
    finally:
        conn.close()


def validate_admin_token(token):
    """Return the admin request row for a live admin session token, else None."""
    if not token:
        return None
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT * FROM web_access_requests WHERE kind = 'admin' "
            "AND status = 'approved' AND token_hash = ?",
            (_hash_token(token),),
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def _public_access_request(row):
    """A request row without its secrets, for listings."""
    data = dict(row)
    data.pop("token", None)
    data.pop("token_hash", None)
    return data


def list_web_access_requests(status=None):
    conn = get_db()
    try:
        if status:
            rows = conn.execute(
                "SELECT * FROM web_access_requests WHERE status = ? ORDER BY id DESC",
                (status,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM web_access_requests ORDER BY id DESC"
            ).fetchall()
        return [_public_access_request(r) for r in rows]
    finally:
        conn.close()


def approve_web_access_request(request_id):
    """Approve a pending request, log it in as the (first) admin account.

    Returns (ok, error, info) where info is {"token", "username"} on success.
    """
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT * FROM web_access_requests WHERE id = ?", (request_id,)
        ).fetchone()
        if not row:
            return False, "Request not found.", None
        if row["status"] != "pending":
            return False, f"Request is already {row['status']}.", None
        if row["kind"] == "admin":
            token = secrets.token_urlsafe(32)
            conn.execute(
                "UPDATE web_access_requests SET status = 'approved', token = ?, "
                "token_hash = ?, decided_at = datetime('now') WHERE id = ?",
                (token, _hash_token(token), request_id),
            )
            conn.commit()
            return True, None, {"kind": "admin"}
        admin = conn.execute(
            "SELECT id, username FROM users WHERE role = 'admin' ORDER BY id LIMIT 1"
        ).fetchone()
        if not admin:
            return False, (
                "No admin account exists yet. Complete the web UI setup "
                "(--web-auth) or set ANIWORLD_WEB_ADMIN_USER/ANIWORLD_WEB_ADMIN_PASS first."
            ), None
    finally:
        conn.close()

    token = create_api_token(admin["id"])

    conn = get_db()
    try:
        conn.execute(
            "UPDATE web_access_requests SET status = 'approved', token = ?, "
            "decided_at = datetime('now') WHERE id = ?",
            (token, request_id),
        )
        conn.commit()
        return True, None, {
            "kind": "webapp",
            "token": token,
            "username": admin["username"],
        }
    finally:
        conn.close()


def deny_web_access_request(request_id):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT status FROM web_access_requests WHERE id = ?", (request_id,)
        ).fetchone()
        if not row:
            return False, "Request not found."
        if row["status"] != "pending":
            return False, f"Request is already {row['status']}."
        conn.execute(
            "UPDATE web_access_requests SET status = 'denied', "
            "decided_at = datetime('now') WHERE id = ?",
            (request_id,),
        )
        conn.commit()
        return True, None
    finally:
        conn.close()


def revoke_web_access_request(request_id):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT status, token FROM web_access_requests WHERE id = ?", (request_id,)
        ).fetchone()
        if not row:
            return False, "Request not found."
        if row["status"] != "approved":
            return False, "Only approved requests can be revoked."
        conn.execute(
            "UPDATE web_access_requests SET status = 'revoked', token_hash = NULL "
            "WHERE id = ?",
            (request_id,),
        )
        conn.commit()
        token = row["token"]
    finally:
        conn.close()
    if token:
        delete_api_token(token)
    return True, None


# ===== Download Queue =====

_CREATE_QUEUE_TABLE = """\
CREATE TABLE IF NOT EXISTS download_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    series_url TEXT NOT NULL,
    episodes TEXT NOT NULL,
    total_episodes INTEGER NOT NULL,
    language TEXT NOT NULL,
    provider TEXT NOT NULL,
    username TEXT,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK(status IN ('queued','running','completed','failed','cancelled')),
    current_episode INTEGER NOT NULL DEFAULT 0,
    current_url TEXT,
    errors TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at TEXT,
    priority INTEGER NOT NULL DEFAULT 2
);
"""


def init_queue_db():
    ANIWORLD_CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    conn = get_db()
    try:
        conn.execute(_CREATE_QUEUE_TABLE)
        # Add position column for queue reordering (migration for existing DBs)
        try:
            conn.execute(
                "ALTER TABLE download_queue ADD COLUMN position INTEGER NOT NULL DEFAULT 0"
            )
            # Backfill: set position = id for existing rows
            conn.execute("UPDATE download_queue SET position = id WHERE position = 0")
        except Exception:
            pass  # column already exists
        # Add custom_path_id column (migration for existing DBs)
        try:
            conn.execute("ALTER TABLE download_queue ADD COLUMN custom_path_id INTEGER")
        except Exception:
            pass  # column already exists
        # Add source column (migration for existing DBs) - marks origin: 'manual' or 'sync'
        try:
            conn.execute(
                "ALTER TABLE download_queue ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'"
            )
        except Exception:
            pass  # column already exists
        # Add captcha_url column (migration for existing DBs)
        try:
            conn.execute("ALTER TABLE download_queue ADD COLUMN captcha_url TEXT")
        except Exception:
            pass  # column already exists
        # Add priority column (migration for existing DBs)
        # 0=watch-intent, 1=prefetch, 2=manual, 3=autosync
        try:
            conn.execute(
                "ALTER TABLE download_queue ADD COLUMN priority INTEGER NOT NULL DEFAULT 2"
            )
            # Backfill: autosync items get P3
            conn.execute(
                "UPDATE download_queue SET priority = 3 "
                "WHERE source IN ('sync', 'sync:all_langs')"
            )
        except Exception:
            pass
        # Add profile_id column (migration for existing DBs). NULL means
        # "not tied to a profile" (autosync and anything queued before this
        # column existed) — those share one pool bucket instead of each
        # getting their own concurrent slot. See web/worker.py.
        try:
            conn.execute("ALTER TABLE download_queue ADD COLUMN profile_id INTEGER")
        except Exception:
            pass  # column already exists
        # Add cancel_requested/force_cancel columns (migration for existing DBs).
        # Sitting behind a running item so the worker thread can notice a stop
        # request between episodes (soft) or have its ffmpeg process killed
        # immediately (force) — see db.request_cancel()/cancel_flags().
        try:
            conn.execute(
                "ALTER TABLE download_queue ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0"
            )
        except Exception:
            pass  # column already exists
        try:
            conn.execute(
                "ALTER TABLE download_queue ADD COLUMN force_cancel INTEGER NOT NULL DEFAULT 0"
            )
        except Exception:
            pass  # column already exists
        # How often an item was found still 'running' at startup, i.e. the
        # process died while working on it — see reset_stale_running().
        try:
            conn.execute(
                "ALTER TABLE download_queue ADD COLUMN crash_resets INTEGER NOT NULL DEFAULT 0"
            )
        except Exception:
            pass  # column already exists
        conn.commit()
    finally:
        conn.close()


def add_to_queue(
    title,
    series_url,
    episodes,
    language,
    provider,
    username=None,
    custom_path_id=None,
    source="manual",
    priority=None,
    profile_id=None,
):
    import json

    # Auto-assign priority from source if not given explicitly
    if priority is None:
        if source in ("sync", "sync:all_langs"):
            priority = 3
        else:
            priority = 2

    conn = get_db()
    try:
        cur = conn.execute(
            "INSERT INTO download_queue "
            "(title, series_url, episodes, total_episodes, language, provider, username, custom_path_id, source, priority, profile_id) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                title,
                series_url,
                json.dumps(episodes),
                len(episodes),
                language,
                provider,
                username,
                custom_path_id,
                source,
                priority,
                profile_id,
            ),
        )
        row_id = cur.lastrowid
        conn.execute(
            "UPDATE download_queue SET position = ? WHERE id = ?", (row_id, row_id)
        )
        conn.commit()
        return row_id
    finally:
        conn.close()


def find_queue_item_by_episode(episode_url):
    """Return the first queued or running item whose episodes list contains episode_url."""
    import json as _json

    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT * FROM download_queue WHERE status IN ('queued', 'running') "
            "ORDER BY priority ASC, position ASC, id ASC"
        ).fetchall()
        for row in rows:
            try:
                episodes = _json.loads(row["episodes"] or "[]")
            except Exception:
                episodes = []
            if episode_url in episodes:
                return dict(row)
        return None
    finally:
        conn.close()


def is_series_queued_or_running(series_url, language=None):
    """Check if a series already has a queued or running item in the download queue."""
    conn = get_db()
    try:
        query = (
            "SELECT COUNT(*) AS cnt FROM download_queue "
            "WHERE series_url = ? AND status IN ('queued', 'running')"
        )
        params = [series_url]
        if language:
            query += " AND language = ?"
            params.append(language)

        row = conn.execute(query, tuple(params)).fetchone()
        return row["cnt"] > 0
    finally:
        conn.close()


def get_queue():
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT * FROM download_queue ORDER BY position ASC, id ASC"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def get_next_queued():
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT * FROM download_queue WHERE status = 'queued' "
            "ORDER BY priority ASC, position ASC, id ASC LIMIT 1"
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def get_queued_items_by_priority():
    """All 'queued' items, highest priority (lowest number) and oldest first.

    Used by the download-worker pool to pick the next item for a free slot —
    it walks this list in order and takes the first one whose profile isn't
    already downloading something (see web/download_worker.py).
    """
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT * FROM download_queue WHERE status = 'queued' "
            "ORDER BY priority ASC, position ASC, id ASC"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def get_queue_item(queue_id):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT * FROM download_queue WHERE id = ?", (queue_id,)
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def move_queue_item(queue_id, direction):
    """Swap position of a queued item with its neighbor. direction: 'up' or 'down'."""
    conn = get_db()
    try:
        item = conn.execute(
            "SELECT id, position FROM download_queue WHERE id = ? AND status = 'queued'",
            (queue_id,),
        ).fetchone()
        if not item:
            return False, "Item not found or not queued"

        if direction == "up":
            neighbor = conn.execute(
                "SELECT id, position FROM download_queue "
                "WHERE status = 'queued' AND position < ? "
                "ORDER BY position DESC LIMIT 1",
                (item["position"],),
            ).fetchone()
        else:
            neighbor = conn.execute(
                "SELECT id, position FROM download_queue "
                "WHERE status = 'queued' AND position > ? "
                "ORDER BY position ASC LIMIT 1",
                (item["position"],),
            ).fetchone()

        if not neighbor:
            return False, "Already at the edge"

        # Swap positions
        conn.execute(
            "UPDATE download_queue SET position = ? WHERE id = ?",
            (neighbor["position"], item["id"]),
        )
        conn.execute(
            "UPDATE download_queue SET position = ? WHERE id = ?",
            (item["position"], neighbor["id"]),
        )
        conn.commit()
        return True, None
    finally:
        conn.close()


def get_running():
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT * FROM download_queue WHERE status = 'running' LIMIT 1"
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def get_running_items():
    """All currently-running items (plural — several can run at once)."""
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT * FROM download_queue WHERE status = 'running'"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def request_cancel(queue_id, force=False):
    """Ask a queued or running item to stop.

    A 'queued' item hasn't started yet — nothing to signal, it's just
    cancelled outright. A 'running' item is flagged instead, so its worker
    thread notices between episodes (soft, force=False) or has its ffmpeg
    process killed immediately (force=True — the caller still has to look
    up and kill the process itself, this only flags the item).
    """
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT status FROM download_queue WHERE id = ?", (queue_id,)
        ).fetchone()
        if not row:
            return False, "Item not found"
        if row["status"] == "queued":
            conn.execute(
                "UPDATE download_queue SET status = 'cancelled' WHERE id = ?",
                (queue_id,),
            )
            conn.commit()
            return True, None
        if row["status"] != "running":
            return False, "Can only cancel a queued or running item"
        conn.execute(
            "UPDATE download_queue SET cancel_requested = 1, force_cancel = ? WHERE id = ?",
            (1 if force else 0, queue_id),
        )
        conn.commit()
        return True, None
    finally:
        conn.close()


def cancel_flags(queue_id):
    """Return (cancel_requested, force_cancel) for *queue_id* — both False if unknown."""
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT cancel_requested, force_cancel FROM download_queue WHERE id = ?",
            (queue_id,),
        ).fetchone()
        if not row:
            return False, False
        return bool(row["cancel_requested"]), bool(row["force_cancel"])
    finally:
        conn.close()


def is_queue_force_cancelled(queue_id):
    """Whether *queue_id* was force-cancelled.

    Polled by the shared download code in models/common/common.py (an upstream
    hook) so a running ffmpeg/HLS download stops promptly on a force cancel.
    """
    return cancel_flags(queue_id)[1]


# An item that was 'running' when the process died is requeued on startup —
# but if that very item is what kills the process (OOM from ffmpeg/Chromium,
# a native crash), requeueing it forever turns into a container crash loop
# that never gets far enough to serve a single request. After this many
# interrupted runs it's marked failed instead; it can be retried manually.
MAX_CRASH_RESETS = 2


def reset_stale_running():
    """Requeue anything left 'running' from a previous process (crash/restart).

    Returns ``(requeued, failed)`` — lists of ``(id, title)`` tuples.
    """
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT id, title, crash_resets, errors FROM download_queue "
            "WHERE status = 'running'"
        ).fetchall()
        requeued, failed = [], []
        for row in rows:
            resets = (row["crash_resets"] or 0) + 1
            if resets >= MAX_CRASH_RESETS:
                try:
                    errors = json.loads(row["errors"] or "[]")
                except (ValueError, TypeError):
                    errors = []
                errors.append({
                    "url": None,
                    "error": f"Aborted after {resets} interrupted runs "
                             "(server crashed/restarted while downloading)",
                })
                conn.execute(
                    "UPDATE download_queue SET status = 'failed', "
                    "completed_at = datetime('now'), crash_resets = ?, errors = ?, "
                    "cancel_requested = 0, force_cancel = 0 WHERE id = ?",
                    (resets, json.dumps(errors), row["id"]),
                )
                failed.append((row["id"], row["title"]))
            else:
                conn.execute(
                    "UPDATE download_queue SET status = 'queued', crash_resets = ?, "
                    "cancel_requested = 0, force_cancel = 0 WHERE id = ?",
                    (resets, row["id"]),
                )
                requeued.append((row["id"], row["title"]))
        conn.execute("UPDATE download_queue SET captcha_url = NULL")
        conn.commit()
        return requeued, failed
    finally:
        conn.close()


def requeue_running_for_shutdown():
    """Put every running item back in the queue on a clean shutdown.

    Unlike reset_stale_running() at the next start, this is a deliberate stop
    (deploy, Ctrl+C), not a crash, so it does not count towards
    MAX_CRASH_RESETS — it even clears an earlier count. Returns the
    ``(id, title)`` of every item it requeued.
    """
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT id, title FROM download_queue WHERE status = 'running'"
        ).fetchall()
        conn.execute(
            "UPDATE download_queue SET status = 'queued', crash_resets = 0, "
            "cancel_requested = 0, force_cancel = 0 WHERE status = 'running'"
        )
        conn.commit()
        return [(r["id"], r["title"]) for r in rows]
    finally:
        conn.close()


def clear_crash_resets(queue_id):
    """An item that finished an episode after a restart isn't what crashed it."""
    conn = get_db()
    try:
        conn.execute(
            "UPDATE download_queue SET crash_resets = 0 WHERE id = ? AND crash_resets > 0",
            (queue_id,),
        )
        conn.commit()
    finally:
        conn.close()


def update_queue_progress(queue_id, current_episode, current_url):
    conn = get_db()
    try:
        conn.execute(
            "UPDATE download_queue SET current_episode = ?, current_url = ? WHERE id = ?",
            (current_episode, current_url, queue_id),
        )
        conn.commit()
    finally:
        conn.close()


def set_queue_status(queue_id, status):
    conn = get_db()
    try:
        if status in ("completed", "failed"):
            conn.execute(
                "UPDATE download_queue SET status = ?, completed_at = datetime('now') WHERE id = ?",
                (status, queue_id),
            )
        else:
            conn.execute(
                "UPDATE download_queue SET status = ? WHERE id = ?",
                (status, queue_id),
            )
        conn.commit()
    finally:
        conn.close()


def update_queue_errors(queue_id, errors_json):
    conn = get_db()
    try:
        conn.execute(
            "UPDATE download_queue SET errors = ? WHERE id = ?",
            (errors_json, queue_id),
        )
        conn.commit()
    finally:
        conn.close()


def set_captcha_url(queue_id: int, url: str):
    """Set the captcha_url field to signal the Web UI that a captcha needs solving."""
    conn = get_db()
    try:
        conn.execute(
            "UPDATE download_queue SET captcha_url = ? WHERE id = ?",
            (url, queue_id),
        )
        conn.commit()
    finally:
        conn.close()


def clear_captcha_url(queue_id: int):
    """Clear the captcha_url field after the captcha has been solved."""
    conn = get_db()
    try:
        conn.execute(
            "UPDATE download_queue SET captcha_url = NULL WHERE id = ?",
            (queue_id,),
        )
        conn.commit()
    finally:
        conn.close()


def cancel_queue_item(queue_id):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT status FROM download_queue WHERE id = ?", (queue_id,)
        ).fetchone()
        if not row:
            return False, "Item not found"
        if row["status"] != "running":
            return False, "Can only cancel running items"
        conn.execute(
            "UPDATE download_queue SET status = 'cancelled' WHERE id = ?",
            (queue_id,),
        )
        conn.commit()
        return True, None
    finally:
        conn.close()


def is_queue_cancelled(queue_id):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT status FROM download_queue WHERE id = ?", (queue_id,)
        ).fetchone()
        return row and row["status"] == "cancelled"
    finally:
        conn.close()


def remove_from_queue(queue_id):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT status FROM download_queue WHERE id = ?", (queue_id,)
        ).fetchone()
        if not row:
            return False, "Item not found"
        if row["status"] != "queued":
            return False, "Can only remove queued items"
        conn.execute("DELETE FROM download_queue WHERE id = ?", (queue_id,))
        conn.commit()
        return True, None
    finally:
        conn.close()


def delete_completed_queue_item(queue_id):
    """Delete a queue item only if its status is 'completed'. Used by auto-sync cleanup."""
    conn = get_db()
    try:
        conn.execute(
            "DELETE FROM download_queue WHERE id = ? AND status = 'completed'",
            (queue_id,),
        )
        conn.commit()
    finally:
        conn.close()


def clear_completed():
    conn = get_db()
    try:
        conn.execute(
            "DELETE FROM download_queue WHERE status IN ('completed', 'failed', 'cancelled')"
        )
        conn.commit()
    finally:
        conn.close()


# ===== Custom Download Paths =====

_CREATE_CUSTOM_PATHS_TABLE = """\
CREATE TABLE IF NOT EXISTS custom_paths (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    path TEXT NOT NULL
);
"""


def init_custom_paths_db():
    ANIWORLD_CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    conn = get_db()
    try:
        conn.execute(_CREATE_CUSTOM_PATHS_TABLE)
        conn.commit()
    finally:
        conn.close()


def get_custom_paths():
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT id, name, path FROM custom_paths ORDER BY id"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def add_custom_path(name, path):
    conn = get_db()
    try:
        cur = conn.execute(
            "INSERT INTO custom_paths (name, path) VALUES (?, ?)",
            (name, path),
        )
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


def remove_custom_path(path_id):
    conn = get_db()
    try:
        conn.execute("DELETE FROM custom_paths WHERE id = ?", (path_id,))
        conn.commit()
    finally:
        conn.close()


def get_custom_path_by_id(path_id):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT id, name, path FROM custom_paths WHERE id = ?", (path_id,)
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


# ===== Auto-Sync Jobs =====

_CREATE_AUTOSYNC_TABLE = """\
CREATE TABLE IF NOT EXISTS autosync_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    series_url TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'German Dub',
    provider TEXT NOT NULL DEFAULT 'VOE',
    custom_path_id INTEGER,
    enabled INTEGER NOT NULL DEFAULT 1,
    added_by TEXT,
    last_check TEXT,
    last_new_found TEXT,
    episodes_found INTEGER NOT NULL DEFAULT 0,
    episodes_queued_up_to INTEGER NOT NULL DEFAULT 0,
    seasons_found INTEGER NOT NULL DEFAULT 0,
    seasons_queued_up_to INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
"""


def init_autosync_db():
    ANIWORLD_CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    conn = get_db()
    try:
        conn.execute(_CREATE_AUTOSYNC_TABLE)
        # Migrate: add episodes_queued_up_to column if missing
        try:
            conn.execute(
                "ALTER TABLE autosync_jobs ADD COLUMN "
                "episodes_queued_up_to INTEGER NOT NULL DEFAULT 0"
            )
            conn.commit()
        except Exception:
            pass
        # Migrate: add seasons tracking columns if missing
        for col_sql in (
            "ALTER TABLE autosync_jobs ADD COLUMN seasons_found INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE autosync_jobs ADD COLUMN seasons_queued_up_to INTEGER NOT NULL DEFAULT 0",
        ):
            try:
                conn.execute(col_sql)
                conn.commit()
            except Exception:
                pass
        # Add UNIQUE index on series_url (migration for existing DBs)
        try:
            conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_autosync_series_url "
                "ON autosync_jobs (series_url)"
            )
        except sqlite3.IntegrityError:
            # Duplicates already exist — deduplicate keeping the lowest id
            conn.execute(
                "DELETE FROM autosync_jobs WHERE id NOT IN "
                "(SELECT MIN(id) FROM autosync_jobs GROUP BY series_url)"
            )
            conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_autosync_series_url "
                "ON autosync_jobs (series_url)"
            )
        conn.commit()
    finally:
        conn.close()


def add_autosync_job(
    title, series_url, language, provider, custom_path_id=None, added_by=None
):
    conn = get_db()
    try:
        cur = conn.execute(
            "INSERT INTO autosync_jobs "
            "(title, series_url, language, provider, custom_path_id, added_by) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (title, series_url, language, provider, custom_path_id, added_by),
        )
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


def get_autosync_jobs(username=None):
    """Return all sync jobs. If *username* is given, only that user's jobs."""
    conn = get_db()
    try:
        if username:
            rows = conn.execute(
                "SELECT * FROM autosync_jobs WHERE added_by = ? ORDER BY id",
                (username,),
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM autosync_jobs ORDER BY id").fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def get_autosync_job(job_id):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT * FROM autosync_jobs WHERE id = ?", (job_id,)
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def find_autosync_by_url(series_url):
    """Return the first sync job that matches *series_url*, or None."""
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT * FROM autosync_jobs WHERE series_url = ? LIMIT 1",
            (series_url,),
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def update_autosync_job(job_id, **fields):
    """Update arbitrary columns on a sync job."""
    if not fields:
        return
    allowed = {
        "title",
        "series_url",
        "language",
        "provider",
        "custom_path_id",
        "enabled",
        "last_check",
        "last_new_found",
        "episodes_found",
        "episodes_queued_up_to",
        "seasons_found",
        "seasons_queued_up_to",
    }
    filtered = {k: v for k, v in fields.items() if k in allowed}
    if not filtered:
        return
    set_clause = ", ".join(f"{k} = ?" for k in filtered)
    values = list(filtered.values()) + [job_id]
    conn = get_db()
    try:
        conn.execute(f"UPDATE autosync_jobs SET {set_clause} WHERE id = ?", values)
        conn.commit()
    finally:
        conn.close()


def remove_autosync_job(job_id):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT id FROM autosync_jobs WHERE id = ?", (job_id,)
        ).fetchone()
        if not row:
            return False, "Job not found"
        conn.execute("DELETE FROM autosync_jobs WHERE id = ?", (job_id,))
        conn.commit()
        return True, None
    finally:
        conn.close()


# ===== Profiles =====

_CREATE_PROFILES_TABLE = """\
CREATE TABLE IF NOT EXISTS profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    avatar_color TEXT NOT NULL DEFAULT '#E50914',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
"""


def init_profiles_db():
    ANIWORLD_CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    conn = get_db()
    try:
        conn.execute(_CREATE_PROFILES_TABLE)
        conn.commit()
        row = conn.execute("SELECT COUNT(*) AS cnt FROM profiles").fetchone()
        if row["cnt"] == 0:
            conn.execute(
                "INSERT INTO profiles (id, name, avatar_color) VALUES (1, 'Standard', '#E50914')"
            )
            conn.commit()
        # Migrate: add default_language column (existing DBs)
        try:
            conn.execute("ALTER TABLE profiles ADD COLUMN default_language TEXT")
            conn.commit()
        except Exception:
            pass
    finally:
        conn.close()


def get_profiles():
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT id, name, avatar_color, created_at, default_language FROM profiles ORDER BY id"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def create_profile(name, avatar_color="#E50914", default_language=None):
    conn = get_db()
    try:
        cur = conn.execute(
            "INSERT INTO profiles (name, avatar_color, default_language) VALUES (?, ?, ?)",
            (name, avatar_color, default_language),
        )
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


_UNSET = object()


def update_profile(profile_id, name=None, avatar_color=None, default_language=_UNSET):
    fields = []
    values = []
    if name is not None:
        fields.append("name = ?")
        values.append(name)
    if avatar_color is not None:
        fields.append("avatar_color = ?")
        values.append(avatar_color)
    if default_language is not _UNSET:
        fields.append("default_language = ?")
        values.append(default_language)
    if not fields:
        return
    values.append(profile_id)
    conn = get_db()
    try:
        conn.execute(f"UPDATE profiles SET {', '.join(fields)} WHERE id = ?", values)
        conn.commit()
    finally:
        conn.close()


def delete_profile(profile_id):
    conn = get_db()
    try:
        row = conn.execute("SELECT COUNT(*) AS cnt FROM profiles").fetchone()
        if row["cnt"] <= 1:
            return False, "Cannot delete the last profile"
        conn.execute("DELETE FROM profiles WHERE id = ?", (profile_id,))
        conn.execute("DELETE FROM watch_progress WHERE profile_id = ?", (profile_id,))
        conn.execute("DELETE FROM watchlist WHERE profile_id = ?", (profile_id,))
        conn.execute("DELETE FROM series_language_prefs WHERE profile_id = ?", (profile_id,))
        conn.commit()
        return True, None
    finally:
        conn.close()


# ===== Series language preferences =====
# Per-profile, per-series override of which audio/subtitle language to
# default to (e.g. always German Dub for One Piece regardless of the
# profile-wide default). Falls back to the profile default, then the
# global ANIWORLD_LANGUAGE env var, when no override is set.

_CREATE_SERIES_LANGUAGE_PREFS_TABLE = """\
CREATE TABLE IF NOT EXISTS series_language_prefs (
    profile_id INTEGER NOT NULL,
    series_url TEXT NOT NULL,
    language TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (profile_id, series_url)
);
"""


def init_series_language_prefs_db():
    ANIWORLD_CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    conn = get_db()
    try:
        conn.execute(_CREATE_SERIES_LANGUAGE_PREFS_TABLE)
        conn.commit()
    finally:
        conn.close()


def get_series_language(profile_id, series_url):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT language FROM series_language_prefs WHERE profile_id = ? AND series_url = ?",
            (profile_id, series_url),
        ).fetchone()
        return row["language"] if row else None
    finally:
        conn.close()


def set_series_language(profile_id, series_url, language):
    conn = get_db()
    try:
        conn.execute(
            """
            INSERT INTO series_language_prefs (profile_id, series_url, language, updated_at)
            VALUES (?, ?, ?, datetime('now'))
            ON CONFLICT(profile_id, series_url)
            DO UPDATE SET language = excluded.language, updated_at = excluded.updated_at
            """,
            (profile_id, series_url, language),
        )
        conn.commit()
    finally:
        conn.close()


def clear_series_language(profile_id, series_url):
    conn = get_db()
    try:
        conn.execute(
            "DELETE FROM series_language_prefs WHERE profile_id = ? AND series_url = ?",
            (profile_id, series_url),
        )
        conn.commit()
    finally:
        conn.close()


# ===== Watch Progress =====

_CREATE_WATCH_PROGRESS_TABLE = """\
CREATE TABLE IF NOT EXISTS watch_progress (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id INTEGER NOT NULL DEFAULT 1,
    episode_url TEXT NOT NULL,
    series_title TEXT,
    series_url TEXT,
    season INTEGER NOT NULL DEFAULT 0,
    episode_number INTEGER NOT NULL DEFAULT 0,
    episode_title TEXT,
    position_seconds REAL NOT NULL DEFAULT 0,
    duration_seconds REAL NOT NULL DEFAULT 0,
    completed INTEGER NOT NULL DEFAULT 0,
    stream_file TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    started INTEGER NOT NULL DEFAULT 0,
    UNIQUE(episode_url, profile_id)
);
"""


def _migrate_watch_progress_profiles(conn):
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(watch_progress)").fetchall()}
    if "profile_id" in cols:
        return
    conn.execute("""
        CREATE TABLE watch_progress_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            profile_id INTEGER NOT NULL DEFAULT 1,
            episode_url TEXT NOT NULL,
            series_title TEXT,
            series_url TEXT,
            season INTEGER NOT NULL DEFAULT 0,
            episode_number INTEGER NOT NULL DEFAULT 0,
            episode_title TEXT,
            position_seconds REAL NOT NULL DEFAULT 0,
            duration_seconds REAL NOT NULL DEFAULT 0,
            completed INTEGER NOT NULL DEFAULT 0,
            stream_file TEXT,
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            started INTEGER NOT NULL DEFAULT 0,
            UNIQUE(episode_url, profile_id)
        )
    """)
    conn.execute("""
        INSERT INTO watch_progress_new
            (profile_id, episode_url, series_title, series_url, season, episode_number,
             episode_title, position_seconds, duration_seconds, completed,
             stream_file, updated_at, started)
        SELECT 1, episode_url, series_title, series_url, season, episode_number,
               episode_title, position_seconds, duration_seconds, completed,
               stream_file, updated_at, COALESCE(started, 0)
        FROM watch_progress
    """)
    conn.execute("DROP TABLE watch_progress")
    conn.execute("ALTER TABLE watch_progress_new RENAME TO watch_progress")
    conn.commit()


def init_watch_progress_db():
    ANIWORLD_CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    conn = get_db()
    try:
        conn.execute(_CREATE_WATCH_PROGRESS_TABLE)
        # Migrate: add stream_file column if missing (existing DBs)
        try:
            conn.execute("ALTER TABLE watch_progress ADD COLUMN stream_file TEXT")
        except Exception:
            pass
        # Migrate: add started column; backfill existing rows with meaningful progress
        try:
            conn.execute(
                "ALTER TABLE watch_progress ADD COLUMN started INTEGER NOT NULL DEFAULT 0"
            )
            conn.execute(
                "UPDATE watch_progress SET started = 1 WHERE position_seconds > 30"
            )
        except Exception:
            pass
        conn.commit()
        # Migrate: add profile_id + composite unique (table recreation)
        _migrate_watch_progress_profiles(conn)
    finally:
        conn.close()


def upsert_watch_progress(
    episode_url,
    series_title=None,
    series_url=None,
    season=0,
    episode_number=0,
    episode_title=None,
    position_seconds=0,
    duration_seconds=0,
    completed=False,
    stream_file=None,
    profile_id=1,
    started=None,
):
    conn = get_db()
    try:
        # `started` normally infers itself from position (>30s of real
        # playback) — but a caller can pass it explicitly (True/False) to
        # override that inference. This exists for the web app's "advance the
        # continue-watching frontier to the next episode the moment this one
        # completes" write: that row is deliberately created at position 0 (no
        # real playback happened yet), and get_continue_watching's frontier
        # query below filters on `started = 1` — without this override, a
        # position-0 "next episode" row would silently never become the
        # reported frontier, leaving the old (real, started=1) finished
        # episode as the frontier until the user actually watches >30s of the
        # next one for real, which is exactly the "still shows the old
        # episode" bug this parameter exists to fix.
        started_val = (1 if started else 0) if started is not None else (1 if float(position_seconds) > 30 else 0)
        conn.execute(
            """
            INSERT INTO watch_progress
                (profile_id, episode_url, series_title, series_url, season, episode_number,
                 episode_title, position_seconds, duration_seconds, completed,
                 stream_file, updated_at, started)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
            ON CONFLICT(episode_url, profile_id) DO UPDATE SET
                series_title = excluded.series_title,
                series_url = excluded.series_url,
                season = excluded.season,
                episode_number = excluded.episode_number,
                episode_title = excluded.episode_title,
                position_seconds = excluded.position_seconds,
                duration_seconds = excluded.duration_seconds,
                completed = excluded.completed,
                stream_file = COALESCE(excluded.stream_file, watch_progress.stream_file),
                updated_at = datetime('now'),
                started = MAX(watch_progress.started, excluded.started)
            """,
            (
                profile_id,
                episode_url,
                series_title,
                series_url,
                season,
                episode_number,
                episode_title,
                float(position_seconds),
                float(duration_seconds),
                1 if completed else 0,
                stream_file,
                started_val,
            ),
        )
        conn.commit()
    finally:
        conn.close()


def get_watch_progress(episode_url, profile_id=1):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT * FROM watch_progress WHERE episode_url = ? AND profile_id = ?",
            (episode_url, profile_id),
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def is_episode_completed_for_all_profiles(episode_url):
    """True only if every existing profile has marked this episode completed.

    A profile with no watch_progress row at all for this episode counts as
    "not watched" (not "not applicable") — the smart-cleanup feature relies
    on this to never delete something a profile hasn't seen yet.
    """
    conn = get_db()
    try:
        profile_ids = [r["id"] for r in conn.execute("SELECT id FROM profiles").fetchall()]
        if not profile_ids:
            return False
        placeholders = ",".join("?" * len(profile_ids))
        rows = conn.execute(
            f"""
            SELECT profile_id FROM watch_progress
            WHERE episode_url = ? AND completed = 1 AND profile_id IN ({placeholders})
            """,
            (episode_url, *profile_ids),
        ).fetchall()
        completed_ids = {r["profile_id"] for r in rows}
        return completed_ids == set(profile_ids)
    finally:
        conn.close()


def get_episode_progress_for_urls(episode_urls, profile_id=1):
    """Returns {episode_url: dict} for the given list of URLs."""
    if not episode_urls:
        return {}
    conn = get_db()
    try:
        placeholders = ",".join("?" * len(episode_urls))
        rows = conn.execute(
            f"SELECT * FROM watch_progress WHERE episode_url IN ({placeholders}) AND profile_id = ?",
            (*episode_urls, profile_id),
        ).fetchall()
        return {r["episode_url"]: dict(r) for r in rows}
    finally:
        conn.close()


def get_watch_progress_for_series(series_url, profile_id=1):
    """Return all watch_progress rows for a given series_url, ordered by season/episode."""
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT * FROM watch_progress WHERE series_url = ? AND profile_id = ? "
            "ORDER BY season, episode_number",
            (series_url, profile_id),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def get_all_watch_progress(limit=50, profile_id=1):
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT * FROM watch_progress WHERE profile_id = ? ORDER BY updated_at DESC LIMIT ?",
            (profile_id, limit),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


_HISTORY_SORTS = {
    "recent": "wp.updated_at DESC, wp.id DESC",
    "oldest": "wp.updated_at ASC, wp.id ASC",
    "episode": "LOWER(COALESCE(wp.series_title, '')), wp.series_url, wp.season, wp.episode_number",
    "episode_desc": "wp.season DESC, wp.episode_number DESC, wp.updated_at DESC",
    "title": "LOWER(COALESCE(wp.series_title, '')), wp.updated_at DESC",
}

_SERIES_SORTS = {
    "recent": "last_watched DESC",
    "title": "LOWER(COALESCE(series_title, '')) ASC, last_watched DESC",
    "latest_episode": "max_rank DESC, last_watched DESC",
    "episodes": "episodes DESC, last_watched DESC",
}


def _history_filters(profile_id, query, series_url=None):
    where, params = [], []
    if profile_id is not None:
        where.append("wp.profile_id = ?")
        params.append(profile_id)
    if series_url:
        where.append("wp.series_url = ?")
        params.append(series_url)
    if query:
        where.append("(wp.series_title LIKE ? OR wp.episode_title LIKE ?)")
        like = f"%{query}%"
        params.extend([like, like])
    return ("WHERE " + " AND ".join(where)) if where else "", params


def get_watch_history(
    profile_id=None, query=None, limit=100, offset=0, series_url=None, sort="recent"
):
    """Watch history across profiles for the admin dashboard.

    Returns (rows, total). Each row carries its profile's name/colour.
    """
    order_sql = _HISTORY_SORTS.get(sort, _HISTORY_SORTS["recent"])
    where_sql, params = _history_filters(profile_id, query, series_url)
    conn = get_db()
    try:
        total = conn.execute(
            f"SELECT COUNT(*) AS cnt FROM watch_progress wp {where_sql}", params
        ).fetchone()["cnt"]
        rows = conn.execute(
            f"""
            SELECT wp.*, p.name AS profile_name, p.avatar_color AS profile_color
            FROM watch_progress wp
            LEFT JOIN profiles p ON p.id = wp.profile_id
            {where_sql}
            ORDER BY {order_sql}
            LIMIT ? OFFSET ?
            """,
            (*params, limit, offset),
        ).fetchall()
        return [dict(r) for r in rows], total
    finally:
        conn.close()


def get_watch_history_series(profile_id=None, query=None, sort="recent", limit=100, offset=0):
    """Watch history grouped per (profile, series), for the admin dashboard.

    Each group carries how many episodes were touched/completed, the highest
    episode reached (latest_season/latest_episode) and the most recently
    watched one (last_season/last_episode). Returns (groups, total).
    """
    where_sql, params = _history_filters(profile_id, query)
    order_sql = _SERIES_SORTS.get(sort, _SERIES_SORTS["recent"])
    # Rows without a series_url (shouldn't happen, but old clients may have
    # sent none) are grouped by title instead of all landing in one bucket.
    group_key = "COALESCE(wp.series_url, wp.series_title, wp.episode_url)"
    grouped = f"""
        SELECT wp.profile_id,
               {group_key} AS series_key,
               wp.series_url,
               MAX(wp.series_title) AS series_title,
               COUNT(*) AS episodes,
               SUM(wp.completed) AS completed,
               MAX(wp.season * 10000 + wp.episode_number) AS max_rank,
               MAX(wp.updated_at) AS last_watched
        FROM watch_progress wp
        {where_sql}
        GROUP BY wp.profile_id, {group_key}
    """
    conn = get_db()
    try:
        total = conn.execute(
            f"SELECT COUNT(*) AS cnt FROM ({grouped})", params
        ).fetchone()["cnt"]
        rows = conn.execute(
            f"""
            SELECT g.*, p.name AS profile_name, p.avatar_color AS profile_color
            FROM ({grouped}) g
            LEFT JOIN profiles p ON p.id = g.profile_id
            ORDER BY {order_sql}
            LIMIT ? OFFSET ?
            """,
            (*params, limit, offset),
        ).fetchall()
        groups = []
        for r in rows:
            g = dict(r)
            rank = g.pop("max_rank") or 0
            g["latest_season"], g["latest_episode"] = divmod(rank, 10000)
            g["completed"] = g["completed"] or 0
            last = conn.execute(
                f"""
                SELECT season, episode_number, episode_title, completed
                FROM watch_progress wp
                WHERE wp.profile_id = ? AND {group_key} = ?
                ORDER BY wp.updated_at DESC, wp.id DESC LIMIT 1
                """,
                (g["profile_id"], g["series_key"]),
            ).fetchone()
            if last:
                g["last_season"] = last["season"]
                g["last_episode"] = last["episode_number"]
                g["last_episode_title"] = last["episode_title"]
                g["last_completed"] = last["completed"]
            groups.append(g)
        return groups, total
    finally:
        conn.close()


def get_watch_stats_by_profile():
    """{profile_id: {"entries", "completed", "last_watched"}} for every profile with history."""
    conn = get_db()
    try:
        rows = conn.execute(
            """
            SELECT profile_id,
                   COUNT(*) AS entries,
                   SUM(completed) AS completed,
                   MAX(updated_at) AS last_watched
            FROM watch_progress
            GROUP BY profile_id
            """
        ).fetchall()
        return {
            r["profile_id"]: {
                "entries": r["entries"],
                "completed": r["completed"] or 0,
                "last_watched": r["last_watched"],
            }
            for r in rows
        }
    finally:
        conn.close()


def delete_watch_progress_entry(entry_id):
    """Forget one watched episode, as if that profile had never played it."""
    conn = get_db()
    try:
        cur = conn.execute("DELETE FROM watch_progress WHERE id = ?", (entry_id,))
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def delete_watch_progress_for_series(profile_id, series_url):
    """Forget every watched episode of one series for one profile."""
    conn = get_db()
    try:
        cur = conn.execute(
            "DELETE FROM watch_progress WHERE profile_id = ? AND series_url = ?",
            (profile_id, series_url),
        )
        conn.commit()
        return cur.rowcount
    finally:
        conn.close()


def get_continue_watching(limit=20, profile_id=1):
    """Return the frontier (furthest-watched) episode per series, ordered by most recently updated.

    The frontier is the episode with the highest (season, episode_number) that the user
    meaningfully started (started=1).  A completed frontier means the user finished that
    episode and should continue with the next one; a non-completed frontier means they
    are mid-episode and should resume it.
    """
    conn = get_db()
    try:
        rows = conn.execute(
            """
            SELECT wp.*
            FROM watch_progress wp
            INNER JOIN (
                SELECT series_url,
                       MAX(season * 10000 + episode_number) AS max_rank
                FROM watch_progress
                WHERE started = 1
                  AND profile_id = ?
                  AND series_url IS NOT NULL
                  AND series_url != ''
                GROUP BY series_url
            ) t ON wp.series_url = t.series_url
               AND (wp.season * 10000 + wp.episode_number) = t.max_rank
               AND wp.started = 1
               AND wp.profile_id = ?
            ORDER BY wp.updated_at DESC
            LIMIT ?
            """,
            (profile_id, profile_id, limit),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


# ===== Statistics =====


def get_sync_stats():
    conn = get_db()
    try:
        total = conn.execute("SELECT COUNT(*) AS cnt FROM autosync_jobs").fetchone()[
            "cnt"
        ]
        enabled = conn.execute(
            "SELECT COUNT(*) AS cnt FROM autosync_jobs WHERE enabled = 1"
        ).fetchone()["cnt"]
        disabled = total - enabled
        last_check = conn.execute(
            "SELECT MAX(last_check) AS lc FROM autosync_jobs"
        ).fetchone()["lc"]
        last_new = conn.execute(
            "SELECT MAX(last_new_found) AS ln FROM autosync_jobs"
        ).fetchone()["ln"]
        total_eps = conn.execute(
            "SELECT COALESCE(SUM(episodes_found), 0) AS s FROM autosync_jobs"
        ).fetchone()["s"]
        jobs = conn.execute(
            "SELECT id, title, series_url, language, provider, enabled, "
            "last_check, last_new_found, episodes_found, added_by, created_at "
            "FROM autosync_jobs ORDER BY id"
        ).fetchall()
        return {
            "total_jobs": total,
            "enabled": enabled,
            "disabled": disabled,
            "last_check": last_check,
            "last_new_found": last_new,
            "total_episodes_found": total_eps,
            "jobs": [dict(r) for r in jobs],
        }
    finally:
        conn.close()


def get_queue_stats():
    conn = get_db()
    try:
        total = conn.execute("SELECT COUNT(*) AS cnt FROM download_queue").fetchone()[
            "cnt"
        ]
        by_status = {}
        for row in conn.execute(
            "SELECT status, COUNT(*) AS cnt FROM download_queue GROUP BY status"
        ).fetchall():
            by_status[row["status"]] = row["cnt"]
        running = conn.execute(
            "SELECT title, current_episode, total_episodes FROM download_queue "
            "WHERE status = 'running' LIMIT 1"
        ).fetchone()
        return {
            "total": total,
            "by_status": by_status,
            "currently_running": dict(running) if running else None,
        }
    finally:
        conn.close()


# ===== Watchlist =====

_CREATE_WATCHLIST_TABLE = """\
CREATE TABLE IF NOT EXISTS watchlist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id INTEGER NOT NULL DEFAULT 1,
    series_url TEXT NOT NULL,
    series_title TEXT NOT NULL,
    poster_url TEXT NOT NULL DEFAULT '',
    added_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(series_url, profile_id)
);
"""


def _migrate_watchlist_profiles(conn):
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(watchlist)").fetchall()}
    if "profile_id" in cols:
        return
    conn.execute("""
        CREATE TABLE watchlist_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            profile_id INTEGER NOT NULL DEFAULT 1,
            series_url TEXT NOT NULL,
            series_title TEXT NOT NULL,
            poster_url TEXT NOT NULL DEFAULT '',
            added_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(series_url, profile_id)
        )
    """)
    conn.execute("""
        INSERT INTO watchlist_new (profile_id, series_url, series_title, poster_url, added_at)
        SELECT 1, series_url, series_title, poster_url, added_at
        FROM watchlist
    """)
    conn.execute("DROP TABLE watchlist")
    conn.execute("ALTER TABLE watchlist_new RENAME TO watchlist")
    conn.commit()


def init_watchlist_db():
    ANIWORLD_CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    conn = get_db()
    try:
        conn.execute(_CREATE_WATCHLIST_TABLE)
        conn.commit()
        _migrate_watchlist_profiles(conn)
    finally:
        conn.close()


def add_to_watchlist(series_url, series_title, poster_url="", profile_id=1):
    conn = get_db()
    try:
        conn.execute(
            "INSERT OR REPLACE INTO watchlist (profile_id, series_url, series_title, poster_url) "
            "VALUES (?, ?, ?, ?)",
            (profile_id, series_url, series_title, poster_url),
        )
        conn.commit()
    finally:
        conn.close()


def remove_from_watchlist(series_url, profile_id=1):
    conn = get_db()
    try:
        conn.execute(
            "DELETE FROM watchlist WHERE series_url = ? AND profile_id = ?",
            (series_url, profile_id),
        )
        conn.commit()
    finally:
        conn.close()


def get_watchlist(profile_id=1):
    conn = get_db()
    try:
        rows = conn.execute(
            "SELECT series_url, series_title, poster_url, added_at "
            "FROM watchlist WHERE profile_id = ? ORDER BY added_at DESC",
            (profile_id,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def get_watchlist_enriched(profile_id=1):
    """Return watchlist items enriched with last_watched_at and new_content status."""
    conn = get_db()
    try:
        rows = conn.execute(
            """
            SELECT
                wl.series_url,
                wl.series_title,
                wl.poster_url,
                wl.added_at,
                wp.last_watched_at,
                CASE
                    WHEN aj.seasons_found > aj.seasons_queued_up_to
                         AND aj.seasons_queued_up_to > 0
                    THEN 'season'
                    WHEN aj.last_new_found IS NOT NULL
                         AND (wp.last_watched_at IS NULL
                              OR aj.last_new_found > wp.last_watched_at)
                    THEN 'episode'
                    ELSE NULL
                END AS new_content
            FROM watchlist wl
            LEFT JOIN autosync_jobs aj ON aj.series_url = wl.series_url
            LEFT JOIN (
                SELECT series_url, MAX(updated_at) AS last_watched_at
                FROM watch_progress
                WHERE profile_id = ?
                GROUP BY series_url
            ) wp ON wp.series_url = wl.series_url
            WHERE wl.profile_id = ?
            ORDER BY COALESCE(wp.last_watched_at, wl.added_at) DESC
            """,
            (profile_id, profile_id),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def is_in_watchlist(series_url, profile_id=1):
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM watchlist WHERE series_url = ? AND profile_id = ?",
            (series_url, profile_id),
        ).fetchone()
        return row["cnt"] > 0
    finally:
        conn.close()


def get_general_stats():
    conn = get_db()
    try:
        total_downloads = conn.execute(
            "SELECT COUNT(*) AS cnt FROM download_queue "
            "WHERE status IN ('completed', 'failed')"
        ).fetchone()["cnt"]
        completed = conn.execute(
            "SELECT COUNT(*) AS cnt FROM download_queue WHERE status = 'completed'"
        ).fetchone()["cnt"]
        failed = conn.execute(
            "SELECT COUNT(*) AS cnt FROM download_queue WHERE status = 'failed'"
        ).fetchone()["cnt"]
        total_episodes = conn.execute(
            "SELECT COALESCE(SUM(total_episodes), 0) AS s FROM download_queue "
            "WHERE status = 'completed'"
        ).fetchone()["s"]
        last_24h = conn.execute(
            "SELECT COUNT(*) AS cnt FROM download_queue "
            "WHERE status = 'completed' "
            "AND completed_at >= datetime('now', '-1 day')"
        ).fetchone()["cnt"]
        # Average duration (completed items with both timestamps)
        avg_dur = conn.execute(
            "SELECT AVG("
            "  (julianday(completed_at) - julianday(created_at)) * 86400"
            ") AS avg_s FROM download_queue "
            "WHERE status = 'completed' AND completed_at IS NOT NULL"
        ).fetchone()["avg_s"]
        # Most downloaded titles
        top_titles = conn.execute(
            "SELECT title, COUNT(*) AS cnt FROM download_queue "
            "WHERE status = 'completed' GROUP BY title "
            "ORDER BY cnt DESC LIMIT 10"
        ).fetchall()
        # Episodes per language
        by_language = conn.execute(
            "SELECT language, COUNT(*) AS cnt, "
            "COALESCE(SUM(total_episodes), 0) AS eps "
            "FROM download_queue WHERE status = 'completed' "
            "GROUP BY language ORDER BY cnt DESC"
        ).fetchall()
        # Anime vs Series (heuristic: aniworld.to = anime, s.to = series)
        anime_count = conn.execute(
            "SELECT COUNT(*) AS cnt FROM download_queue "
            "WHERE status = 'completed' AND series_url LIKE '%aniworld.to%'"
        ).fetchone()["cnt"]
        series_count = conn.execute(
            "SELECT COUNT(*) AS cnt FROM download_queue "
            "WHERE status = 'completed' AND series_url LIKE '%s.to%'"
        ).fetchone()["cnt"]
        return {
            "total_downloads": total_downloads,
            "completed": completed,
            "failed": failed,
            "total_episodes": total_episodes,
            "last_24h_completed": last_24h,
            "average_duration_seconds": round(avg_dur, 1) if avg_dur else None,
            "top_titles": [
                {"title": r["title"], "count": r["cnt"]} for r in top_titles
            ],
            "by_language": [
                {"language": r["language"], "downloads": r["cnt"], "episodes": r["eps"]}
                for r in by_language
            ],
            "anime_downloads": anime_count,
            "series_downloads": series_count,
        }
    finally:
        conn.close()
