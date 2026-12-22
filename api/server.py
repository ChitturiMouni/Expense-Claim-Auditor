from __future__ import annotations

import hashlib
import hmac
import json
import math
import os
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError

import psycopg
import qrcode
from qrcode.image.svg import SvgPathImage
from psycopg.rows import dict_row


ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
DATABASE = Path(os.environ.get("EXPENSE_DB_PATH", ROOT / "api" / "data" / "expense.sqlite3"))
SESSION_SECONDS = 60 * 60 * 24 * 7
PASSWORD_ITERATIONS = 310_000
MAX_BODY = 2 * 1024 * 1024
EMAIL_RE = re.compile(r"^[^@\s]{1,128}@[^@\s]{1,190}\.[^@\s]{2,}$")
CLAIM_AUDIT_FIELDS = {
    "emp": "employee",
    "trip": "trip/project",
    "cat": "category",
    "vendor": "vendor",
    "bill": "bill number",
    "date": "expense date",
    "amount": "claim amount",
    "amt": "eligible amount",
    "exgst": "amount before GST",
    "excluded": "excluded amount",
    "hasReceipt": "receipt included",
    "nights": "hotel nights",
    "city": "city",
    "attendees": "attendees",
    "purpose": "business purpose",
    "breakfast": "breakfast included",
    "words": "amount in words",
    "unclear": "unclear receipt details",
    "cls": "travel class",
    "ref": "approval reference",
    "gstin": "invoice GSTIN",
    "invname": "invoice employee name",
    "lines": "line items",
    "note": "employee note",
    "infoRequest": "information requested",
    "act": "decision",
    "fh": "finance approval",
}
EMPLOYEE_AUDIT_FIELDS = {
    "n": "name",
    "email": "email",
    "dept": "department",
    "designation": "designation",
    "city": "city",
    "m": "manager",
}
DB_ERRORS = (sqlite3.Error, psycopg.Error)
DB_INTEGRITY_ERRORS = (sqlite3.IntegrityError, psycopg.IntegrityError)
GITHUB_REPOSITORY = "ChitturiMouni/Expense-Claim-Auditor"
GITHUB_UPDATE_CACHE_SECONDS = 300
github_update_cache: dict[str, object] = {"expires": 0}


class PostgresConnection:
    def __init__(self, connection: psycopg.Connection):
        self.connection = connection

    def execute(self, statement: str, parameters: tuple = ()):
        return self.connection.execute(statement.replace("?", "%s"), parameters)

    def executemany(self, statement: str, parameters):
        return self.connection.executemany(statement.replace("?", "%s"), parameters)

    def executescript(self, script: str) -> None:
        for statement in script.split(";"):
            if statement.strip():
                self.execute(statement)

    def __getattr__(self, name: str):
        return getattr(self.connection, name)

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        if exc_type is None:
            self.connection.commit()
        else:
            self.connection.rollback()
        return False


@contextmanager
def connect():
    database_url = os.environ.get("DATABASE_URL")
    if database_url:
        db = PostgresConnection(
            psycopg.connect(database_url, connect_timeout=10, row_factory=dict_row)
        )
    else:
        if os.environ.get("VERCEL") == "1":
            raise RuntimeError("Set DATABASE_URL to a persistent Neon database before using the Vercel deployment.")
        DATABASE.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(DATABASE, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def initialize() -> None:
    with connect() as db:
        schema = """
            CREATE TABLE IF NOT EXISTS workspaces (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL UNIQUE,
                display_name TEXT NOT NULL,
                password_hash BLOB NOT NULL,
                salt BLOB NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS memberships (
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
                role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
                PRIMARY KEY (user_id, workspace_id)
            );
            CREATE TABLE IF NOT EXISTS workspace_state (
                workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
                state_json TEXT NOT NULL,
                version INTEGER NOT NULL DEFAULT 1,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash BLOB PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS invitations (
                code_hash BLOB PRIMARY KEY,
                workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
                created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS employee_profiles (
                workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
                employee_id TEXT NOT NULL,
                name TEXT NOT NULL,
                email TEXT NOT NULL,
                department TEXT NOT NULL,
                designation TEXT NOT NULL,
                city TEXT NOT NULL,
                manager_id TEXT NOT NULL,
                PRIMARY KEY (workspace_id, employee_id)
            );
            CREATE TABLE IF NOT EXISTS expense_claims (
                workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
                claim_id TEXT NOT NULL,
                employee_id TEXT NOT NULL,
                expense_date TEXT NOT NULL,
                category TEXT NOT NULL,
                vendor TEXT NOT NULL,
                bill_number TEXT NOT NULL,
                amount REAL NOT NULL,
                claim_json TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (workspace_id, claim_id)
            );
            CREATE TABLE IF NOT EXISTS expense_receipts (
                workspace_id TEXT NOT NULL,
                claim_id TEXT NOT NULL,
                has_receipt INTEGER NOT NULL,
                file_hash TEXT NOT NULL,
                receipt_details_json TEXT NOT NULL,
                PRIMARY KEY (workspace_id, claim_id),
                FOREIGN KEY (workspace_id, claim_id)
                    REFERENCES expense_claims(workspace_id, claim_id) ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS claim_payments (
                workspace_id TEXT NOT NULL,
                claim_id TEXT NOT NULL,
                employee_id TEXT NOT NULL,
                amount REAL NOT NULL,
                paid_date TEXT NOT NULL,
                reference TEXT NOT NULL,
                recorded_by TEXT NOT NULL,
                PRIMARY KEY (workspace_id, claim_id),
                FOREIGN KEY (workspace_id, claim_id)
                    REFERENCES expense_claims(workspace_id, claim_id) ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS activity_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
                actor_user_id TEXT NOT NULL,
                actor_name TEXT NOT NULL,
                actor_email TEXT NOT NULL,
                action TEXT NOT NULL,
                entity_type TEXT NOT NULL,
                entity_id TEXT NOT NULL,
                field TEXT NOT NULL,
                before_json TEXT,
                after_json TEXT,
                summary TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
            CREATE INDEX IF NOT EXISTS claims_by_employee
                ON expense_claims(workspace_id, employee_id, expense_date);
            CREATE INDEX IF NOT EXISTS activity_by_workspace
                ON activity_log(workspace_id, id DESC);
            """
        if isinstance(db, PostgresConnection):
            schema = schema.replace("BLOB", "BYTEA").replace(
                "INTEGER PRIMARY KEY AUTOINCREMENT", "BIGSERIAL PRIMARY KEY"
            )
        db.executescript(schema)


def password_digest(password: str, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS
    )


def deployed_commit() -> str | None:
    for name in ("EXPENSE_GIT_COMMIT", "RENDER_GIT_COMMIT", "VERCEL_GIT_COMMIT_SHA"):
        value = os.environ.get(name, "").strip()
        if re.fullmatch(r"[0-9a-fA-F]{7,64}", value):
            return value.lower()

    git_head = ROOT / ".git" / "HEAD"
    try:
        head = git_head.read_text(encoding="ascii").strip()
    except (OSError, UnicodeDecodeError):
        return None
    if re.fullmatch(r"[0-9a-fA-F]{40}", head):
        return head.lower()
    if head.startswith("ref: "):
        try:
            ref = (ROOT / ".git" / head.removeprefix("ref: ").strip()).read_text(
                encoding="ascii"
            ).strip()
        except (OSError, UnicodeDecodeError):
            return None
        return ref.lower() if re.fullmatch(r"[0-9a-fA-F]{40}", ref) else None
    return None


def github_update_status() -> dict:
    now = int(time.time())
    cached = github_update_cache.get("value")
    if isinstance(cached, dict) and int(github_update_cache.get("expires", 0)) > now:
        return cached

    api_url = f"https://api.github.com/repos/{GITHUB_REPOSITORY}/commits/main"
    request = Request(
        api_url,
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": "Expense-Claim-Auditor",
        },
    )
    try:
        with urlopen(request, timeout=8) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ApiError(
            HTTPStatus.BAD_GATEWAY,
            f"Could not check GitHub updates: {exc}",
        ) from exc

    sha = str(payload.get("sha", "")).lower()
    commit = payload.get("commit")
    committer = commit.get("committer") if isinstance(commit, dict) else None
    current = deployed_commit()
    commits_match = bool(
        sha
        and current
        and (sha == current or sha.startswith(current) or current.startswith(sha))
    )
    status = {
        "repository": GITHUB_REPOSITORY,
        "repositoryUrl": f"https://github.com/{GITHUB_REPOSITORY}",
        "latestCommit": sha,
        "latestCommitUrl": str(payload.get("html_url", f"https://github.com/{GITHUB_REPOSITORY}/commits/main")),
        "publishedAt": committer.get("date") if isinstance(committer, dict) else None,
        "deployedCommit": current,
        "updateAvailable": bool(sha and current and not commits_match),
        "commitKnown": bool(current),
    }
    github_update_cache["value"] = status
    github_update_cache["expires"] = now + GITHUB_UPDATE_CACHE_SECONDS
    return status


def app_qr_svg(target: str) -> bytes:
    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=8,
        border=4,
    )
    qr.add_data(target)
    qr.make(fit=True)
    image = qr.make_image(image_factory=SvgPathImage)
    output = BytesIO()
    image.save(output)
    return output.getvalue()


def token_digest(token: str) -> bytes:
    return hashlib.sha256(token.encode("ascii")).digest()


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


class ExpenseHandler(BaseHTTPRequestHandler):
    server_version = "ExpenseAuditor"

    def log_message(self, format: str, *args: object) -> None:
        _ = format, args

    def send_json(self, status: int, data: object, cookie: str | None = None) -> None:
        body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, status: int, message: str) -> None:
        self.send_json(status, {"error": message})

    def body_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid request length.") from exc
        if length < 1 or length > MAX_BODY:
            raise ApiError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "Request body is empty or too large.")
        if self.headers.get_content_type() != "application/json":
            raise ApiError(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "Send JSON with Content-Type application/json.")
        try:
            value = json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Request body must be valid JSON.") from exc
        if not isinstance(value, dict):
            raise ApiError(HTTPStatus.BAD_REQUEST, "Request body must be a JSON object.")
        return value

    def require_same_origin(self) -> None:
        origin = self.headers.get("Origin")
        if origin:
            origin_host = urlsplit(origin).netloc.lower()
            request_host = self.headers.get("Host", "").lower()
            if not origin_host or origin_host != request_host:
                raise ApiError(HTTPStatus.FORBIDDEN, "Cross-origin requests are not allowed.")

    def current_user(self, db: sqlite3.Connection) -> sqlite3.Row | None:
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except Exception:
            return None
        morsel = cookie.get("expense_session")
        if morsel is None:
            return None
        token = morsel.value
        if not re.fullmatch(r"[a-f0-9]{64}", token):
            return None
        row = db.execute(
            """
            SELECT u.id, u.email, u.display_name, w.id AS workspace_id,
                   w.name AS workspace_name, m.role
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            JOIN memberships m ON m.user_id = u.id
            JOIN workspaces w ON w.id = m.workspace_id
            WHERE s.token_hash = ? AND s.expires_at > ?
            """,
            (token_digest(token), int(time.time())),
        ).fetchone()
        return row

    def session_cookie(self, token: str, max_age: int) -> str:
        secure = "; Secure" if os.environ.get("EXPENSE_SECURE_COOKIE") == "1" else ""
        return (
            f"expense_session={token}; Path=/; HttpOnly; SameSite=Strict; "
            f"Max-Age={max_age}{secure}"
        )

    def make_session(self, db: sqlite3.Connection, user_id: str) -> str:
        token = secrets.token_hex(32)
        db.execute(
            "INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)",
            (token_digest(token), user_id, int(time.time()) + SESSION_SECONDS),
        )
        return token

    @staticmethod
    def public_user(user: sqlite3.Row) -> dict:
        return {
            "id": user["id"],
            "email": user["email"],
            "name": user["display_name"],
            "workspace": {"id": user["workspace_id"], "name": user["workspace_name"]},
            "role": user["role"],
        }

    def do_GET(self) -> None:
        path = urlsplit(self.path).path
        if path.startswith("/api/"):
            self.api_get(path)
            return
        self.serve_static(path)

    def do_POST(self) -> None:
        self.api_request("POST")

    def do_PUT(self) -> None:
        self.api_request("PUT")

    def do_DELETE(self) -> None:
        self.api_request("DELETE")

    def api_get(self, path: str) -> None:
        try:
            with connect() as db:
                if path == "/api/auth/me":
                    user = self.current_user(db)
                    if user is None:
                        self.send_error_json(HTTPStatus.UNAUTHORIZED, "Sign in to continue.")
                    else:
                        self.send_json(HTTPStatus.OK, {"user": self.public_user(user)})
                    return
                if path == "/api/update/status":
                    user = self.current_user(db)
                    if user is None:
                        raise ApiError(HTTPStatus.UNAUTHORIZED, "Sign in to continue.")
                    self.send_json(HTTPStatus.OK, github_update_status())
                    return
                if path == "/api/app-qr":
                    user = self.current_user(db)
                    if user is None:
                        raise ApiError(HTTPStatus.UNAUTHORIZED, "Sign in to continue.")
                    target_values = parse_qs(urlsplit(self.path).query).get("url", [])
                    if len(target_values) != 1 or len(target_values[0]) > 2048:
                        raise ApiError(HTTPStatus.BAD_REQUEST, "Provide one valid app URL.")
                    target = target_values[0]
                    try:
                        parsed_target = urlsplit(target)
                    except ValueError as exc:
                        raise ApiError(HTTPStatus.BAD_REQUEST, "Provide one valid app URL.") from exc
                    request_host = self.headers.get("Host", "").strip().lower()
                    if (
                        parsed_target.scheme not in ("http", "https")
                        or parsed_target.netloc.lower() != request_host
                        or parsed_target.username is not None
                        or parsed_target.password is not None
                        or parsed_target.path not in ("", "/")
                        or parsed_target.query
                        or parsed_target.fragment
                    ):
                        raise ApiError(HTTPStatus.BAD_REQUEST, "The QR URL must be this app's root address.")
                    body = app_qr_svg(target)
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "image/svg+xml; charset=utf-8")
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("X-Content-Type-Options", "nosniff")
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if path == "/api/state":
                    user = self.current_user(db)
                    if user is None:
                        raise ApiError(HTTPStatus.UNAUTHORIZED, "Sign in to continue.")
                    row = db.execute(
                        "SELECT state_json, version FROM workspace_state WHERE workspace_id = ?",
                        (user["workspace_id"],),
                    ).fetchone()
                    state = json.loads(row["state_json"]) if row else None
                    version = row["version"] if row else 0
                    if state is not None:
                        employees = db.execute(
                            "SELECT employee_id AS id, name AS n, email, department AS dept, "
                            "designation, city, manager_id AS m FROM employee_profiles "
                            "WHERE workspace_id = ? ORDER BY employee_id",
                            (user["workspace_id"],),
                        ).fetchall()
                        if employees:
                            state["employees"] = [dict(employee) for employee in employees]
                    self.send_json(HTTPStatus.OK, {"state": state, "version": version})
                    return
                if path == "/api/activity":
                    user = self.current_user(db)
                    if user is None:
                        raise ApiError(HTTPStatus.UNAUTHORIZED, "Sign in to continue.")
                    try:
                        limit = int(parse_qs(urlsplit(self.path).query).get("limit", ["100"])[0])
                    except ValueError as exc:
                        raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid activity limit.") from exc
                    if not 1 <= limit <= 200:
                        raise ApiError(HTTPStatus.BAD_REQUEST, "Activity limit must be between 1 and 200.")
                    rows = db.execute(
                        "SELECT id, actor_name, actor_email, action, entity_type, entity_id, "
                        "field, before_json, after_json, summary, created_at "
                        "FROM activity_log WHERE workspace_id = ? ORDER BY id DESC LIMIT ?",
                        (user["workspace_id"], limit),
                    ).fetchall()
                    activities = [
                        {
                            "id": row["id"],
                            "actorName": row["actor_name"],
                            "actorEmail": row["actor_email"],
                            "action": row["action"],
                            "entityType": row["entity_type"],
                            "entityId": row["entity_id"],
                            "field": row["field"],
                            "before": json.loads(row["before_json"]) if row["before_json"] is not None else None,
                            "after": json.loads(row["after_json"]) if row["after_json"] is not None else None,
                            "summary": row["summary"],
                            "createdAt": row["created_at"],
                        }
                        for row in rows
                    ]
                    self.send_json(HTTPStatus.OK, {"activities": activities})
                    return
                if path == "/api/members":
                    user = self.current_user(db)
                    if user is None:
                        raise ApiError(HTTPStatus.UNAUTHORIZED, "Sign in to continue.")
                    rows = db.execute(
                        "SELECT u.id, u.display_name, u.email, u.created_at, m.role "
                        "FROM memberships m JOIN users u ON u.id = m.user_id "
                        "WHERE m.workspace_id = ? ORDER BY LOWER(u.display_name)",
                        (user["workspace_id"],),
                    ).fetchall()
                    members = [
                        {
                            "name": row["display_name"],
                            "email": row["email"],
                            "role": row["role"],
                            "createdAt": row["created_at"],
                            "isCurrentUser": row["id"] == user["id"],
                        }
                        for row in rows
                    ]
                    self.send_json(HTTPStatus.OK, {"members": members})
                    return
                raise ApiError(HTTPStatus.NOT_FOUND, "API route not found.")
        except ApiError as exc:
            self.send_error_json(exc.status, exc.message)
        except DB_ERRORS:
            self.send_error_json(HTTPStatus.INTERNAL_SERVER_ERROR, "The database request failed.")

    def api_request(self, method: str) -> None:
        try:
            self.require_same_origin()
            payload = self.body_json()
            path = urlsplit(self.path).path
            with connect() as db:
                if method == "POST" and path in ("/api/auth/register", "/api/auth/login"):
                    self.auth(db, path, payload)
                    return
                if method == "POST" and path == "/api/auth/logout":
                    token = self.session_token()
                    if token:
                        db.execute("DELETE FROM sessions WHERE token_hash = ?", (token_digest(token),))
                    self.send_json(
                        HTTPStatus.OK,
                        {"ok": True},
                        self.session_cookie("", 0),
                    )
                    return
                user = self.current_user(db)
                if user is None:
                    raise ApiError(HTTPStatus.UNAUTHORIZED, "Sign in to continue.")
                if method == "PUT" and path == "/api/state":
                    self.save_state(db, user, payload)
                    return
                if method == "POST" and path == "/api/invitations":
                    self.create_invitation(db, user)
                    return
                raise ApiError(HTTPStatus.NOT_FOUND, "API route not found.")
        except ApiError as exc:
            self.send_error_json(exc.status, exc.message)
        except DB_INTEGRITY_ERRORS:
            self.send_error_json(HTTPStatus.CONFLICT, "That email address is already registered.")
        except DB_ERRORS:
            self.send_error_json(HTTPStatus.INTERNAL_SERVER_ERROR, "The database request failed.")

    def session_token(self) -> str | None:
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except Exception:
            return None
        morsel = cookie.get("expense_session")
        return morsel.value if morsel else None

    def auth(self, db: sqlite3.Connection, path: str, payload: dict) -> None:
        email = str(payload.get("email", "")).strip().lower()
        password = payload.get("password")
        if not isinstance(password, str):
            raise ApiError(HTTPStatus.BAD_REQUEST, "Enter a password.")
        if path.endswith("register"):
            name = str(payload.get("name", "")).strip()
            workspace_name = str(payload.get("workspace", "")).strip()
            if not EMAIL_RE.fullmatch(email):
                raise ApiError(HTTPStatus.BAD_REQUEST, "Enter a valid email address.")
            if len(password) < 12 or len(password) > 1024:
                raise ApiError(HTTPStatus.BAD_REQUEST, "Password must be 12–1024 characters.")
            if not name or len(name) > 100 or len(workspace_name) > 120:
                raise ApiError(HTTPStatus.BAD_REQUEST, "Enter a valid name and workspace name.")
            salt = secrets.token_bytes(16)
            user_id, workspace_id = secrets.token_urlsafe(18), secrets.token_urlsafe(18)
            invite = str(payload.get("invite", "")).strip()
            if invite and not re.fullmatch(r"[A-Za-z0-9_-]{20,100}", invite):
                raise ApiError(HTTPStatus.BAD_REQUEST, "That workspace invitation is invalid or expired.")
            if not invite and not workspace_name:
                raise ApiError(HTTPStatus.BAD_REQUEST, "Enter a workspace name or use an invitation code.")
            with db:
                if invite:
                    invite_row = db.execute(
                        "SELECT workspace_id FROM invitations WHERE code_hash = ? AND expires_at > ?",
                        (token_digest(invite), int(time.time())),
                    ).fetchone()
                    if not invite_row:
                        raise ApiError(HTTPStatus.BAD_REQUEST, "That workspace invitation is invalid or expired.")
                    workspace_id = invite_row["workspace_id"]
                    workspace = db.execute(
                        "SELECT name FROM workspaces WHERE id = ?", (workspace_id,)
                    ).fetchone()
                    workspace_name = workspace["name"]
                else:
                    db.execute(
                        "INSERT INTO workspaces(id, name, created_at) VALUES (?, ?, ?)",
                        (workspace_id, workspace_name, int(time.time())),
                    )
                    db.execute(
                        "INSERT INTO workspace_state(workspace_id, state_json, version, updated_at) "
                        "VALUES (?, ?, 0, ?)",
                        (workspace_id, "null", int(time.time())),
                    )
                db.execute(
                    "INSERT INTO users(id, email, display_name, password_hash, salt, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?)",
                    (user_id, email, name, password_digest(password, salt), salt, int(time.time())),
                )
                db.execute(
                    "INSERT INTO memberships(user_id, workspace_id, role) VALUES (?, ?, ?)",
                    (user_id, workspace_id, "member" if invite else "admin"),
                )
                if invite:
                    db.execute("DELETE FROM invitations WHERE code_hash = ?", (token_digest(invite),))
                token = self.make_session(db, user_id)
                user = db.execute(
                    """
                    SELECT u.id, u.email, u.display_name, w.id AS workspace_id,
                           w.name AS workspace_name, m.role
                    FROM users u JOIN memberships m ON m.user_id=u.id
                    JOIN workspaces w ON w.id=m.workspace_id WHERE u.id=?
                    """,
                    (user_id,),
                ).fetchone()
            self.send_json(HTTPStatus.CREATED, {"user": self.public_user(user)}, self.session_cookie(token, SESSION_SECONDS))
            return

        if not email or len(email) > 254 or not 1 <= len(password) <= 1024:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Enter a valid email address and password.")
        user_row = db.execute(
            "SELECT id, password_hash, salt FROM users WHERE email = ?", (email,)
        ).fetchone()
        salt = user_row["salt"] if user_row else bytes(16)
        actual = password_digest(password, salt)
        expected = user_row["password_hash"] if user_row else bytes(32)
        if not hmac.compare_digest(actual, expected):
            raise ApiError(HTTPStatus.UNAUTHORIZED, "Email or password is incorrect.")
        token = self.make_session(db, user_row["id"])
        user = self.current_user_for_id(db, user_row["id"])
        self.send_json(HTTPStatus.OK, {"user": self.public_user(user)}, self.session_cookie(token, SESSION_SECONDS))

    @staticmethod
    def current_user_for_id(db: sqlite3.Connection, user_id: str) -> sqlite3.Row:
        return db.execute(
            """
            SELECT u.id, u.email, u.display_name, w.id AS workspace_id,
                   w.name AS workspace_name, m.role
            FROM users u JOIN memberships m ON m.user_id=u.id
            JOIN workspaces w ON w.id=m.workspace_id WHERE u.id=?
            """,
            (user_id,),
        ).fetchone()

    @staticmethod
    def activity_text(value: object) -> str:
        if value is None:
            return "empty"
        if isinstance(value, bool):
            return "yes" if value else "no"
        if isinstance(value, (dict, list)):
            return "details updated"
        return str(value)[:200]

    def add_activity(
        self,
        db: sqlite3.Connection,
        user: sqlite3.Row,
        action: str,
        entity_type: str,
        entity_id: str,
        field: str,
        before: object,
        after: object,
        summary: str,
    ) -> None:
        db.execute(
            "INSERT INTO activity_log "
            "(workspace_id, actor_user_id, actor_name, actor_email, action, entity_type, "
            "entity_id, field, before_json, after_json, summary, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                user["workspace_id"],
                user["id"],
                user["display_name"],
                user["email"],
                action,
                entity_type,
                entity_id,
                field,
                json.dumps(before, ensure_ascii=False, sort_keys=True) if before is not None else None,
                json.dumps(after, ensure_ascii=False, sort_keys=True) if after is not None else None,
                summary,
                int(time.time()),
            ),
        )

    def record_state_changes(
        self,
        db: sqlite3.Connection,
        user: sqlite3.Row,
        previous: dict | None,
        current: dict,
    ) -> None:
        if previous is None:
            return

        def keyed(rows: list, key: str = "id") -> dict[str, dict]:
            return {
                str(row[key]): row
                for row in rows
                if isinstance(row, dict) and row.get(key) is not None
            }

        def changed(before: object, after: object) -> bool:
            return json.dumps(before, ensure_ascii=False, sort_keys=True) != json.dumps(
                after, ensure_ascii=False, sort_keys=True
            )

        old_claims = keyed(previous.get("claims", []))
        new_claims = keyed(current.get("claims", []))
        for claim_id in sorted(old_claims.keys() | new_claims.keys()):
            before = old_claims.get(claim_id)
            after = new_claims.get(claim_id)
            if before is None:
                if after is None:
                    continue
                amount = after.get("amount")
                self.add_activity(
                    db, user, "claim.created", "claim", claim_id, "amount", None, amount,
                    f"Claim #{claim_id} created with amount {self.activity_text(amount)}",
                )
                continue
            if after is None:
                amount = before.get("amount")
                self.add_activity(
                    db, user, "claim.deleted", "claim", claim_id, "amount", amount, None,
                    f"Claim #{claim_id} deleted (amount {self.activity_text(amount)})",
                )
                continue
            for field, label in CLAIM_AUDIT_FIELDS.items():
                old_value, new_value = before.get(field), after.get(field)
                if changed(old_value, new_value):
                    self.add_activity(
                        db, user, "claim.updated", "claim", claim_id, field, old_value, new_value,
                        f"Claim #{claim_id}: {label} changed from "
                        f"{self.activity_text(old_value)} to {self.activity_text(new_value)}",
                    )
            old_payment, new_payment = before.get("payment") or {}, after.get("payment") or {}
            for field, label in (
                ("status", "payment status"),
                ("amount", "paid amount"),
                ("date", "payment date"),
                ("reference", "payment reference"),
            ):
                old_value, new_value = old_payment.get(field), new_payment.get(field)
                if changed(old_value, new_value):
                    self.add_activity(
                        db, user, "payment.updated", "claim", claim_id, f"payment.{field}",
                        old_value, new_value,
                        f"Claim #{claim_id}: {label} changed from "
                        f"{self.activity_text(old_value)} to {self.activity_text(new_value)}",
                    )

        old_employees = keyed(previous.get("employees", []))
        new_employees = keyed(current.get("employees", []))
        for employee_id in sorted(old_employees.keys() | new_employees.keys()):
            before = old_employees.get(employee_id)
            after = new_employees.get(employee_id)
            if before is None:
                if after is None:
                    continue
                self.add_activity(
                    db, user, "employee.created", "employee", employee_id, "name", None, after.get("n"),
                    f"Employee {employee_id} added",
                )
                continue
            if after is None:
                self.add_activity(
                    db, user, "employee.deleted", "employee", employee_id, "name", before.get("n"), None,
                    f"Employee {employee_id} removed",
                )
                continue
            for field, label in EMPLOYEE_AUDIT_FIELDS.items():
                old_value, new_value = before.get(field), after.get(field)
                if changed(old_value, new_value):
                    self.add_activity(
                        db, user, "employee.updated", "employee", employee_id, field, old_value, new_value,
                        f"Employee {employee_id}: {label} changed from "
                        f"{self.activity_text(old_value)} to {self.activity_text(new_value)}",
                    )

        old_policy, new_policy = previous.get("p", {}), current.get("p", {})
        for field in sorted(old_policy.keys() | new_policy.keys()):
            old_value, new_value = old_policy.get(field), new_policy.get(field)
            if changed(old_value, new_value):
                self.add_activity(
                    db, user, "policy.updated", "policy", field, field, old_value, new_value,
                    f"Policy limit {field.replace('_', ' ')} changed from "
                    f"{self.activity_text(old_value)} to {self.activity_text(new_value)}",
                )
        old_rules, new_rules = previous.get("rules", []), current.get("rules", [])
        if changed(old_rules, new_rules):
            self.add_activity(
                db, user, "policy.rules_updated", "policy", "rules", "rules",
                old_rules, new_rules, "Custom policy rules changed",
            )

    def save_state(self, db: sqlite3.Connection, user: sqlite3.Row, payload: dict) -> None:
        state = payload.get("state")
        version = payload.get("version")
        if not isinstance(version, int) or isinstance(version, bool) or version < 0:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid workspace data version.")
        if not isinstance(state, dict) or not isinstance(state.get("claims"), list):
            raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid claim data.")
        if not isinstance(state.get("rules"), list) or not isinstance(state.get("p"), dict):
            raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid policy data.")
        employees = state.get("employees", [])
        if not isinstance(employees, list) or len(employees) > 10_000:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid employee records.")
        employee_ids: set[str] = set()
        for employee in employees:
            if not isinstance(employee, dict):
                raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid employee record.")
            if not isinstance(employee.get("id"), str) or not employee["id"].strip():
                raise ApiError(HTTPStatus.BAD_REQUEST, "Each employee needs an ID.")
            employee_id = employee["id"].strip()
            if employee_id in employee_ids:
                raise ApiError(HTTPStatus.BAD_REQUEST, "Employee IDs must be unique.")
            employee_ids.add(employee_id)
            if not isinstance(employee.get("n"), str) or not employee["n"].strip():
                raise ApiError(HTTPStatus.BAD_REQUEST, "Each employee needs a name.")
            if any(
                not isinstance(employee.get(key, ""), str)
                for key in ("email", "dept", "designation", "city", "m")
            ):
                raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid employee profile fields.")
        encoded = json.dumps(state, ensure_ascii=False, separators=(",", ":"))
        if len(encoded.encode("utf-8")) > MAX_BODY:
            raise ApiError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "Claim data is too large.")
        row = db.execute(
            "SELECT state_json, version FROM workspace_state WHERE workspace_id = ?",
            (user["workspace_id"],),
        ).fetchone()
        previous = json.loads(row["state_json"]) if row and row["state_json"] != "null" else None
        if row is None:
            if version != 0:
                raise ApiError(HTTPStatus.CONFLICT, "Workspace data changed. Reload and retry.")
            db.execute(
                "INSERT INTO workspace_state(workspace_id, state_json, updated_at) VALUES (?, ?, ?)",
                (user["workspace_id"], encoded, int(time.time())),
            )
            next_version = 1
        else:
            if version != row["version"]:
                raise ApiError(HTTPStatus.CONFLICT, "Workspace data changed. Reload and retry.")
            result = db.execute(
                "UPDATE workspace_state SET state_json=?, version=version+1, updated_at=? "
                "WHERE workspace_id=? AND version=?",
                (encoded, int(time.time()), user["workspace_id"], version),
            )
            if result.rowcount != 1:
                raise ApiError(HTTPStatus.CONFLICT, "Workspace data changed. Reload and retry.")
            next_version = version + 1
        workspace_id = user["workspace_id"]
        now = int(time.time())
        db.execute("DELETE FROM employee_profiles WHERE workspace_id = ?", (workspace_id,))
        db.executemany(
            "INSERT INTO employee_profiles "
            "(workspace_id, employee_id, name, email, department, designation, city, manager_id) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    workspace_id,
                    employee["id"].strip(),
                    employee["n"].strip(),
                    employee.get("email", "").strip(),
                    employee.get("dept", "").strip(),
                    employee.get("designation", "").strip(),
                    employee.get("city", "").strip(),
                    employee.get("m", "").strip(),
                )
                for employee in employees
            ],
        )
        db.execute("DELETE FROM expense_claims WHERE workspace_id = ?", (workspace_id,))
        claim_ids: set[str] = set()
        for claim in state["claims"]:
            if not isinstance(claim, dict) or claim.get("id") is None:
                raise ApiError(HTTPStatus.BAD_REQUEST, "Each claim needs an ID.")
            claim_id = str(claim["id"])
            if not claim_id or len(claim_id) > 128:
                raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid claim ID.")
            if claim_id in claim_ids:
                raise ApiError(HTTPStatus.BAD_REQUEST, "Claim IDs must be unique.")
            claim_ids.add(claim_id)
            claim_json = json.dumps(claim, ensure_ascii=False, separators=(",", ":"))
            receipt_details = json.dumps(
                {key: value for key, value in claim.items() if key != "file"},
                ensure_ascii=False,
                separators=(",", ":"),
            )
            try:
                amount = float(claim.get("amount") or 0)
            except (TypeError, ValueError) as exc:
                raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid claim amount.") from exc
            if not math.isfinite(amount) or amount < 0:
                raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid claim amount.")
            db.execute(
                "INSERT INTO expense_claims "
                "(workspace_id, claim_id, employee_id, expense_date, category, vendor, "
                "bill_number, amount, claim_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    workspace_id,
                    claim_id,
                    str(claim.get("emp") or ""),
                    str(claim.get("date") or ""),
                    str(claim.get("cat") or ""),
                    str(claim.get("vendor") or ""),
                    str(claim.get("bill") or ""),
                    amount,
                    claim_json,
                    now,
                ),
            )
            db.execute(
                "INSERT INTO expense_receipts "
                "(workspace_id, claim_id, has_receipt, file_hash, receipt_details_json) "
                "VALUES (?, ?, ?, ?, ?)",
                (
                    workspace_id,
                    claim_id,
                    int(bool(claim.get("hasReceipt"))),
                    str(claim.get("hash") or ""),
                    receipt_details,
                ),
            )
            payment = claim.get("payment")
            if payment is not None:
                if not isinstance(payment, dict) or payment.get("status") != "Paid":
                    raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid claim payment record.")
                raw_paid_amount = payment.get("amount")
                if isinstance(raw_paid_amount, bool) or not isinstance(
                    raw_paid_amount, (int, float, str)
                ):
                    raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid payment amount.")
                try:
                    paid_amount = float(raw_paid_amount)
                except (TypeError, ValueError) as exc:
                    raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid payment amount.") from exc
                paid_date = str(payment.get("date") or "")
                reference = str(payment.get("reference") or "").strip()
                if not math.isfinite(paid_amount) or paid_amount < 0:
                    raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid payment amount.")
                if paid_amount > amount:
                    raise ApiError(HTTPStatus.BAD_REQUEST, "Payment cannot exceed the claim amount.")
                if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", paid_date):
                    raise ApiError(HTTPStatus.BAD_REQUEST, "Payment date must use YYYY-MM-DD.")
                if len(reference) > 200:
                    raise ApiError(HTTPStatus.BAD_REQUEST, "Payment reference is too long.")
                db.execute(
                    "INSERT INTO claim_payments "
                    "(workspace_id, claim_id, employee_id, amount, paid_date, reference, recorded_by) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (
                        workspace_id,
                        claim_id,
                        str(claim.get("emp") or ""),
                        paid_amount,
                        paid_date,
                        reference,
                        user["email"],
                    ),
                )
        self.record_state_changes(db, user, previous, state)
        self.send_json(HTTPStatus.OK, {"version": next_version})

    def create_invitation(self, db: sqlite3.Connection, user: sqlite3.Row) -> None:
        if user["role"] != "admin":
            raise ApiError(HTTPStatus.FORBIDDEN, "Only workspace admins can invite members.")
        code = secrets.token_urlsafe(24)
        db.execute(
            "INSERT INTO invitations(code_hash, workspace_id, created_by, expires_at) VALUES (?, ?, ?, ?)",
            (
                token_digest(code),
                user["workspace_id"],
                user["id"],
                int(time.time()) + 60 * 60 * 24,
            ),
        )
        self.send_json(
            HTTPStatus.CREATED,
            {"code": code, "expiresInHours": 24, "workspace": user["workspace_name"]},
        )

    def serve_static(self, url_path: str) -> None:
        relative = unquote(url_path).lstrip("/") or "index.html"
        requested = (PUBLIC / relative).resolve()
        try:
            requested.relative_to(PUBLIC.resolve())
        except ValueError:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        if not requested.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        body = requested.read_bytes()
        content_type = {
            ".html": "text/html; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".svg": "image/svg+xml",
            ".webmanifest": "application/manifest+json",
        }.get(requested.suffix, "application/octet-stream")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        self.wfile.write(body)


def main() -> None:
    initialize()
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer((host, port), ExpenseHandler)
    print(f"Expense Auditor backend running at http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
