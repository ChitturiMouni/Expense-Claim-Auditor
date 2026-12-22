import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.cookiejar import CookieJar
from pathlib import Path
from http.server import ThreadingHTTPServer

from api import server as app


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.previous_database = app.DATABASE
        app.DATABASE = Path(self.temp.name) / "test.sqlite3"
        app.initialize()
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), app.ExpenseHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.cleanup_server)
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def cleanup_server(self):
        self.server.shutdown()
        self.thread.join()
        self.server.server_close()
        app.DATABASE = self.previous_database
        self.temp.cleanup()

    def client(self):
        return urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(CookieJar())
        )

    def request(self, client, path, payload=None, method="GET"):
        data = None if payload is None else json.dumps(payload).encode()
        request = urllib.request.Request(
            self.base + path,
            data=data,
            method=method,
            headers={"Content-Type": "application/json"} if data is not None else {},
        )
        return client.open(request)

    def register(self, client, email, workspace="", invite=""):
        return json.load(
            self.request(
                client,
                "/api/auth/register",
                {
                    "name": "Test User",
                    "email": email,
                    "password": "a-strong-test-password",
                    "workspace": workspace,
                    "invite": invite,
                },
                "POST",
            )
        )

    def test_workspace_state_is_persisted_and_isolated(self):
        admin = self.client()
        admin_user = self.register(admin, "admin@example.test", "Acme")
        initial = json.load(self.request(admin, "/api/state"))
        self.assertEqual(initial, {"state": None, "version": 0})

        state = {"claims": [{"id": 1}], "rules": [], "p": {}}
        saved = json.load(
            self.request(
                admin,
                "/api/state",
                {"state": state, "version": 0},
                "PUT",
            )
        )
        self.assertEqual(saved["version"], 1)

        invitation = json.load(
            self.request(admin, "/api/invitations", {}, "POST")
        )
        member = self.client()
        member_user = self.register(
            member, "member@example.test", invite=invitation["code"]
        )
        self.assertEqual(
            member_user["user"]["workspace"]["id"],
            admin_user["user"]["workspace"]["id"],
        )
        self.assertEqual(json.load(self.request(member, "/api/state"))["state"], state)

        other = self.client()
        self.register(other, "other@example.test", "Other")
        self.assertIsNone(json.load(self.request(other, "/api/state"))["state"])

    def test_stale_workspace_write_is_rejected(self):
        client = self.client()
        self.register(client, "admin@example.test", "Acme")
        state = {"claims": [], "rules": [], "p": {}}
        self.request(client, "/api/state", {"state": state, "version": 0}, "PUT")
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request(client, "/api/state", {"state": state, "version": 0}, "PUT")
        self.assertEqual(error.exception.code, 409)

    def test_state_requires_authentication(self):
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request(self.client(), "/api/state")
        self.assertEqual(error.exception.code, 401)


if __name__ == "__main__":
    unittest.main()
