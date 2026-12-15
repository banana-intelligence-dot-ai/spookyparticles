import unittest
from unittest import mock
import refs


class RefsTest(unittest.TestCase):
    def test_sql_is_read_only_and_prints_no_personal_data(self):
        sql = refs.build_sql(["%@house.test"]).lower()
        for bad in ("insert ", "update ", "delete ", "drop ", "alter "):
            self.assertNotIn(bad, sql)
        self.assertNotIn("select u.email", sql)
        self.assertNotIn("name,", sql.split("from t order")[0].split("select t.ref")[1])
        self.assertIn("not (u.email ilike '%@house.test')", sql)

    def test_quotes_escaped_in_patterns(self):
        self.assertIn("''", refs.house_clause(["a'b"]))

    def test_no_patterns_excludes_nothing_silently(self):
        self.assertEqual(refs.house_clause([]), "false")

    def test_three_lines_in_order(self):
        out = "h2|4|2|1\nh7|0|0|0\ncli|3|3|2\n"
        lines = refs.format_rows(out)
        self.assertEqual(len(lines), 3)
        self.assertTrue(lines[0].startswith("h2: 4 outside sign-ups"))
        self.assertTrue(lines[2].startswith("cli: 3"))

    def _run_main(self, patterns_ok=True):
        url = "postgresql://ro_user:s3cr%40t@db.example.test:6543/appdb?sslmode=verify-full"
        calls = []

        def fake_run(cmd, **kw):
            calls.append((cmd, kw))
            if cmd[0] == "security":
                return mock.Mock(stdout=url + "\n", returncode=0)
            return mock.Mock(stdout="h2|1|1|1\nh7|0|0|0\ncli|0|0|0\n", returncode=0)

        opener = mock.mock_open(read_data="%@house.test\n") if patterns_ok else mock.Mock(side_effect=OSError)
        with mock.patch.object(refs.subprocess, "run", fake_run), mock.patch("builtins.open", opener), \
                mock.patch("builtins.print"):
            rc = refs.main()
        return rc, calls

    def test_url_and_password_not_in_argv_sql_on_stdin_read_only(self):
        rc, calls = self._run_main()
        self.assertEqual(rc, 0)
        cmd, kw = calls[-1]
        self.assertNotIn("s3cr", " ".join(cmd))
        self.assertFalse(any("postgresql://" in a or "-c" == a for a in cmd))
        self.assertIn("with t(ref)", kw["input"])
        env = kw["env"]
        self.assertEqual((env["PGHOST"], env["PGPORT"], env["PGUSER"], env["PGDATABASE"]),
                         ("db.example.test", "6543", "ro_user", "appdb"))
        self.assertEqual(env["PGPASSWORD"], "s3cr@t")
        self.assertEqual(env["PGSSLMODE"], "verify-full")
        self.assertIn("default_transaction_read_only=on", env["PGOPTIONS"])

    def test_sslmode_defaults_to_require(self):
        self.assertEqual(refs.pg_env("postgresql://u:p@h/d")["PGSSLMODE"], "require")

    def test_missing_patterns_file_fails(self):
        rc, calls = self._run_main(patterns_ok=False)
        self.assertEqual(rc, 1)
        self.assertEqual([c[0][0] for c in calls], ["security"])


if __name__ == "__main__":
    unittest.main()
