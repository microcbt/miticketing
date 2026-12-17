import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extractAuthErrorMessage,
  getPasswordValidationError,
  getUsernameValidationError,
} from '../authValidation.js';

describe('authValidation — username, password, and error message formatting', () => {
  it('enforces minimum password length of 8 and maximum 72 UTF-8 bytes', () => {
    assert.match(getPasswordValidationError('short7!'), /at least 8 characters/i);
    assert.equal(getPasswordValidationError('Pass8Chr'), null);
    assert.match(getPasswordValidationError('🔒'.repeat(20)), /72 UTF-8 bytes/i);
  });

  it('validates username minimum length, character format, and sensitive/reserved words', () => {
    assert.match(getUsernameValidationError('ab'), /at least 3 characters/i);
    assert.match(getUsernameValidationError('a'.repeat(51)), /50 characters or fewer/i);
    assert.match(
      getUsernameValidationError('john.doe'),
      /only contain letters, numbers, underscores/i
    );
    assert.match(
      getUsernameValidationError('john@doe'),
      /only contain letters, numbers, underscores/i
    );
    assert.match(getUsernameValidationError('_johndoe'), /must start with a letter or number/i);
    assert.match(getUsernameValidationError('admin'), /reserved/i);
    assert.match(getUsernameValidationError('miticketing_support'), /reserved/i);
    assert.match(getUsernameValidationError('bad_fuck_handle'), /sensitive or restricted word/i);
    assert.match(getUsernameValidationError('scam123'), /sensitive or restricted word/i);

    assert.equal(getUsernameValidationError('chinedu_23'), null);
    assert.equal(getUsernameValidationError('hassan-dickson'), null);
  });

  it('extracts 422 Zod validation messages and distinct 409 conflict details', () => {
    const envelope422 = {
      error: {
        code: 'validation_error',
        message: 'The request contains invalid data.',
        details: [
          {
            type: 'custom',
            loc: ['body', 'username'],
            msg: 'Username can only contain letters, numbers, underscores (_), and hyphens (-). Spaces and special characters are not allowed.',
          },
        ],
      },
    };
    assert.equal(
      extractAuthErrorMessage(422, envelope422),
      'Username can only contain letters, numbers, underscores (_), and hyphens (-). Spaces and special characters are not allowed.'
    );
    assert.equal(
      extractAuthErrorMessage(409, {
        detail: 'This username is already in use. Please choose another username.',
      }),
      'This username is already in use. Please choose another username.'
    );
    assert.equal(
      extractAuthErrorMessage(409, {
        detail: 'This email address is already registered. Try signing in instead.',
      }),
      'This email address is already registered. Try signing in instead.'
    );
  });
});
