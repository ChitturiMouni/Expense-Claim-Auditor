from __future__ import annotations

import threading
from email.message import Message
from io import BytesIO

from fastapi import FastAPI, Request
from fastapi.responses import Response

from api.server import ExpenseHandler, initialize


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
_initialized = False
_initialization_lock = threading.Lock()


class VercelExpenseHandler(ExpenseHandler):
    def __init__(self, method: str, path: str, headers: Message, body: bytes):
        self.command = method
        self.path = path
        self.headers = headers
        self.rfile = BytesIO(body)
        self.wfile = BytesIO()
        self.response_status = 200
        self.response_headers: dict[str, str] = {}

    def send_response(self, code: int, message: str | None = None) -> None:
        self.response_status = code

    def send_header(self, keyword: str, value: str) -> None:
        self.response_headers[keyword] = value

    def end_headers(self) -> None:
        return

    def send_error(
        self,
        code: int,
        message: str | None = None,
        explain: str | None = None,
    ) -> None:
        body = (message or explain or "Not found").encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def ensure_initialized() -> None:
    global _initialized
    if _initialized:
        return
    with _initialization_lock:
        if not _initialized:
            initialize()
            _initialized = True


@app.api_route(
    "/",
    methods=["GET", "POST", "PUT", "DELETE"],
)
@app.api_route(
    "/{path:path}",
    methods=["GET", "POST", "PUT", "DELETE"],
)
async def dispatch(request: Request) -> Response:
    ensure_initialized()
    headers = Message()
    for name, value in request.headers.items():
        headers[name] = value
    target = request.url.path
    if request.url.query:
        target += "?" + request.url.query
    handler = VercelExpenseHandler(
        request.method,
        target,
        headers,
        await request.body(),
    )
    getattr(handler, f"do_{request.method}")()
    return Response(
        content=handler.wfile.getvalue(),
        status_code=handler.response_status,
        headers=handler.response_headers,
    )
