import test from 'node:test';
import assert from 'node:assert/strict';
import {retryReworkCapacity} from '../supabase/functions/review-dashboard-api/rework-retry.mjs';

test('a temporary capacity failure retries once and returns the completed result', async () => {
  let calls = 0, notices = 0;
  const result = await retryReworkCapacity(async () => {
    calls++;
    if (calls === 1) throw Error('model_request_failed_503');
    return {disposition: 'draft'};
  }, async () => { notices++; }, async delay => { assert.equal(delay, 3000); });
  assert.equal(calls, 2);
  assert.equal(notices, 1);
  assert.equal(result.disposition, 'draft');
});

test('quota, authentication and malformed outputs are returned without retrying', async () => {
  for (const code of ['model_request_failed_429', 'model_request_failed_403', 'invalid_model_output']) {
    let calls = 0;
    await assert.rejects(retryReworkCapacity(async () => {
      calls++;
      throw Error(code);
    }, async () => { assert.fail('Unexpected retry'); }), new RegExp(code));
    assert.equal(calls, 1);
  }
});

test('persistent capacity errors stop after the second attempt', async () => {
  let calls = 0;
  await assert.rejects(retryReworkCapacity(async () => {
    calls++;
    throw Error('model_request_failed_503');
  }, async () => {}, async () => {}), /model_request_failed_503/);
  assert.equal(calls, 2);
});
