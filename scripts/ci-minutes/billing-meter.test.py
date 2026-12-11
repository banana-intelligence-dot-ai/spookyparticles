"""Run: python3 -I scripts/ci-minutes/billing-meter.test.py (the file name has dots and a dash, so no module discovery)."""
import datetime as dt
import importlib.util
import os
import unittest

spec = importlib.util.spec_from_file_location(
    "bm", os.path.join(os.path.dirname(os.path.abspath(__file__)), "billing-meter.py"))
bm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bm)

TODAY = dt.date(2026, 12, 10)


def item(day, minutes, net=0.0, product="actions", unit="Minutes", month=12):
    return {"date": f"2026-{month:02d}-{day:02d}T01:00:00Z", "product": product, "unitType": unit, "quantity": minutes,
            "pricePerUnit": 0.006, "grossAmount": minutes * 0.006, "discountAmount": 0.0, "netAmount": net}


def steady(days=range(1, 11), m=80):
    return [item(d, m) for d in days]


class Meter(unittest.TestCase):
    def test_ok_steady(self):
        r = bm.evaluate(steady(), TODAY)
        self.assertEqual(r["status"], "OK")
        self.assertEqual(r["note"], "800 min, $0.00 of $10, pace 80/day")

    def test_rule_a_net_spend(self):
        self.assertEqual(bm.evaluate(steady() + [item(2, 10, net=7.99)], TODAY)["status"], "OK")
        r = bm.evaluate(steady() + [item(2, 10, net=8.0)], TODAY)
        self.assertEqual(r["status"], "FAIL")
        self.assertIn("80% of the $10 cap", r["note"])

    def test_rule_b_projection(self):
        # 300/day: 3000 so far + 300*21 = 9300 > 3000 + 1667
        r = bm.evaluate(steady(m=300), TODAY)
        self.assertEqual(r["status"], "FAIL")
        self.assertIn("on pace for", r["note"])

    def test_rule_b_under(self):
        # 130/day: 1300 + 130*21 = 4030 < 3000 + 10/0.008 = 4250
        self.assertEqual(bm.evaluate(steady(m=130), TODAY)["status"], "OK")

    def test_cap_uses_explicit_price(self):
        # 4650 total: over 4250 at 0.008, under 4667 at 0.006
        self.assertEqual(bm.evaluate(steady(m=150), TODAY)["status"], "FAIL")
        self.assertEqual(bm.evaluate(steady(m=150), TODAY, price=0.006)["status"], "OK")
        odd = [dict(i, pricePerUnit=0.001) for i in steady(m=150)]
        self.assertEqual(bm.evaluate(odd, TODAY)["status"], "FAIL")  # price in the data is ignored

    def test_projection_counts_today_at_pace(self):
        # 9 days of 100 plus a partial today of 10: 900 + 100 * 22 days (Dec 10 to 31) = 3100
        r = bm.evaluate(steady(range(1, 10), m=100) + [item(10, 10)], TODAY, included=99999)
        self.assertEqual(r["projected"], 3100)

    def test_pace_excludes_partial_today(self):
        # a big partial day today must not feed the pace
        r = bm.evaluate(steady(range(1, 10), m=60) + [item(10, 900)], TODAY, included=99999)
        self.assertEqual(r["pace"], 60)

    def test_pace_crosses_month_boundary(self):
        today = dt.date(2026, 12, 2)
        items = [item(30, 90, month=11), item(29, 90, month=11), item(1, 90), item(2, 5)]
        self.assertEqual(bm.evaluate(items, today)["pace"], 90)
        self.assertEqual(bm.evaluate(items, today)["minutes"], 95)

    def test_spike_mean_crosses_month_boundary(self):
        # Dec 1 spike of 300 against a Nov 24-30 mean of 100: 3x, trips; Nov days must count
        today = dt.date(2026, 12, 1)
        items = [item(d, 100, month=11) for d in range(24, 31)] + [item(1, 300)]
        r = bm.evaluate(items, today, included=99999)
        self.assertEqual(r["status"], "FAIL")
        self.assertIn("3.0x", r["note"])
        self.assertEqual(bm.evaluate(items[:-1] + [item(1, 190)], today, included=99999)["status"], "OK")

    def test_rule_c_spike_today(self):
        r = bm.evaluate(steady(range(1, 10)) + [item(10, 200)], TODAY, included=99999)
        self.assertEqual(r["status"], "FAIL")
        self.assertIn("today 200 min", r["note"])

    def test_rule_c_spike_yesterday(self):
        r = bm.evaluate(steady(range(1, 9)) + [item(9, 200)], TODAY, included=99999)
        self.assertEqual(r["status"], "FAIL")
        self.assertIn("yesterday", r["note"])

    def test_rule_c_floor(self):
        # 12x the mean but under 100 minutes: no trip
        r = bm.evaluate(steady(range(1, 10), m=5) + [item(10, 60)], TODAY)
        self.assertEqual(r["status"], "OK")

    def test_rule_c_just_under_2x(self):
        r = bm.evaluate(steady(range(1, 10), m=100) + [item(10, 199)], TODAY, included=99999)
        self.assertEqual(r["status"], "OK")

    def test_ignores_other_products_and_storage(self):
        extra = [item(10, 5000, product="copilot"), item(10, 0.1, unit="GigabyteHours")]
        self.assertEqual(bm.evaluate(steady() + extra, TODAY)["minutes"], 800)

    def test_hourly_items_sum_per_day(self):
        self.assertEqual(bm.evaluate([item(10, 60), item(10, 60)], TODAY)["per_day"]["2026-12-10"], 120)

    def test_dec_shape(self):
        mins = {1: 125, 2: 44, 3: 179, 4: 354, 5: 3, 6: 4, 7: 53, 8: 507, 9: 1137, 10: 1357}
        items = [item(d, m, net=(10.0 if d == 10 else 0)) for d, m in mins.items()]
        self.assertEqual(bm.evaluate(items, TODAY)["status"], "FAIL")


if __name__ == "__main__":
    unittest.main()
