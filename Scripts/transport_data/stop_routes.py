"""Build a complete GTFS stop_id -> route_id cross-reference.

This index deliberately uses every trip and stop_time row from the static
feed, not only the representative directions selected for the timetable UI.
"""
from collections import defaultdict

from .config import normalize, normalize_stop_id


def build_stop_routes(trips_data, stop_times_data):
    """Return normalized stop IDs mapped to every route that serves them."""
    route_by_trip = {}
    for trip in trips_data:
        trip_id = normalize(trip.get("trip_id"))
        route_id = normalize(trip.get("route_id"))
        if trip_id and route_id:
            route_by_trip[trip_id] = route_id

    routes_by_stop = defaultdict(set)
    for stop_time in stop_times_data:
        trip_id = normalize(stop_time.get("trip_id"))
        route_id = route_by_trip.get(trip_id)
        stop_id = normalize_stop_id(stop_time.get("stop_id"))
        if route_id and stop_id:
            routes_by_stop[stop_id].add(route_id)

    return {
        "schemaVersion": 1,
        "complete": True,
        "routesByStop": {
            stop_id: sorted(route_ids)
            for stop_id, route_ids in sorted(routes_by_stop.items())
        },
    }
