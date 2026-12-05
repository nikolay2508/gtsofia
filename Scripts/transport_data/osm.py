"""OpenStreetMap stop-name enrichment.

The OSM query and public stop-code matching intentionally follow the
sofiatraffic-schedules project by Dimitar (scripts/02-stops.js). The
last-known-good snapshot is stored separately from the generated GTFS stops
so a failed or partial Overpass response cannot erase OSM names.
"""
import json
import urllib.request
from urllib.parse import urlencode

from .config import (
    OSM_URL,
    OSM_NETWORK_NAME,
    OSM_STOP_TYPES,
    OSM_SNAPSHOT_FILE,
    DATA_DIR,
    normalize,
    normalize_osm_stop_code,
    normalize_gtfs_stop_code,
)



def transliterate(text):
    """Match the Bulgarian-to-Latin transliteration in Dimitar's script."""
    cyrillic = "А,Б,В,Г,Д,Е,Ж,З,И,Й,К,Л,М,Н,О,П,Р,С,Т,У,Ф,Х,Ц,Ч,Ш,Щ,Ъ,Ь,Ю,Я".split(",")
    latin = "A,B,V,G,D,E,ZH,Z,I,Y,K,L,M,N,O,P,R,S,T,U,F,H,TS,CH,SH,SHT,A,A,YU,YA".split(",")
    if len(cyrillic) != len(latin):
        raise ValueError("Cyrillic and Latin transliteration tables must have equal length")

    result = []
    for char in str(text or ""):
        index = cyrillic.index(char.upper()) if char.upper() in cyrillic else -1
        if index < 0:
            result.append(char)
            continue
        replacement = latin[index]
        result.append(replacement.lower() if char == char.lower() else replacement)
    return "".join(result)


def fetch_osm_stops():
    """Fetch public transport stop names from OSM using Dimitar's query."""

    elements = "".join(
        f'node[{transport_type}=yes][public_transport={public_transport}]'
        f'[ref][network="{OSM_NETWORK_NAME}"];'
        for transport_type, public_transport in OSM_STOP_TYPES
    )
    # Keep the query semantics used in scripts/02-stops.js. For nodes,
    # `out geom` includes both tags and coordinates needed by that project.
    query = (
        "[out:json][timeout:25];"
        f"({elements});"
        "out geom;"
    )
    request = urllib.request.Request(
        OSM_URL,
        data=urlencode({"data": query}).encode("utf-8"),
        headers={
            "User-Agent": "GTSofia transport data generator",
            "Content-Type": "application/x-www-form-urlencoded",
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(request, timeout=70) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except Exception as error:
        # None means the request failed. The pipeline can then retain the
        # last known-good snapshot instead of replacing it with GTFS names.
        print(f"WARNING: Could not fetch OSM stop names: {error}")
        return None

    if not isinstance(payload, dict) or not isinstance(payload.get("elements"), list):
        print("WARNING: Overpass returned an unexpected response; keeping the previous OSM snapshot.")
        return None

    elements = payload["elements"]

    # Preserve the same public-code precedence as the reference project.
    # Since query results are ordered subway -> tram -> bus -> trolleybus,
    # this stable priority keeps platform records after stop positions when
    # multiple OSM objects share a public stop code.
    priority = {
        "station": 0,
        "stop_position": 1,
        "platform": 2,
    }
    elements.sort(
        key=lambda element: priority.get(
            normalize((element.get("tags") or {}).get("public_transport")),
            99,
        )
    )

    result = {}

    for element in elements:
        tags = element.get("tags") or {}
        code = normalize_osm_stop_code(tags)

        if not code:
            continue

        name = normalize(tags.get("name") or tags.get("name:bg"))
        name_en = normalize(tags.get("name:en")) or transliterate(name)

        # Match the reference project's OSM tag interpretation. Keep
        # nameless OSM records too: GTFS supplies the display-name fallback.
        result[code] = {
            "osm_stop_name": name,
            "osm_stop_name_en": name_en,
            "osm_short_name_bg": normalize(tags.get("short_name:bg")),
            "osm_short_name_en": normalize(tags.get("short_name:en")),
            "osm_full_name_bg": normalize(tags.get("full_name:bg")),
            "osm_full_name_en": normalize(tags.get("full_name:en")),
            "osm_local_ref": normalize(tags.get("local_ref")),
            "osm_metro_ref": normalize(tags.get("local_ref:metro")),
            "osm_request_stop": normalize(tags.get("request_stop")).lower() == "yes",
            "osm_type": normalize(element.get("type")),
            "osm_id": normalize(element.get("id")),
        }

    print(f"OSM stops with public refs: {len(result)}")
    return result


def previous_osm_stops_from_rows(stops_rows):
    """Build a canonical OSM lookup from a generated stops.json snapshot."""

    previous = {}
    osm_fields = (
        "osm_stop_name", "osm_stop_name_en",
        "osm_short_name_bg", "osm_short_name_en",
        "osm_full_name_bg", "osm_full_name_en",
        "osm_local_ref", "osm_metro_ref",
        "osm_request_stop", "osm_type", "osm_id",
    )

    for row in stops_rows or []:
        if not isinstance(row, dict):
            continue

        code = normalize_gtfs_stop_code(row)
        if not code:
            continue

        record = {field: row.get(field) for field in osm_fields if field in row}
        has_osm_metadata = any(
            value not in (None, "", False)
            for field, value in record.items()
            if field != "osm_stop_name"
        )
        if not normalize(row.get("osm_stop_name")) and not has_osm_metadata:
            continue

        if "osm_stop_name" in record:
            record["osm_stop_name"] = normalize(record["osm_stop_name"])
        previous[code] = record

    return previous


def merge_osm_stop_snapshots(current_osm_stops, previous_osm_stops):
    """Merge a fresh OSM response over the last known-good OSM snapshot.

    OSM responses can be partial when an Overpass mirror is under load.
    Missing records therefore retain their previous names. Fresh named records
    always take precedence. A nameless fresh record also keeps a previous name
    when one exists, avoiding mass regressions from incomplete OSM responses.
    """

    merged = {
        key: dict(value)
        for key, value in (previous_osm_stops or {}).items()
        if key and isinstance(value, dict)
    }

    for key, fresh_value in (current_osm_stops or {}).items():
        if not key or not isinstance(fresh_value, dict):
            continue

        previous_value = merged.get(key, {})
        record = {**previous_value, **fresh_value}

        if (
            not normalize(fresh_value.get("osm_stop_name"))
            and normalize(previous_value.get("osm_stop_name"))
        ):
            record["osm_stop_name"] = previous_value["osm_stop_name"]

        merged[key] = record

    return merged


def load_previous_osm_stops():
    """Load the dedicated last-known-good OSM snapshot, then legacy stops.json."""

    if OSM_SNAPSHOT_FILE.exists():
        try:
            with OSM_SNAPSHOT_FILE.open("r", encoding="utf-8") as file:
                snapshot = json.load(file)
            records = snapshot.get("stops", snapshot) if isinstance(snapshot, dict) else {}
            if isinstance(records, dict):
                return {
                    normalize(code): dict(value)
                    for code, value in records.items()
                    if normalize(code) and isinstance(value, dict)
                }
        except (OSError, ValueError, TypeError) as error:
            print(f"WARNING: Could not read dedicated OSM snapshot: {error}")

    # Backward compatibility: older versions kept the only copy of OSM names
    # inside data/stops.json.
    path = DATA_DIR / "stops.json"
    if not path.exists():
        return {}

    try:
        with path.open("r", encoding="utf-8") as file:
            rows = json.load(file)
    except (OSError, ValueError) as error:
        print(f"WARNING: Could not read previous stop-name snapshot: {error}")
        return {}

    return previous_osm_stops_from_rows(rows)


def enrich_stops_with_osm(stops_data, osm_stops):
    """Apply Dimitar's code-based OSM-first merge with GTFS fallback."""

    enriched = []

    for original in stops_data:
        row = dict(original)
        gtfs_name = normalize(row.get("stop_name"))
        row["gtfs_stop_name"] = gtfs_name

        # Exact equivalent of 02-stops.js:
        # metro -> stop_id ("M..."); surface transport -> stop_code padded to 4.
        code = normalize_gtfs_stop_code(row)
        osm = (osm_stops or {}).get(code, {}) if code else {}
        osm_name = normalize(osm.get("osm_stop_name"))

        row.update(osm)
        row["osm_stop_name"] = osm_name
        row["stop_name"] = osm_name or gtfs_name
        row["stop_name_source"] = "osm" if osm_name else "gtfs"

        enriched.append(row)

    return enriched
