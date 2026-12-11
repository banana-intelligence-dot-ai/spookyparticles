#!/usr/bin/env python3
"""Actions spend meter. Run with: python3 -I billing-meter.py

Reads the org's Actions billing usage for the current month with the machine's gh login
(GET /organizations/<org>/settings/billing/usage), keeps product == "actions", and prints
two lines: the status (OK or FAIL) and one plain note. Exit code 0 for OK, 1 for FAIL, 2 for
an error (the status line is then FAIL with a "meter error" note).

Settings come from the environment (run-meter.sh loads them from the env file):
  PAID_CAP_USD   money cap for paid Actions use, default 10
  WARN_PERCENT   fail when net spend reaches this share of the cap, default 80
  INCLUDED_MIN   free minutes in the plan, default 3000
  PRICE_PER_MIN_USD  price of a paid Linux minute, default 0.008 (never taken from the data)
  METER_ORG      default banana-intelligence-dot-ai
  METER_DAYS     set to 1 to print a third line with minutes per day
The check-in link is never read or printed here; run-meter.sh sends the ping.
"""
import datetime as dt
import json
import os
import subprocess
import sys

ORG_DEFAULT = "banana-intelligence-dot-ai"
FLOOR_MIN = 100  # a day under this never counts as a spike
SPIKE_X = 2.0
DEFAULT_PRICE = 0.008  # USD per Linux minute, the list rate; set PRICE_PER_MIN_USD to change


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def summarize(items, month_start):
    """Return minutes per day (date -> minutes, any month in the data) and this month's gross and net dollars."""
    per_day = {}
    gross = net = 0.0
    for it in items:
        if it.get("product") != "actions":
            continue
        day = dt.date.fromisoformat(str(it["date"])[:10])
        if day >= month_start:
            gross += _num(it.get("grossAmount"))
            net += _num(it.get("netAmount"))
        if it.get("unitType") == "Minutes":
            per_day[day] = per_day.get(day, 0.0) + _num(it.get("quantity"))
    return per_day, gross, net


def evaluate(items, today, cap=10.0, warn_pct=80.0, included=3000.0, price=DEFAULT_PRICE):
    """items: usage items for the previous and the current month. All days are UTC."""
    month_start = today.replace(day=1)
    per_day, gross, net = summarize(items, month_start)
    minutes = sum(m for d, m in per_day.items() if month_start <= d <= today)

    def day(d):
        return per_day.get(d, 0.0)

    # Pace: the last 3 complete UTC days, never today's partial day, across the month boundary.
    pace = sum(day(today - dt.timedelta(days=i)) for i in (1, 2, 3)) / 3.0
    next_month = (month_start + dt.timedelta(days=32)).replace(day=1)
    days_left = (next_month - today).days  # today through month end, counting today
    projected = minutes - day(today) + pace * days_left
    allowed = included + cap / price
    reasons = []

    if net >= cap * warn_pct / 100.0:
        reasons.append(f"net ${net:.2f} is {net / cap * 100:.0f}% of the ${cap:g} cap")
    if projected > allowed:
        reasons.append(f"on pace for {projected:,.0f} min, over the {allowed:,.0f} min the cap allows")
    for label, d in (("today", today), ("yesterday", today - dt.timedelta(days=1))):
        # trailing 7 complete days before d, across the month boundary
        mean = sum(day(d - dt.timedelta(days=i)) for i in range(1, 8)) / 7.0
        m = day(d)
        if m >= FLOOR_MIN and m >= SPIKE_X * mean:
            if mean:
                reasons.append(f"{label} {m:,.0f} min is {m / mean:.1f}x the 7-day mean {mean:,.0f}")
            else:
                reasons.append(f"{label} {m:,.0f} min after a quiet week")

    summary = f"{minutes:,.0f} min, ${net:.2f} of ${cap:g}, pace {pace:,.0f}/day"
    note = summary + ("; " + "; ".join(reasons) if reasons else "")
    return {
        "status": "FAIL" if reasons else "OK",
        "note": note[:200],
        "minutes": minutes,
        "gross": gross,
        "net": net,
        "pace": pace,
        "projected": projected,
        "per_day": {d.isoformat(): m for d, m in sorted(per_day.items()) if d >= month_start},
    }


def fetch(org, today):
    """This month's items plus the previous month's, so pace and spikes work early in a month."""
    prev = today.replace(day=1) - dt.timedelta(days=1)
    items = []
    for d in (prev, today):
        path = f"/organizations/{org}/settings/billing/usage?year={d.year}&month={d.month}"
        out = subprocess.run(["gh", "api", path], capture_output=True, text=True, timeout=60)
        if out.returncode != 0:
            raise RuntimeError("gh api failed: " + (out.stderr.strip().splitlines() or ["unknown"])[-1][:100])
        items += json.loads(out.stdout).get("usageItems", [])
    return items


def main():
    today = dt.datetime.now(dt.timezone.utc).date()
    try:
        cap = float(os.environ.get("PAID_CAP_USD") or 10)
        warn = float(os.environ.get("WARN_PERCENT") or 80)
        included = float(os.environ.get("INCLUDED_MIN") or 3000)
        price = float(os.environ.get("PRICE_PER_MIN_USD") or DEFAULT_PRICE)
        res = evaluate(fetch(os.environ.get("METER_ORG") or ORG_DEFAULT, today), today, cap, warn, included, price)
    except Exception as e:  # a broken meter must fail loudly, not stay silent
        print("FAIL")
        print(f"meter error: {e}"[:200])
        return 2
    print(res["status"])
    print(res["note"])
    if os.environ.get("METER_DAYS"):
        print(" ".join(f"{k[8:]}:{v:.0f}" for k, v in res["per_day"].items()))
    return 0 if res["status"] == "OK" else 1


if __name__ == "__main__":
    sys.exit(main())
