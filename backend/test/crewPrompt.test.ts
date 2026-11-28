import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { test } from 'node:test';

import { CHAT_BLOCK_LIMITS } from 'michi-shared';
import { crewTurnFormat } from '../src/agents/hostText/kiro';
import { buildFirstTurnPrefix, buildPreamble } from '../src/agents/preamble';
import { CREW_FOLLOW_UP_SENTINELS, CREW_TITLE_SENTINEL } from '../src/agents/turnMetadataText';

test('Crew sends variable context without repeating the stable Michi instructions', () => {
    const input = {
        cwd: '/tmp', enableFollowUps: true, toolCapabilities: 'crew' as const,
        workspaceInstructions: 'Use our style guide.',
        contextManifest: [{ name: 'notes', filePath: 'notes.md' }],
        mergeContexts: ['A previous exploration.'],
    };
    const prefix = buildFirstTurnPrefix(input);
    assert.match(prefix, /Use our style guide\./);
    assert.match(prefix, /notes.md/);
    assert.match(prefix, /A previous exploration\./);
    assert.doesNotMatch(prefix, /michi_list_tools|Required final answer metadata/);
    assert.equal(buildFirstTurnPrefix({ cwd: '/tmp' }), '');
    const compact = prefix + 'Test1' + crewTurnFormat(true);
    const previous = buildPreamble(input) + 'Test1';
    assert.ok(compact.length < previous.length / 4);
    assert.match(crewTurnFormat(false), /Follow-ups are disabled/);
    assert.doesNotMatch(crewTurnFormat(false), /FOLLOW-UP 1\/3/);
});

test('the Crew App prompt points task organizing at the Tasks section through michi_call_tool', () => {
    const { prompt } = JSON.parse(fs.readFileSync(path.join(__dirname, '../../crew-app/agents/michi.json'), 'utf8'));
    assert.match(prompt, /Pages and their task boards/);
    assert.match(prompt, /Tasks section of the pages-and-components document with michi_docs \(through michi_call_tool\)/);
    assert.match(prompt, /even a short answered question, is evidence for a Done task/);
});

test('the Crew App prompt collects several decisions in one form through its Michi transport', () => {
    const { prompt } = JSON.parse(fs.readFileSync(path.join(__dirname, '../../crew-app/agents/michi.json'), 'utf8'));
    assert.match(prompt, /discover show_blocks with michi_list_tools, then use michi_call_tool to show one form/);
    assert.match(prompt, /Use ask_user through michi_call_tool for a small clarification/);
    assert.match(prompt, /end the turn and wait for the next user message/);
    // The analysis the decisions rest on comes before the block, so the block ends the reply.
    assert.match(prompt, /as its last step: write the final answer the decisions rest on, metadata lines included, before showing it/);
    // michi.json is static, so it restates the limits checkChatBlocks enforces on a reply.
    assert.ok(prompt.includes(`show one form when available (at most ${CHAT_BLOCK_LIMITS.formFields} fields; ask the rest after the user answers)`));
    assert.match(prompt, /A reply shows at most one block to answer/);
    assert.match(prompt, /or for a single decision whose options need explaining or a recommendation/);
});

test('the Crew App prompt states the metadata lines crewTurnFormat asks for', () => {
    // michi.json is static, so it restates them rather than importing them.
    const { prompt } = JSON.parse(fs.readFileSync(path.join(__dirname, '../../crew-app/agents/michi.json'), 'utf8'));
    for (const line of [CREW_TITLE_SENTINEL, CREW_FOLLOW_UP_SENTINELS]) {
        assert.ok(prompt.includes(line), line);
        assert.ok(crewTurnFormat(true).includes(line), line);
    }
});
