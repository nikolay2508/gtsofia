import importlib.util
import json
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs

ROOT = Path(__file__).resolve().parents[1]
MODULE_PATH = ROOT / "Scripts" / "generate_transport_data.py"
SPEC = importlib.util.spec_from_file_location("gtsofia_transport_generator", MODULE_PATH)
GENERATOR = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(GENERATOR)


class OSMStopNameTests(unittest.TestCase):
    def test_checked_in_stop_snapshot_has_osm_first_names(self):
        snapshot = ROOT / "data" / "stops.json"
        with snapshot.open("r", encoding="utf-8") as file:
            rows = json.load(file)

        osm_named = [
            row for row in rows
            if row.get("stop_name_source") == "osm"
            and row.get("osm_stop_name")
            and row.get("stop_name") == row.get("osm_stop_name")
        ]

        # Prevent a failed Overpass fetch from silently committing a full
        # GTFS-only snapshot in place of the existing OSM-first names.
        self.assertGreaterEqual(len(osm_named), 3000)

    def test_osm_stop_codes_follow_public_code_convention(self):
        self.assertEqual(
            GENERATOR.normalize_osm_stop_code({"ref": "328", "bus": "yes"}),
            "0328",
        )
        self.assertEqual(
            GENERATOR.normalize_osm_stop_code(
                {"ref": "18", "subway": "yes", "railway": "station"}
            ),
            "M18",
        )
        self.assertEqual(
            GENERATOR.normalize_osm_stop_code({"ref": "", "bus": "yes"}),
            "",
        )

    def test_osm_name_wins_and_gtfs_name_is_preserved(self):
        stops = GENERATOR.enrich_stops_with_osm(
            [
                {
                    "stop_id": "0328",
                    "stop_code": "0328",
                    "stop_name": "БУЛ. К. ВЕЛИЧКОВ",
                    "location_type": "0",
                }
            ],
            {
                "0328": {
                    "osm_stop_name": "бул. К. Величков",
                    "osm_stop_name_en": "bul. K. Velichkov",
                    "osm_local_ref": "1",
                }
            },
        )

        self.assertEqual(stops[0]["stop_name"], "бул. К. Величков")
        self.assertEqual(stops[0]["osm_stop_name"], "бул. К. Величков")
        self.assertEqual(stops[0]["gtfs_stop_name"], "БУЛ. К. ВЕЛИЧКОВ")
        self.assertEqual(stops[0]["stop_name_source"], "osm")
        self.assertEqual(stops[0]["osm_local_ref"], "1")

    def test_missing_osm_name_falls_back_to_gtfs(self):
        stops = GENERATOR.enrich_stops_with_osm(
            [
                {
                    "stop_id": "9999",
                    "stop_code": "9999",
                    "stop_name": "GTFS резервно име",
                    "location_type": "0",
                }
            ],
            {
                "9999": {
                    "osm_stop_name": "",
                    "osm_local_ref": "A",
                }
            },
        )

        self.assertEqual(stops[0]["stop_name"], "GTFS резервно име")
        self.assertEqual(stops[0]["gtfs_stop_name"], "GTFS резервно име")
        self.assertEqual(stops[0]["stop_name_source"], "gtfs")

    def test_previous_osm_names_survive_failed_overpass_request(self):
        previous = GENERATOR.previous_osm_stops_from_rows(
            [
                {
                    "stop_id": "0328",
                    "stop_code": "0328",
                    "osm_stop_name": "бул. К. Величков",
                    "osm_stop_name_en": "K. Velichkov Blvd",
                    "gtfs_stop_name": "БУЛ. К. ВЕЛИЧКОВ",
                }
            ]
        )
        merged = GENERATOR.merge_osm_stop_snapshots(None, previous)
        stops = GENERATOR.enrich_stops_with_osm(
            [
                {
                    "stop_id": "0328",
                    "stop_code": "0328",
                    "stop_name": "БУЛ. К. ВЕЛИЧКОВ",
                }
            ],
            merged,
        )

        self.assertEqual(stops[0]["stop_name"], "бул. К. Величков")
        self.assertEqual(stops[0]["stop_name_source"], "osm")
        self.assertEqual(stops[0]["gtfs_stop_name"], "БУЛ. К. ВЕЛИЧКОВ")

    def test_partial_osm_response_keeps_previous_names_for_missing_stops(self):
        previous = GENERATOR.previous_osm_stops_from_rows(
            [
                {"stop_id": "0328", "stop_code": "0328", "osm_stop_name": "OSM старо име"},
                {"stop_id": "0329", "stop_code": "0329", "osm_stop_name": "OSM име 2"},
            ]
        )
        merged = GENERATOR.merge_osm_stop_snapshots(
            {"0328": {"osm_stop_name": "OSM обновено име"}},
            previous,
        )

        self.assertEqual(merged["0328"]["osm_stop_name"], "OSM обновено име")
        self.assertEqual(merged["0329"]["osm_stop_name"], "OSM име 2")

    def test_nameless_partial_osm_record_does_not_erase_previous_name(self):
        previous = {"0328": {"osm_stop_name": "OSM име"}}
        merged = GENERATOR.merge_osm_stop_snapshots(
            {"0328": {"osm_stop_name": "", "osm_local_ref": "A"}},
            previous,
        )

        self.assertEqual(merged["0328"]["osm_stop_name"], "OSM име")
        self.assertEqual(merged["0328"]["osm_local_ref"], "A")

    def test_osm_terminal_stop_name_wins_over_gtfs_headsign(self):
        stops, stops_by_id = GENERATOR.build_stops(
            GENERATOR.enrich_stops_with_osm(
                [
                    {
                        "stop_id": "0001",
                        "stop_code": "0001",
                        "stop_name": "GTFS начало",
                        "location_type": "0",
                    },
                    {
                        "stop_id": "0002",
                        "stop_code": "0002",
                        "stop_name": "GTFS край",
                        "location_type": "0",
                    },
                ],
                {
                    "0001": {"osm_stop_name": "OSM начало"},
                    "0002": {"osm_stop_name": "OSM край"},
                },
            )
        )

        name = GENERATOR.choose_direction_name(
            {
                "stops": ["0001", "0002"],
                "headsigns": ["GTFS направление", "GTFS направление"],
            },
            stops_by_id,
        )
        self.assertEqual(name, "OSM край")

    def test_gtfs_headsign_is_fallback_when_terminal_has_no_osm_name(self):
        _, stops_by_id = GENERATOR.build_stops(
            GENERATOR.enrich_stops_with_osm(
                [
                    {
                        "stop_id": "0002",
                        "stop_code": "0002",
                        "stop_name": "GTFS край",
                        "location_type": "0",
                    }
                ],
                {},
            )
        )

        name = GENERATOR.choose_direction_name(
            {"stops": ["0002"], "headsigns": ["GTFS направление"]},
            stops_by_id,
        )
        self.assertEqual(name, "GTFS направление")

    def test_gtfs_public_codes_match_dimitar_project(self):
        self.assertEqual(
            GENERATOR.normalize_gtfs_stop_code(
                {"stop_id": "M18", "stop_code": "18"}
            ),
            "M18",
        )
        self.assertEqual(
            GENERATOR.normalize_gtfs_stop_code(
                {"stop_id": "platform_328", "stop_code": "328"}
            ),
            "0328",
        )
        # Parent-station records without a public stop_code are not OSM stops.
        self.assertEqual(
            GENERATOR.normalize_gtfs_stop_code(
                {"stop_id": "0012", "stop_code": "", "location_type": "3"}
            ),
            "",
        )

    def test_osm_merge_uses_public_stop_code_not_arbitrary_stop_id(self):
        stops = GENERATOR.enrich_stops_with_osm(
            [
                {
                    "stop_id": "platform_328",
                    "stop_code": "328",
                    "stop_name": "GTFS име",
                },
                {
                    "stop_id": "0012",
                    "stop_code": "",
                    "stop_name": "Родителска спирка",
                    "location_type": "3",
                },
            ],
            {
                "0328": {"osm_stop_name": "OSM име"},
                "0012": {"osm_stop_name": "Не трябва да се прилага"},
            },
        )

        self.assertEqual(stops[0]["stop_name"], "OSM име")
        self.assertEqual(stops[0]["stop_name_source"], "osm")
        self.assertEqual(stops[1]["stop_name"], "Родителска спирка")
        self.assertEqual(stops[1]["stop_name_source"], "gtfs")

    def test_dedicated_osm_snapshot_is_loaded(self):
        previous = GENERATOR.load_previous_osm_stops()
        self.assertGreaterEqual(len(previous), 2800)
        self.assertEqual(
            previous["0729"]["osm_stop_name"],
            "Зала Фестивална",
        )

    def test_direction_snapshot_contains_osm_first_stop_aliases(self):
        snapshot = ROOT / "data" / "directions.json"
        with snapshot.open("r", encoding="utf-8") as file:
            directions = json.load(file)

        osm_named = [
            stop
            for route_directions in directions.values()
            for direction in route_directions.values()
            for stop in direction.get("stops", [])
            if stop.get("osm_name")
            and stop.get("name") == stop.get("osm_name")
        ]
        self.assertGreaterEqual(len(osm_named), 3000)

    def test_english_osm_name_falls_back_to_dimitar_transliteration(self):
        self.assertEqual(
            GENERATOR.transliterate("Западен парк"),
            "Zapaden park",
        )

    def test_overpass_query_and_result_mapping_follow_dimitar_source(self):
        class FakeResponse:
            def __init__(self, payload):
                self.payload = payload

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc_value, traceback):
                return False

            def read(self):
                return json.dumps(self.payload, ensure_ascii=False).encode("utf-8")

        payload = {
            "elements": [
                {
                    "type": "node",
                    "id": 1001,
                    "lat": 42.7,
                    "lon": 23.3,
                    "tags": {
                        "bus": "yes",
                        "public_transport": "platform",
                        "ref": "328",
                        "network": "Градски транспорт София",
                        "name": "бул. К. Величков",
                    },
                },
                {
                    "type": "node",
                    "id": 1002,
                    "lat": 42.6,
                    "lon": 23.4,
                    "tags": {
                        "subway": "yes",
                        "public_transport": "station",
                        "ref": "18",
                        "network": "Градски транспорт София",
                        "name": "Младост 3",
                    },
                },
            ]
        }

        with patch("urllib.request.urlopen", return_value=FakeResponse(payload)) as mocked:
            result = GENERATOR.fetch_osm_stops()

        request = mocked.call_args.args[0]
        query = parse_qs(request.data.decode("utf-8"))["data"][0]
        self.assertIn("[out:json][timeout:25];", query)
        self.assertIn(
            'node[bus=yes][public_transport=platform][ref][network="Градски транспорт София"];',
            query,
        )
        self.assertIn("out geom;", query)
        self.assertEqual(result["0328"]["osm_stop_name"], "бул. К. Величков")
        self.assertEqual(result["M18"]["osm_stop_name"], "Младост 3")
        self.assertEqual(result["M18"]["osm_stop_name_en"], "Mladost 3")


if __name__ == "__main__":
    unittest.main()
