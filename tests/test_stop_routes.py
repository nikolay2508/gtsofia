import unittest

from Scripts.transport_data.stop_routes import build_stop_routes


class StopRouteIndexTests(unittest.TestCase):
    def test_builds_complete_normalized_stop_to_route_index(self):
        trips = [
            {"trip_id": "bus-trip", "route_id": "A50"},
            {"trip_id": "trolley-trip", "route_id": "TB1"},
            {"trip_id": "tram-trip", "route_id": "TM5"},
        ]
        stop_times = [
            {"trip_id": "bus-trip", "stop_id": "A0328"},
            {"trip_id": "bus-trip", "stop_id": "0329"},
            {"trip_id": "trolley-trip", "stop_id": "TB0328"},
            {"trip_id": "tram-trip", "stop_id": "M1"},
            {"trip_id": "unknown-trip", "stop_id": "0328"},
        ]

        result = build_stop_routes(trips, stop_times)

        self.assertEqual(result["schemaVersion"], 1)
        self.assertTrue(result["complete"])
        self.assertEqual(result["routesByStop"]["0328"], ["A50", "TB1"])
        self.assertEqual(result["routesByStop"]["0329"], ["A50"])
        self.assertEqual(result["routesByStop"]["M1"], ["TM5"])
        self.assertNotIn("0000", result["routesByStop"])

    def test_deduplicates_route_stop_pairs(self):
        trips = [{"trip_id": "trip-1", "route_id": "TB1"}]
        stop_times = [
            {"trip_id": "trip-1", "stop_id": "A123"},
            {"trip_id": "trip-1", "stop_id": "0123"},
        ]

        result = build_stop_routes(trips, stop_times)
        self.assertEqual(result["routesByStop"]["0123"], ["TB1"])


if __name__ == "__main__":
    unittest.main()
