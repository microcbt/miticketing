import { z } from 'zod';
import { parseJsonColumn } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { physicalLocationSchema } from './taskLocation.service.js';

export const TASK_TYPE_CONFIG_KEYS = {
  general: new Set(),
  video: new Set(['video_url', 'platform', 'checkpoints']),
  quiz: new Set(['assessment']),
  social_follow: new Set(['platform', 'handle', 'profile_url']),
  survey: new Set(['survey_url', 'survey_title', 'assessment']),
  referral: new Set(['referral_target', 'min_referrals']),
  physical: new Set(['location', 'instructions', 'geofence']),
};

const questionSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/),
    prompt: z.string().min(1).max(1000),
    kind: z.enum(['single', 'multiple', 'rating', 'short_text', 'long_text']).default('single'),
    choices: z.array(z.string()).max(20).default([]),
    correct: z.array(z.number().int()).nullable().optional().default(null),
    required: z.boolean().default(true),
  })
  .strict();

const assessmentSchema = z
  .object({
    questions: z.array(questionSchema).min(1).max(30),
    passing_score: z.number().int().min(0).max(100).default(100),
    max_attempts: z.number().int().min(1).max(20).default(3),
  })
  .strict();

const checkpointSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/),
    position: z.string().min(1).max(50),
    prompt: z.string().min(1).max(1000),
    expected: z.string().min(1).max(100),
  })
  .strict();

const checkpointsSchema = z
  .object({
    items: z.array(checkpointSchema).min(1).max(20),
    minimum_correct: z.number().int().min(1).nullable().optional().default(null),
    case_sensitive: z.boolean().default(false),
    max_attempts: z.number().int().min(1).max(20).default(3),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.minimum_correct && val.minimum_correct > val.items.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Checkpoint threshold exceeds checkpoint count',
      });
    }
    const ids = new Set(val.items.map((item) => item.id));
    if (ids.size !== val.items.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Checkpoint IDs must be unique',
      });
    }
  });

function validateHttpUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value));
  } catch {
    throw new Error('Invalid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('URL must use http or https');
  }
  return parsed.toString();
}

export function validateConfig(kind, config) {
  const result = structuredClone(config || {});
  const allowed = TASK_TYPE_CONFIG_KEYS[kind] || new Set();
  const unknown = Object.keys(result).filter((k) => !allowed.has(k));
  if (unknown.length > 0) {
    throw new Error(`Unknown config keys for task type '${kind}': ${unknown.join(', ')}`);
  }

  for (const key of ['video_url', 'survey_url', 'profile_url']) {
    if (result[key]) {
      result[key] = validateHttpUrl(result[key]);
    }
  }

  if ('geofence' in result) {
    if (kind !== 'physical') {
      throw new Error('GPS configuration is only supported for physical tasks');
    }
    const parsedGeofence = physicalLocationSchema.safeParse(result.geofence);
    if (!parsedGeofence.success) {
      throw new Error(parsedGeofence.error.issues[0]?.message || 'Invalid geofence configuration');
    }
    result.geofence = parsedGeofence.data;
  }

  if (kind === 'survey' && result.assessment && typeof result.assessment === 'object') {
    if (result.assessment.max_attempts === undefined) {
      result.assessment.max_attempts = 1;
    }
  }

  if (kind === 'quiz' && !('assessment' in result)) {
    throw new Error('Quiz questions are required');
  }

  if ('assessment' in result) {
    const parsedAssessment = assessmentSchema.safeParse(result.assessment);
    if (!parsedAssessment.success) {
      throw new Error(parsedAssessment.error.issues[0]?.message || 'Invalid assessment configuration');
    }
    const assessment = parsedAssessment.data;
    const questionIds = new Set(assessment.questions.map((q) => q.id));
    if (questionIds.size !== assessment.questions.length) {
      throw new Error('Question IDs must be unique');
    }
    for (const q of assessment.questions) {
      if (q.choices.some((c) => !c.trim() || c.length > 500)) {
        throw new Error('Choices must contain bounded text');
      }
      if ((q.kind === 'single' || q.kind === 'multiple') && q.choices.length < 2) {
        throw new Error('Choice questions need at least two choices');
      }
      if (kind === 'quiz') {
        if ((q.kind !== 'single' && q.kind !== 'multiple') || !q.correct || q.correct.length === 0) {
          throw new Error('Automatically graded quizzes require objective choice questions');
        }
        if (
          q.correct.some((i) => i < 0 || i >= q.choices.length) ||
          new Set(q.correct).size !== q.correct.length
        ) {
          throw new Error('Correct choice indexes are invalid');
        }
        if (q.kind === 'single' && q.correct.length !== 1) {
          throw new Error('Single choice needs one correct answer');
        }
      } else if (q.correct !== null && q.correct !== undefined) {
        throw new Error('Surveys have no correct/preferred answers');
      }
    }
    result.assessment = assessment;
  }

  if ('checkpoints' in result) {
    const parsedCheckpoints = checkpointsSchema.safeParse(result.checkpoints);
    if (!parsedCheckpoints.success) {
      throw new Error(parsedCheckpoints.error.issues[0]?.message || 'Invalid checkpoints configuration');
    }
    result.checkpoints = parsedCheckpoints.data;
  }

  return result;
}

export function participantConfig(config) {
  const result = structuredClone(parseJsonColumn(config, {}) || {});
  if (result.assessment && Array.isArray(result.assessment.questions)) {
    for (const q of result.assessment.questions) {
      delete q.correct;
    }
  }
  if (result.checkpoints && Array.isArray(result.checkpoints.items)) {
    for (const checkpoint of result.checkpoints.items) {
      delete checkpoint.expected;
    }
  }
  return result;
}

export function grade(task, answers = {}, attempt = 1) {
  const config = parseJsonColumn(task.task_config, {}) || {};
  const assessment = config.assessment;
  const checkpoints = config.checkpoints;
  const ans = answers || {};

  if (!assessment && !checkpoints) {
    if (Object.keys(ans).length > 0) {
      throw new HttpError(422, 'This task has no structured questions');
    }
    return {};
  }

  const settings = assessment || checkpoints;
  const maxAttempts = settings.max_attempts ?? 3;
  if (attempt > maxAttempts) {
    throw new HttpError(409, 'Attempt limit reached; contact the organizer');
  }

  const questions = settings.questions || settings.items || [];
  const validIds = new Set(questions.map((q) => q.id));
  for (const key of Object.keys(ans)) {
    if (!validIds.has(key)) {
      throw new HttpError(422, 'Unknown answer IDs');
    }
  }

  let correct = 0;
  for (const q of questions) {
    const answer = ans[q.id];
    if (checkpoints) {
      if (typeof answer !== 'string' || answer.length > 100) {
        throw new HttpError(422, 'Enter a bounded checkpoint code for every checkpoint');
      }
      const actual = answer.trim();
      const expected = String(q.expected || '').trim();
      const matched = settings.case_sensitive
        ? actual === expected
        : actual.toLowerCase() === expected.toLowerCase();
      if (matched) correct += 1;
      continue;
    }

    if ((answer === undefined || answer === null) && q.required === false && task.task_type === 'survey') {
      continue;
    }

    const kind = q.kind;
    if (kind === 'single' || kind === 'multiple') {
      if (
        !Array.isArray(answer) ||
        answer.some((i) => typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= q.choices.length)
      ) {
        throw new HttpError(422, 'Invalid choice answer');
      }
      if (
        answer.length !== new Set(answer).size ||
        (kind === 'single' && answer.length !== 1) ||
        (q.required !== false && answer.length === 0)
      ) {
        throw new HttpError(422, 'Select the required choice(s)');
      }
      if (task.task_type === 'quiz') {
        const expectedSet = new Set(q.correct || []);
        const actualSet = new Set(answer);
        if (
          expectedSet.size === actualSet.size &&
          [...expectedSet].every((x) => actualSet.has(x))
        ) {
          correct += 1;
        }
      }
    } else if (kind === 'rating') {
      if (typeof answer !== 'number' || !Number.isInteger(answer) || answer < 1 || answer > 5) {
        throw new HttpError(422, 'Rating must be between 1 and 5');
      }
    } else {
      const limit = kind === 'short_text' ? 500 : 5000;
      if (typeof answer !== 'string' || !answer.trim() || answer.length > limit) {
        throw new HttpError(422, 'Provide a bounded text response');
      }
    }
  }

  if (task.task_type === 'survey') {
    return {
      passed: true,
      attempt,
      kind: 'survey',
      message: 'Response recorded; no opinion is graded',
    };
  }

  const score = Math.floor((correct * 100) / questions.length);
  const passed = checkpoints
    ? correct >= (settings.minimum_correct || questions.length)
    : score >= settings.passing_score;

  return {
    passed,
    score,
    attempt,
    kind: checkpoints ? 'checkpoints' : 'quiz',
    attempts_remaining: maxAttempts - attempt,
  };
}
