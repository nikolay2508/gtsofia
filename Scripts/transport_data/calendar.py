"""GTFS service-calendar evaluation without persisted raw exceptions."""
from collections import defaultdict
import json
from datetime import timedelta

from .config import (
    CALENDAR_CONFIG_FILE, GTFS_WEEKDAY_FIELDS,
    gtfs_date_string, iso_date_string, normalize, parse_date,
)


# Keep this list aligned with scripts/03-routes.js in the reference project.
# The reference classifies these fixed Bulgarian public holidays as weekends.
_BULGARIAN_FIXED_HOLIDAYS = {
    (1, 1),   # New Year's Day
    (3, 3),   # Liberation Day
    (5, 1),   # Labour Day
    (5, 6),   # Saint George's Day
    (5, 24),  # Culture and Literacy Day
    (9, 6),   # Unification Day
    (9, 22),  # Independence Day
    (11, 1),  # National Awakening Day
    (12, 24), # Christmas Eve
    (12, 25), # Christmas
    (12, 26), # Christmas
}


def _is_reference_weekend(current):
    """Match Dimitar's is_weekend(): Saturday, Sunday, or fixed holiday."""
    return current.weekday() >= 5 or (current.month, current.day) in _BULGARIAN_FIXED_HOLIDAYS


def _calendar_row_covers_date(row, current):
    start_date = parse_date(row.get("start_date"))
    end_date = parse_date(row.get("end_date"))
    if start_date is None or end_date is None:
        return False
    if current < start_date or current > end_date:
        return False
    field = GTFS_WEEKDAY_FIELDS[current.weekday()]
    return normalize(row.get(field)) == "1"


def _apply_calendar_date_exceptions(service_ids, calendar_dates_by_date, current):
    effective = set(service_ids)
    for row in calendar_dates_by_date.get(gtfs_date_string(current), []):
        service_id = normalize(row.get("service_id"))
        exception_type = normalize(row.get("exception_type"))
        if not service_id:
            continue
        if exception_type == "1":
            effective.add(service_id)
        elif exception_type == "2":
            effective.discard(service_id)
    return effective


def load_calendar_config(path=CALENDAR_CONFIG_FILE):
    if not path.exists():
        return {"dateOverrides": {}}

    with path.open("r", encoding="utf-8") as file:
        raw = json.load(file)

    if not isinstance(raw, dict):
        raise ValueError("Calendar config must be a JSON object.")

    overrides = raw.get("dateOverrides", {})
    if not isinstance(overrides, dict):
        raise ValueError("calendar.json dateOverrides must be an object.")

    normalized_overrides = {}
    for raw_date, raw_day_type in overrides.items():
        date_value = parse_date(raw_date.replace("-", ""))
        if date_value is None:
            raise ValueError(f"Invalid calendar override date: {raw_date}")
        day_type = normalize(raw_day_type).lower()
        if day_type not in {"weekday", "weekend"}:
            raise ValueError(
                f"Invalid calendar override type for {raw_date}: {raw_day_type}"
            )
        normalized_overrides[iso_date_string(date_value)] = day_type

    return {"dateOverrides": normalized_overrides}


def build_calendar_context(
    calendar,
    calendar_dates,
    today,
    horizon_days=15,
    calendar_config=None,
):
    """Return schedule day types plus a compact, full-range active-service index.

    The static schedule grouping remains limited to ``today..today+horizon``
    for compatibility with the existing generator. ``dateTypes`` and
    ``serviceIdsByDate`` also include yesterday, allowing the metro board to
    recognize trips that belong to yesterday's service day but arrive after
    midnight today. The active-service index then continues through the end of
    the feed's published service range, without retaining raw calendar rows.
    """
    horizon_end = today + timedelta(days=horizon_days)
    calendar_config = calendar_config or {"dateOverrides": {}}
    date_overrides = calendar_config.get("dateOverrides", {})

    calendar_by_service = {}
    relevant_dates = [horizon_end]
    for row in calendar:
        service_id = normalize(row.get("service_id"))
        if service_id:
            calendar_by_service[service_id] = dict(row)
        end_date = parse_date(row.get("end_date"))
        if end_date is not None and end_date >= today:
            relevant_dates.append(end_date)

    calendar_dates_by_date = defaultdict(list)
    service_date_start = today - timedelta(days=1)
    for row in calendar_dates:
        service_id = normalize(row.get("service_id"))
        date_value = parse_date(row.get("date"))
        exception_type = normalize(row.get("exception_type"))
        if not service_id or date_value is None or exception_type not in {"1", "2"}:
            continue
        if date_value >= service_date_start:
            calendar_dates_by_date[gtfs_date_string(date_value)].append(dict(row))
        if date_value >= today:
            relevant_dates.append(date_value)

    coverage_end = max(relevant_dates)
    date_types = {}
    service_ids_by_date = {}

    # Match the reference project's get_active_service_ids() exactly for
    # timetable classification: inspect only calendar_dates additions in
    # the next 15 days, count weekday vs weekend/holiday occurrences, then
    # assign each service_id to ONE bucket (ties go to weekend).
    active_service_counts = defaultdict(lambda: {
        "weekday_count": 0,
        "weekend_count": 0,
    })
    for row in calendar_dates:
        service_id = normalize(row.get("service_id"))
        exception_type = normalize(row.get("exception_type"))
        date_value = parse_date(row.get("date"))
        if (
            not service_id
            or exception_type != "1"
            or date_value is None
            or date_value < today
            or date_value > horizon_end
        ):
            continue
        bucket = (
            "weekend_count"
            if _is_reference_weekend(date_value)
            else "weekday_count"
        )
        active_service_counts[service_id][bucket] += 1

    current = service_date_start
    while current <= coverage_end:
        base_service_ids = {
            service_id
            for service_id, row in calendar_by_service.items()
            if _calendar_row_covers_date(row, current)
        }
        effective_service_ids = _apply_calendar_date_exceptions(
            base_service_ids, calendar_dates_by_date, current
        )
        date_key = iso_date_string(current)
        service_ids_by_date[date_key] = sorted(effective_service_ids)

        # Day-type buckets only decide which schedule list to publish. Keep
        # this window unchanged rather than pulling future-only services into
        # the generated timetable before the normal daily refresh.
        if current <= horizon_end:
            # dateTypes is also consumed by live boards, including yesterday
            # when a trip from that service day arrives after midnight. Preserve explicit
            # project overrides there, while matching the reference's
            # holiday-aware weekday/weekend decision by default.
            day_type = date_overrides.get(
                date_key,
                "weekend" if _is_reference_weekend(current) else "weekday",
            )
            date_types[date_key] = day_type

        current += timedelta(days=1)

    result = {
        service_id: (
            ["weekday"]
            if counts["weekday_count"] > counts["weekend_count"]
            else ["weekend"]
        )
        for service_id, counts in active_service_counts.items()
    }
    calendar_result = {
        "referenceDate": today.isoformat(),
        "endDate": horizon_end.isoformat(),
        "serviceCoverageEndDate": coverage_end.isoformat(),
        # Kept as empty arrays for older consumers that expect these keys.
        # Full raw GTFS rows are deliberately not retained in the public data.
        "servicePatterns": [],
        "exceptions": [],
        "serviceIdsByDate": service_ids_by_date,
        "dateTypes": date_types,
        "serviceDayTypes": result,
        "config": calendar_config,
    }

    print(f"Service date window: {today} -> {horizon_end}")
    print(f"Calendar services: {len(calendar_by_service)}")
    print(f"Raw calendar exceptions read: {len(calendar_dates)} (not persisted)")
    print(f"Calendar service-date coverage: {today} -> {coverage_end}")
    print(f"Weekday service IDs: {sum(types == ['weekday'] for types in result.values())}")
    print(f"Weekend/holiday service IDs: {sum(types == ['weekend'] for types in result.values())}")

    return result, calendar_result
