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
        admin_members = json.load(self.request(admin, "/api/members"))["members"]
        self.assertEqual(len(admin_members), 1)
        self.assertEqual(
            (admin_members[0]["email"], admin_members[0]["role"], admin_members[0]["isCurrentUser"]),
            ("admin@example.test", "admin", True),
        )
        initial = json.load(self.request(admin, "/api/state"))
        self.assertEqual(initial, {"state": None, "version": 0})

        state = {
            "employees": [
                {
                    "id": "E001",
                    "n": "Test Employee",
                    "email": "employee@example.test",
                    "dept": "Finance",
                    "designation": "Analyst",
                    "city": "Hyderabad",
                    "m": "",
                }
            ],
            "claims": [
                {
                    "id": 1,
                    "emp": "E001",
                    "date": "2026-01-02",
                    "cat": "Meal",
                    "vendor": "Cafe",
                    "bill": "B-1",
                    "amount": 2000,
                    "hasReceipt": True,
                    "hash": "receipt-hash",
                    "payment": {
                        "status": "Paid",
                        "amount": 40,
                        "date": "2026-01-03",
                        "reference": "TXN-1",
                    },
                }
            ],
            "rules": [],
            "p": {},
        }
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
        workspace_members = json.load(self.request(member, "/api/members"))["members"]
        self.assertEqual(len(workspace_members), 2)
        self.assertTrue(any(item["isCurrentUser"] for item in workspace_members))
        self.assertEqual(json.load(self.request(member, "/api/state"))["state"], state)

        with app.connect() as db:
            employee = db.execute(
                "SELECT name FROM employee_profiles WHERE workspace_id = ? AND employee_id = 'E001'",
                (admin_user["user"]["workspace"]["id"],),
            ).fetchone()
            self.assertEqual(employee["name"], "Test Employee")
            claim = db.execute(
                "SELECT vendor, amount FROM expense_claims WHERE workspace_id = ? AND claim_id = '1'",
                (admin_user["user"]["workspace"]["id"],),
            ).fetchone()
            self.assertEqual((claim["vendor"], claim["amount"]), ("Cafe", 2000))
            receipt = db.execute(
                "SELECT has_receipt, file_hash FROM expense_receipts "
                "WHERE workspace_id = ? AND claim_id = '1'",
                (admin_user["user"]["workspace"]["id"],),
            ).fetchone()
            self.assertEqual((receipt["has_receipt"], receipt["file_hash"]), (1, "receipt-hash"))
            payment = db.execute(
                "SELECT amount, paid_date, reference FROM claim_payments "
                "WHERE workspace_id = ? AND claim_id = '1'",
                (admin_user["user"]["workspace"]["id"],),
            ).fetchone()
            self.assertEqual(
                (payment["amount"], payment["paid_date"], payment["reference"]),
                (40, "2026-01-03", "TXN-1"),
            )

        changed_state = json.loads(json.dumps(state))
        changed_state["claims"][0]["amount"] = 200
        updated = json.load(
            self.request(
                admin,
                "/api/state",
                {"state": changed_state, "version": 1},
                "PUT",
            )
        )
        self.assertEqual(updated["version"], 2)
        activities = json.load(self.request(admin, "/api/activity"))["activities"]
        amount_change = next(item for item in activities if item["field"] == "amount")
        self.assertEqual(amount_change["actorName"], "Test User")
        self.assertEqual(amount_change["actorEmail"], "admin@example.test")
        self.assertEqual((amount_change["before"], amount_change["after"]), (2000, 200))
        self.assertGreater(amount_change["createdAt"], 0)
        self.assertEqual(json.load(self.request(member, "/api/state"))["state"], changed_state)
        self.assertEqual(json.load(self.request(member, "/api/activity"))["activities"][0]["after"], 200)

        logged_in = self.client()
        login = json.load(
            self.request(
                logged_in,
                "/api/auth/login",
                {"email": "admin@example.test", "password": "a-strong-test-password"},
                "POST",
            )
        )
        self.assertEqual(
            login["user"]["workspace"]["id"],
            admin_user["user"]["workspace"]["id"],
        )
        self.assertEqual(json.load(self.request(logged_in, "/api/state"))["state"], changed_state)

        other = self.client()
        self.register(other, "other@example.test", "Other")
        self.assertIsNone(json.load(self.request(other, "/api/state"))["state"])
        self.assertEqual(json.load(self.request(other, "/api/activity"))["activities"], [])
        self.assertEqual(
            [item["email"] for item in json.load(self.request(other, "/api/members"))["members"]],
            ["other@example.test"],
        )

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
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.request(self.client(), "/api/members")
        self.assertEqual(error.exception.code, 401)

if __name__ == "__main__":
    unittest.main()
