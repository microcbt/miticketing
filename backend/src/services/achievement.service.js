export const SUPPORTED_COMPARISONS = new Set(['>=', '<=', '=']);
export const SUPPORTED_AGGREGATES = new Set(['Count', 'Sum', 'Streak', 'Unique event count']);
export const CUSTOM_AGGREGATES = new Map();

export const SCALAR_METRICS = new Set([
  'impact_points',
  'attendance_count',
  'event_participation',
  'task_count',
  'contribution_count',
  'service_activities',
  'leadership_activities',
  'peer_confirmations',
  'consecutive_activities',
]);

export const SEQUENCE_METRICS = {
  attendance_events: new Set(['Count', 'Unique event count']),
  contribution_amounts_ngn: new Set(['Count', 'Sum']),
  weekly_activity: new Set(['Count', 'Streak']),
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function validateReward(definition) {
  if (!isPlainObject(definition)) {
    throw new Error('Reward must contain only impact_points and/or badge');
  }
  const allowedKeys = new Set(['impact_points', 'badge']);
  for (const key of Object.keys(definition)) {
    if (!allowedKeys.has(key)) {
      throw new Error('Reward must contain only impact_points and/or badge');
    }
  }
  const points = definition.impact_points ?? 0;
  if (
    typeof points === 'boolean' ||
    !Number.isInteger(points) ||
    points < 0 ||
    points > 100000
  ) {
    throw new Error('Reward points must be an integer between 0 and 100000');
  }
  const badge = definition.badge;
  if (badge !== undefined && badge !== null) {
    if (typeof badge !== 'string' || !badge || badge.length > 100) {
      throw new Error('Reward badge must be a configured badge slug');
    }
  }
}

export function validateCondition(node) {
  let remaining = 200;

  function visit(value, depth) {
    remaining -= 1;
    if (remaining < 0 || depth > 10 || !isPlainObject(value)) {
      throw new Error('Invalid or excessively complex recognition condition');
    }
    const operator = value.operator;
    if (typeof operator !== 'string') {
      throw new Error('A condition operator is required');
    }
    if (operator === 'AND' || operator === 'OR') {
      const children = value.conditions;
      if (!Array.isArray(children) || children.length < 1 || children.length > 20) {
        throw new Error('Logical conditions require 1–20 child conditions');
      }
      for (const child of children) {
        visit(child, depth + 1);
      }
      return;
    }

    const metric = value.metric;
    if (typeof metric !== 'string') {
      throw new Error('A condition metric is required');
    }
    const threshold = value.value;
    if (
      typeof threshold === 'boolean' ||
      typeof threshold !== 'number' ||
      !Number.isFinite(threshold) ||
      threshold < 0
    ) {
      throw new Error('Condition values must be finite non-negative numbers');
    }
    if (SUPPORTED_COMPARISONS.has(operator)) {
      if (!SCALAR_METRICS.has(metric)) {
        throw new Error('Comparison requires a supported numeric metric');
      }
    } else if (!SEQUENCE_METRICS[metric] || !SEQUENCE_METRICS[metric].has(operator)) {
      throw new Error('Aggregate operator does not support this metric');
    } else if (!SUPPORTED_COMPARISONS.has(value.comparison ?? '>=')) {
      throw new Error('Unsupported aggregate comparison');
    }
  }

  visit(node, 0);
}

export function registerAggregate(name, handler) {
  if (
    !name ||
    SUPPORTED_COMPARISONS.has(name) ||
    SUPPORTED_AGGREGATES.has(name)
  ) {
    throw new Error('Aggregate name must be new and non-empty');
  }
  CUSTOM_AGGREGATES.set(name, handler);
}

export function compare(actual, expected, operator) {
  if (operator === '>=') return actual >= expected;
  if (operator === '<=') return actual <= expected;
  if (operator === '=') return actual === expected;
  throw new Error(`Unsupported comparison operator: ${operator}`);
}

export function longestTruthyStreak(values) {
  let longest = 0;
  let current = 0;
  for (const value of values) {
    current = value ? current + 1 : 0;
    if (current > longest) longest = current;
  }
  return longest;
}

export function aggregate(operator, values) {
  if (!Array.isArray(values)) {
    throw new TypeError(`${operator} requires a sequence metric`);
  }
  if (operator === 'Count') return values.length;
  if (operator === 'Sum') return values.reduce((acc, item) => acc + Number(item || 0), 0);
  if (operator === 'Streak') return longestTruthyStreak(values);
  if (operator === 'Unique event count') return new Set(values).size;
  if (CUSTOM_AGGREGATES.has(operator)) {
    return CUSTOM_AGGREGATES.get(operator)(values);
  }
  throw new Error(`Unsupported aggregate operator: ${operator}`);
}

export function evaluateCondition(node, metrics) {
  const operator = node?.operator;
  if (operator === 'AND') {
    const conditions = node.conditions || [];
    return conditions.length > 0 && conditions.every((child) => evaluateCondition(child, metrics));
  }
  if (operator === 'OR') {
    const conditions = node.conditions || [];
    return conditions.length > 0 && conditions.some((child) => evaluateCondition(child, metrics));
  }
  if (
    !SUPPORTED_COMPARISONS.has(operator) &&
    !SUPPORTED_AGGREGATES.has(operator) &&
    !CUSTOM_AGGREGATES.has(operator)
  ) {
    throw new Error(`Unsupported achievement operator: ${operator}`);
  }
  const metric = node?.metric;
  if (!metric || !(metric in metrics)) {
    return false;
  }
  const expected = node.value ?? 0;
  if (SUPPORTED_COMPARISONS.has(operator)) {
    return compare(Number(metrics[metric]), Number(expected), operator);
  }
  return compare(
    aggregate(operator, metrics[metric]),
    Number(expected),
    String(node.comparison ?? '>=')
  );
}
