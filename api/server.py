from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
DATABASE = Path(os.environ.get("EXPENSE_DB_PATH", ROOT / "api" / "data" / "expense.sqlite3"))
SESSION_SECONDS = 60 * 60 * 24 * 7
PASSWORD_ITERATIONS = 310_000
MAX_BODY = 2 * 1024 * 1024
EMAIL_RE = re.compile(r"^[^@\s]{1,128}@[^@\s]{1,190}\.[^@\s]{2,}$")


@contextmanager
def connect():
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
        db.executescript(
            """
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
            CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
            """
        )


def password_digest(password: str, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS
    )


def token_digest(token: str) -> bytes:
    return hashlib.sha256(token.encode("ascii")).digest()


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


class ExpenseHandler(BaseHTTPRequestHandler):
    server_version = "ExpenseAuditor"

    def log_message(self, _format: str, *_args: object) -> None:
        return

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
                    self.send_json(HTTPStatus.OK, {"state": state, "version": version})
                    return
                raise ApiError(HTTPStatus.NOT_FOUND, "API route not found.")
        except ApiError as exc:
            self.send_error_json(exc.status, exc.message)
        except sqlite3.Error:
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
        except sqlite3.IntegrityError:
            self.send_error_json(HTTPStatus.CONFLICT, "That email address is already registered.")
        except (OSError, sqlite3.Error):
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

    def save_state(self, db: sqlite3.Connection, user: sqlite3.Row, payload: dict) -> None:
        state = payload.get("state")
        version = payload.get("version")
        if not isinstance(version, int) or isinstance(version, bool) or version < 0:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid workspace data version.")
        if not isinstance(state, dict) or not isinstance(state.get("claims"), list):
            raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid claim data.")
        if not isinstance(state.get("rules"), list) or not isinstance(state.get("p"), dict):
            raise ApiError(HTTPStatus.BAD_REQUEST, "Invalid policy data.")
        encoded = json.dumps(state, ensure_ascii=False, separators=(",", ":"))
        if len(encoded.encode("utf-8")) > MAX_BODY:
            raise ApiError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "Claim data is too large.")
        row = db.execute(
            "SELECT version FROM workspace_state WHERE workspace_id = ?",
            (user["workspace_id"],),
        ).fetchone()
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
        self.send_header("Referrer-Policy", "same-origin")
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
