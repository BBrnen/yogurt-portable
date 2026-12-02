'use strict';

const assert = require('node:assert/strict');
const L = require('./layout.js');

const ws = { left: 240, right: 1240, top: 180, bottom: 880, width: 1000, height: 700 };
const tabs = { left: 260, right: 980, top: 140, bottom: 176, width: 720, height: 36 };

// 1. normalizeLayout invariants: deduplicates, disjoint docked/floating, >=1 docked, bounded z
let s = L.normalizeLayout({ docked: ['mine', 'mine', 'bogus'], floating: { mine: { x: 10, y: 10 }, summary: { z: 999 } } });
assert.deepEqual(s.docked, ['mine']);
assert.equal(s.floating.mine, undefined);
assert.equal(s.floating.summary.z, 66);

// All 3 floating -> lowest-z promoted into docked so workspace is never blank
s = L.normalizeLayout({ docked: [], floating: { transcript: { z: 70 }, mine: { z: 66 }, summary: { z: 80 } } });
assert.deepEqual(s.docked, ['mine']);
assert.deepEqual(Object.keys(s.floating).sort(), ['summary', 'transcript']);
assert.ok(s.floating.transcript.z <= 67 && s.floating.summary.z <= 67);

// 2. Classic 1-tab switch -> 2-panel split -> 3-panel split -> reorder -> collapse
s = L.normalizeLayout({ docked: ['summary'], focused: 'summary' });
s = L.clickTab(s, 'transcript');
assert.deepEqual(s.docked, ['transcript']);
assert.equal(s.focused, 'transcript');

s = L.dockPanel(s, 'mine', 1); // 2-panel: Transcript | My notes
assert.deepEqual(s.docked, ['transcript', 'mine']);
assert.equal(s.weights.length, 2);

s = L.dockPanel(s, 'summary', 1); // 3-panel insert middle: Transcript | Summary | My notes
assert.deepEqual(s.docked, ['transcript', 'summary', 'mine']);
assert.equal(s.weights.length, 3);

// Reordering preserves custom weights
s = { ...s, weights: [0.6, 1.4, 1.0] };
s = L.dockPanel(s, 'mine', 0);
assert.deepEqual(s.docked, ['mine', 'transcript', 'summary']);
assert.deepEqual(s.weights, [0.6, 1.4, 1.0]);

// Collapse 3 -> 2 -> 1; closing last docked panel is a no-op
s = L.closePanel(s, 'summary');
assert.deepEqual(s.docked, ['mine', 'transcript']);
s = L.closePanel(s, 'mine');
assert.deepEqual(s.docked, ['transcript']);
s = L.closePanel(s, 'transcript');
assert.deepEqual(s.docked, ['transcript']);

// 3. Floating the only docked panel auto-docks a companion; z stays bounded on repeated focus
s = L.floatPanel(s, 'transcript', { x: 400, y: 200, w: 380, h: 420 });
assert.deepEqual(s.docked, ['summary']);
assert.ok(s.floating.transcript);
s = L.floatPanel(s, 'mine', { x: 500, y: 240, w: 380, h: 420 });
assert.equal(s.floating.mine.z, 67);
for (let i = 0; i < 30; i++) s = L.focusPanel(s, i % 2 ? 'mine' : 'transcript');
assert.ok(s.floating.mine.z <= 67 && s.floating.transcript.z <= 67);

// 4. Windows-11 snap targets (Left, Right, Center for 3-way, Tab bar return, open center = float)
assert.equal(L.computeSnapTarget(300, 400, ws, tabs, ['summary'], 'mine', false).index, 0);
assert.equal(L.computeSnapTarget(1180, 400, ws, tabs, ['summary'], 'mine', false).index, 1);
assert.equal(L.computeSnapTarget(740, 450, ws, tabs, ['summary'], 'mine', false), null);
const mid3 = L.computeSnapTarget(740, 260, ws, tabs, ['transcript', 'summary'], 'mine', false);
assert.equal(mid3.kind, 'dock');
assert.equal(mid3.index, 1);
assert.equal(mid3.count, 3);
assert.equal(L.computeSnapTarget(740, 620, ws, tabs, ['transcript', 'summary'], 'mine', false), null);
assert.equal(L.computeSnapTarget(500, 155, ws, tabs, ['transcript', 'mine'], 'mine', false).kind, 'tab');
assert.equal(L.computeSnapTarget(500, 155, ws, tabs, ['transcript'], 'transcript', false), null);
// Tighter edge threshold when repositioning an already-floating window
assert.equal(L.computeSnapTarget(440, 400, ws, tabs, ['summary'], 'mine', true), null);
assert.equal(L.computeSnapTarget(280, 400, ws, tabs, ['summary'], 'mine', true).index, 0);

// 5. Viewport clamping
const clamped = L.clampFloatingRect({ x: 9999, y: -50, w: 400, h: 480 }, 1280, 800);
assert.equal(clamped.x, 868);
assert.equal(clamped.y, 52);

console.log('layout.test.js: all assertions passed');
