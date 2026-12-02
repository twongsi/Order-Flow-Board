"""Import Order Flow Thai research snapshots through GII's existing weekly CSV parser.

Only standard-library dependencies. No trading, production DB, notification or schedule changes.
Example:
 python integrations/gii/order_flow_bridge.py --input public/data/thai-snapshot.json \
   --out /tmp/gii-weekly --gii-root /path/to/global-investment-intelligence
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import importlib
import io
import json
import math
from pathlib import Path
import re
import sys
from datetime import date, datetime, timedelta, timezone
from urllib.parse import urlparse
from urllib.request import Request, urlopen

MAX_BYTES = 5_000_000
SYMBOL = re.compile(r"^[A-Z0-9][A-Z0-9_.&-]{0,19}$")


def _number(value, *, positive=True):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("finite numeric OHLCV required")
    if value < 0 or (positive and value == 0):
        raise ValueError("invalid OHLCV sign")
    return value


def _aware(value):
    if not isinstance(value, str):
        raise ValueError("timezone-aware timestamp required")
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("timezone-aware timestamp required")
    return parsed


def snapshot_exports(snapshot):
    """Validate everything before writing. Source hashes remain distinct from exported CSV hashes."""
    if snapshot.get("schemaVersion") != "gii-thai-board/v1" or snapshot.get("live") is not False:
        raise ValueError("expected non-live gii-thai-board/v1 snapshot")
    gate = snapshot.get("gii", {})
    if gate.get("decision") != "RESEARCH_ONLY" or any(gate.get(k) is not False for k in ("productionEnabled", "pointInTimeEligible", "ordersEnabled")):
        raise ValueError("research-only gates required")
    generated = _aware(snapshot.get("generatedAt"))
    assets = snapshot.get("assets")
    if not isinstance(assets, list) or not assets or len(assets) > 1000:
        raise ValueError("nonempty bounded assets required")
    records, seen_symbols = [], set()
    for asset in assets:
        symbol, source = asset.get("symbol", ""), asset.get("source", {})
        if not SYMBOL.fullmatch(symbol) or symbol in seen_symbols:
            raise ValueError("invalid or duplicate symbol")
        seen_symbols.add(symbol)
        if asset.get("market") not in ("SET", "mai"):
            raise ValueError("invalid Thai venue")
        if asset.get("frequency") != "1wk" or source.get("frequency") != "1wk" or source.get("dateSemantics") != "WEEK_START":
            raise ValueError("weekly import cannot accept daily or unlabeled data")
        if source.get("independentVerification") is not False:
            raise ValueError("source verification must not be overstated")
        if source.get("priceBasis") != "YAHOO_ADJUSTED_PROXY_UNVERIFIED":
            raise ValueError("unsupported GII weekly price basis")
        source_uri = source.get("url", "")
        if not source_uri.startswith("https://"):
            raise ValueError("source URL required")
        source_sha = source.get("sha256", "")
        source_commit = source.get("commit", "")
        if not re.fullmatch(r"[a-f0-9]{64}", source_sha) or not re.fullmatch(r"[a-f0-9]{40}", source_commit):
            raise ValueError("immutable source revision and hash required")
        if _aware(source.get("retrievedAt")) > generated:
            raise ValueError("snapshot predates retrieval")
        bars = asset.get("bars", [])
        if len(bars) < 2:
            raise ValueError("at least two weekly bars required")
        output = io.StringIO(newline="")
        writer = csv.writer(output, lineterminator="\n")
        writer.writerow(["Date", "Open", "High", "Low", "Close", "Adj Close", "Volume"])
        previous = None
        for bar in bars:
            dt = date.fromisoformat(bar["date"])
            if dt.weekday() != 0 or (previous is not None and dt <= previous):
                raise ValueError("strictly increasing Monday week starts required")
            if dt > generated.astimezone(timezone(timedelta(hours=7))).date():
                raise ValueError("future weekly bar")
            previous = dt
            op, hi, lo, cl, adj = [_number(bar[k]) for k in ("open", "high", "low", "close", "adjustedClose")]
            vol = _number(bar["volume"], positive=False)
            if hi + 1e-8 < max(op, lo, cl) or lo - 1e-8 > min(op, hi, cl):
                raise ValueError("inconsistent OHLC")
            writer.writerow([dt.isoformat(), op, hi, lo, cl, adj, vol])
        csv_text = output.getvalue()
        records.append({"symbol": symbol, "market": asset["market"], "rows": len(bars), "csv": csv_text,
                        "csv_sha256": hashlib.sha256(csv_text.encode()).hexdigest(), "source_uri": source_uri,
                        "source_sha256": source_sha, "source_commit": source_commit,
                        "source_retrieved_at": source["retrievedAt"], "frequency": "1wk",
                        "date_semantics": "WEEK_START", "price_basis": source["priceBasis"],
                        "licensing": "RESEARCH_ONLY", "point_in_time_eligible": False})
    return records


def export_snapshot(snapshot, output_dir, *, gii_root=None):
    records = snapshot_exports(snapshot)
    parser = None
    if gii_root is not None:
        package_root = Path(gii_root).resolve() / "src"
        if not (package_root / "gii" / "integrations" / "thai_quote.py").is_file():
            raise ValueError("gii-root must contain src/gii/integrations/thai_quote.py")
        sys.path.insert(0, str(package_root))
        parser = importlib.import_module("gii.integrations.thai_quote").parse_weekly_csv
        for record in records:
            parsed = parser(record["csv"], symbol=record["symbol"], source_id=record["source_uri"])
            if len(parsed.bars) != record["rows"] or parsed.date_semantics != "WEEK_START":
                raise ValueError("GII parser round-trip mismatch")
    output = Path(output_dir)
    output.mkdir(parents=True, exist_ok=True)
    for record in records:
        (output / f"{record['symbol']}.csv").write_text(record["csv"], encoding="utf-8")
    manifest = {"schema_version": "gii-weekly-bridge/v1", "source_schema": snapshot["schemaVersion"],
                "source_generated_at": snapshot["generatedAt"], "decision": "RESEARCH_ONLY",
                "production_enabled": False, "point_in_time_eligible": False,
                "validation": "GII_PARSER_VALIDATED" if parser else "BRIDGE_SCHEMA_VALIDATED",
                "gii_parser": "gii.integrations.thai_quote.parse_weekly_csv" if parser else None,
                "series": [{k: v for k, v in record.items() if k != "csv"} for record in records],
                "limitations": snapshot.get("limitations", [])}
    (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return manifest


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    source = ap.add_mutually_exclusive_group(required=True)
    source.add_argument("--input", type=Path)
    source.add_argument("--url", help="Read-only /api/thai URL; no login tokens in URLs")
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--gii-root", type=Path)
    args = ap.parse_args()
    if args.input:
        payload = args.input.read_bytes()
    else:
        url = urlparse(args.url)
        if url.username or url.password or url.scheme not in ("https", "http") or (url.scheme == "http" and url.hostname not in ("localhost", "127.0.0.1", "::1")):
            raise ValueError("use HTTPS or local HTTP without URL credentials")
        with urlopen(Request(args.url, headers={"Accept": "application/json"}), timeout=30) as response:
            payload = response.read(MAX_BYTES + 1)
    if len(payload) > MAX_BYTES:
        raise ValueError("snapshot exceeds 5 MB")
    manifest = export_snapshot(json.loads(payload), args.out, gii_root=args.gii_root)
    print(json.dumps({"validation": manifest["validation"], "symbols": len(manifest["series"]),
                      "rows": sum(x["rows"] for x in manifest["series"]), "output": str(args.out),
                      "decision": manifest["decision"]}))


if __name__ == "__main__":
    main()
