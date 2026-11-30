import { test as it } from 'node:test';
import assert from 'node:assert/strict';
import { ANSWERS, TOPICS, POPULAR_IDS, searchAnswers, visibleAnswers } from './helpContent.js';
import { makeEntitlement } from '../nav/entitlements.js';
import { GUIDE_ORDER } from './helpLook.js';

const GUIDE_IDS = GUIDE_ORDER;


it('every answer has a known topic and a guide section that exists', () => {
    const topics = new Set(TOPICS.map((t) => t.id));
    for (const a of ANSWERS) {
      assert.ok(topics.has(a.topic), a.id);
      assert.ok(GUIDE_IDS.includes(a.guide), a.id);
    }
});

it('popular ids all exist', () => {
    for (const id of POPULAR_IDS) assert.ok(ANSWERS.some((a) => a.id === id), id);
});

it('search finds by question, keyword and half-typed word', () => {
    assert.equal(searchAnswers(ANSWERS, 'camera offline')[0].id, 'camera-offline');
    assert.ok(searchAnswers(ANSWERS, 'nvr').some((a) => a.id === 'add-recorder'));
    assert.ok(searchAnswers(ANSWERS, 'passw').some((a) => a.id === 'change-password'));
    assert.deepEqual(searchAnswers(ANSWERS, 'zzqx'), []);
});

it('hides answers for features the account does not have', () => {
    const vmsOnly = visibleAnswers(makeEntitlement({ aiEnabled: false }));
    assert.equal(vmsOnly.some((a) => a.id === 'people-count'), false);
    assert.ok(vmsOnly.some((a) => a.id === 'camera-offline'));
});

