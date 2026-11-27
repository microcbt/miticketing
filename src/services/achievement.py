"""Safe, extensible achievement condition-tree evaluator."""

from collections.abc import Callable, Sequence
from math import isfinite
from typing import Any

SUPPORTED_COMPARISONS = {">=", "<=", "="}
SUPPORTED_AGGREGATES = {"Count", "Sum", "Streak", "Unique event count"}
CUSTOM_AGGREGATES: dict[str, Callable[[Sequence[Any]], int | float]] = {}
SCALAR_METRICS = {'impact_points', 'attendance_count', 'event_participation', 'task_count',
                  'contribution_count', 'service_activities', 'leadership_activities',
                  'peer_confirmations', 'consecutive_activities'}
SEQUENCE_METRICS = {
    'attendance_events': {'Count', 'Unique event count'},
    'contribution_amounts_ngn': {'Count', 'Sum'},
    'weekly_activity': {'Count', 'Streak'},
}


def validate_reward(definition: dict) -> None:
    """Rewards are bounded points and/or a same-community badge, never executable data."""
    if not isinstance(definition, dict) or set(definition) - {'impact_points', 'badge'}:
        raise ValueError('Reward must contain only impact_points and/or badge')
    points = definition.get('impact_points', 0)
    if isinstance(points, bool) or not isinstance(points, int) or not 0 <= points <= 100000:
        raise ValueError('Reward points must be an integer between 0 and 100000')
    badge = definition.get('badge')
    if badge is not None and (not isinstance(badge, str) or not badge or len(badge) > 100):
        raise ValueError('Reward badge must be a configured badge slug')


def validate_condition(node: dict[str, Any]) -> None:
    """Validate every branch against real metrics, without evaluation short-circuits."""
    remaining = 200

    def visit(value, depth):
        nonlocal remaining
        remaining -= 1
        if remaining < 0 or depth > 10 or not isinstance(value, dict):
            raise ValueError('Invalid or excessively complex recognition condition')
        operator = value.get('operator')
        if not isinstance(operator, str):
            raise ValueError('A condition operator is required')  # noqa: TRY004 -- API validation contract
        if operator in {'AND', 'OR'}:
            children = value.get('conditions')
            if not isinstance(children, list) or not 1 <= len(children) <= 20:
                raise ValueError('Logical conditions require 1–20 child conditions')
            for child in children:
                visit(child, depth + 1)
            return
        metric = value.get('metric')
        if not isinstance(metric, str):
            raise ValueError('A condition metric is required')  # noqa: TRY004 -- API validation contract
        threshold = value.get('value')
        if isinstance(threshold, bool) or not isinstance(threshold, (int, float)) or not isfinite(threshold) or threshold < 0:
            raise ValueError('Condition values must be finite non-negative numbers')
        if operator in SUPPORTED_COMPARISONS:
            if metric not in SCALAR_METRICS:
                raise ValueError('Comparison requires a supported numeric metric')
        elif operator not in SEQUENCE_METRICS.get(metric, set()):
            raise ValueError('Aggregate operator does not support this metric')
        elif value.get('comparison', '>=') not in SUPPORTED_COMPARISONS:
            raise ValueError('Unsupported aggregate comparison')

    visit(node, 0)


def register_aggregate(
    name: str, handler: Callable[[Sequence[Any]], int | float]
) -> None:
    if not name or name in SUPPORTED_COMPARISONS | SUPPORTED_AGGREGATES:
        raise ValueError("Aggregate name must be new and non-empty")
    CUSTOM_AGGREGATES[name] = handler


def compare(actual: float, expected: float, operator: str) -> bool:
    if operator == ">=":
        return actual >= expected
    if operator == "<=":
        return actual <= expected
    if operator == "=":
        return actual == expected
    raise ValueError(f"Unsupported comparison operator: {operator}")


def longest_truthy_streak(values: Sequence[Any]) -> int:
    longest = current = 0
    for value in values:
        current = current + 1 if bool(value) else 0
        longest = max(longest, current)
    return longest


def aggregate(operator: str, values: Any) -> int | float:
    if not isinstance(values, Sequence) or isinstance(values, (str, bytes)):
        raise TypeError(f"{operator} requires a sequence metric")
    if operator == "Count":
        return len(values)
    if operator == "Sum":
        return sum(values)
    if operator == "Streak":
        return longest_truthy_streak(values)
    if operator == "Unique event count":
        return len(set(values))
    if operator in CUSTOM_AGGREGATES:
        return CUSTOM_AGGREGATES[operator](values)
    raise ValueError(f"Unsupported aggregate operator: {operator}")


def evaluate_condition(node: dict[str, Any], metrics: dict[str, Any]) -> bool:
    operator = node.get("operator")
    if operator == "AND":
        conditions = node.get("conditions", [])
        return bool(conditions) and all(evaluate_condition(child, metrics) for child in conditions)
    if operator == "OR":
        conditions = node.get("conditions", [])
        return bool(conditions) and any(evaluate_condition(child, metrics) for child in conditions)
    if operator not in SUPPORTED_COMPARISONS | SUPPORTED_AGGREGATES | CUSTOM_AGGREGATES.keys():
        raise ValueError(f"Unsupported achievement operator: {operator}")
    metric = node.get("metric")
    if metric not in metrics:
        return False
    expected = node.get("value", 0)
    if operator in SUPPORTED_COMPARISONS:
        return compare(metrics[metric], expected, operator)
    if operator in SUPPORTED_AGGREGATES | CUSTOM_AGGREGATES.keys():
        return compare(
            aggregate(operator, metrics[metric]),
            expected,
            str(node.get("comparison", ">=")),
        )
    raise ValueError(f"Unsupported achievement operator: {operator}")
