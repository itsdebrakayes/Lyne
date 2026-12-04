"""The anomaly insight carries facts the admin words for each sector. No DB.

Run: python -m unittest discover -s tests
"""
import os
import sys
import unittest

import pandas as pd

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from scripts.detect_operational_anomalies import METRICS, build_insights


def branch_days(days=30, spike_wait=None):
    """One branch, a steady month, and optionally one long wait on the last day."""
    dates = pd.date_range("2026-11-01", periods=days, freq="D")
    rows = []
    for n, d in enumerate(dates):
        rows.append({
            "business_id": "biz-1", "business_name": "Lignum Bank",
            "branch_id": "br-1", "branch_name": "Kingston - Cross Roads",
            "date": d,
            "volume": 100.0,
            "avg_wait": float(spike_wait if (spike_wait and n == days - 1) else 20 + (n % 3) - 1),
            "avg_service": 12.0,
            "no_show_rate": 8.0,
            "completion_rate": 90.0,
        })
    return pd.DataFrame(rows)


class AnomalyFactsTests(unittest.TestCase):
    def test_metric_keys_are_the_ones_the_admin_words(self):
        # apps/admin-desktop/src/dashboard/anomalyWords.ts has one entry per key.
        self.assertEqual(
            {key for key, _, _ in METRICS},
            {"avg_wait", "avg_service", "no_show_rate", "volume", "completion_rate"},
        )

    def test_an_anomaly_carries_the_facts(self):
        insights, _, _ = build_insights(branch_days(spike_wait=60))
        anomalies = insights[0]["insight_data"]["anomalies"]
        self.assertEqual(len(anomalies), 1)
        a = anomalies[0]
        self.assertEqual(a["metric_key"], "avg_wait")
        self.assertEqual(a["branch_name"], "Kingston - Cross Roads")
        self.assertEqual(a["date"], "2026-11-30")
        self.assertEqual(a["value"], 60.0)
        self.assertAlmostEqual(a["expected"], 21.3, places=1)
        self.assertGreater(a["z_score"], 2)
        self.assertIn(a["severity"], ("warning", "critical"))

    def test_a_steady_branch_has_none(self):
        insights, _, _ = build_insights(branch_days())
        self.assertEqual(insights[0]["insight_data"]["anomalies"], [])


if __name__ == "__main__":
    unittest.main()
