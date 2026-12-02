import copy
import hashlib
import tempfile
import unittest
from pathlib import Path
from order_flow_bridge import export_snapshot, snapshot_exports


def fixture():
    source = {"url": "https://example.test/PTT.csv", "frequency": "1wk", "dateSemantics": "WEEK_START",
              "priceBasis": "YAHOO_ADJUSTED_PROXY_UNVERIFIED", "independentVerification": False,
              "sha256": "b" * 64, "commit": "a" * 40, "retrievedAt": "2026-12-02T10:00:00Z"}
    bars = [dict(date=d, open=10, high=12, low=9, close=11, adjustedClose=11, volume=100) for d in ("2026-11-23", "2026-11-30")]
    return {"schemaVersion": "gii-thai-board/v1", "generatedAt": "2026-12-02T12:00:00Z", "live": False,
            "gii": dict(decision="RESEARCH_ONLY", productionEnabled=False, pointInTimeEligible=False, ordersEnabled=False),
            "assets": [dict(symbol="PTT", market="SET", frequency="1wk", source=source, bars=bars)]}


class BridgeTests(unittest.TestCase):
    def test_exports_parser_compatible_csv_and_distinct_hashes(self):
        record = snapshot_exports(fixture())[0]
        self.assertEqual(record["rows"], 2)
        self.assertTrue(record["csv"].startswith("Date,Open,High,Low,Close,Adj Close,Volume\n"))
        self.assertEqual(record["csv_sha256"], hashlib.sha256(record["csv"].encode()).hexdigest())
        self.assertEqual(record["source_sha256"], "b" * 64)

    def test_rejects_promoted_production_signal(self):
        sample = fixture()
        sample["gii"]["productionEnabled"] = True
        with self.assertRaises(ValueError): snapshot_exports(sample)

    def test_rejects_daily_to_weekly_relabeling(self):
        sample = fixture()
        sample["assets"][0]["frequency"] = "1d"
        with self.assertRaises(ValueError): snapshot_exports(sample)

    def test_rejects_duplicate_dates_and_symbols(self):
        for duplicate_symbol in (False, True):
            sample = fixture()
            if duplicate_symbol: sample["assets"].append(copy.deepcopy(sample["assets"][0]))
            else: sample["assets"][0]["bars"][1]["date"] = "2026-11-23"
            with self.assertRaises(ValueError): snapshot_exports(sample)

    def test_rejects_nan_and_impossible_ohlc(self):
        for key, value in (("volume", float("nan")), ("close", 20)):
            sample = fixture()
            sample["assets"][0]["bars"][0][key] = value
            with self.assertRaises(ValueError): snapshot_exports(sample)

    def test_rejects_unpinned_source(self):
        sample = fixture()
        sample["assets"][0]["source"]["commit"] = "main"
        with self.assertRaises(ValueError): snapshot_exports(sample)

    def test_export_preserves_research_gate(self):
        with tempfile.TemporaryDirectory() as out:
            manifest = export_snapshot(fixture(), out)
            self.assertEqual(manifest["validation"], "BRIDGE_SCHEMA_VALIDATED")
            self.assertFalse(manifest["production_enabled"])
            self.assertTrue((Path(out) / "PTT.csv").is_file())
            self.assertTrue((Path(out) / "manifest.json").is_file())

    def test_uses_bangkok_date_across_utc_midnight(self):
        sample = fixture()
        sample["generatedAt"] = "2026-11-29T18:00:00Z"
        sample["assets"][0]["source"]["retrievedAt"] = "2026-11-29T17:30:00Z"
        self.assertEqual(snapshot_exports(sample)[0]["rows"], 2)


if __name__ == "__main__":
    unittest.main()
