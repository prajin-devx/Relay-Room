import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialWhiteboardState,
  addWhiteboardElement,
  removeWhiteboardElement,
  clearWhiteboard,
  undoWhiteboard,
  redoWhiteboard,
  diffWhiteboardElements,
  findHitElementId,
  simplifyStrokePoints,
} from './whiteboard';
import type { WhiteboardElement } from '../types/collaboration';

function makeElement(id: string, overrides: Partial<WhiteboardElement> = {}): WhiteboardElement {
  return {
    id,
    tool: 'pen',
    color: '#1e293b',
    strokeWidth: 3,
    opacity: 1,
    points: [
      { x: 10, y: 10 },
      { x: 100, y: 10 },
    ],
    authorId: 'u1',
    authorName: 'Alex',
    createdAt: 1000,
    ...overrides,
  };
}

test('whiteboard state handles idempotent adds, undo, redo, and clear', () => {
  let state = createInitialWhiteboardState();
  const el1 = makeElement('el-1');
  const el2 = makeElement('el-2', {
    tool: 'rect',
    points: [
      { x: 20, y: 20 },
      { x: 80, y: 80 },
    ],
  });

  state = addWhiteboardElement(state, el1);
  // Duplicate ID must be ignored (idempotency on reconnect)
  state = addWhiteboardElement(state, el1);
  assert.equal(state.elements.length, 1);

  state = addWhiteboardElement(state, el2);
  assert.equal(state.elements.length, 2);

  state = undoWhiteboard(state);
  assert.equal(state.elements.length, 1);
  assert.equal(state.elements[0].id, 'el-1');

  state = redoWhiteboard(state);
  assert.equal(state.elements.length, 2);

  state = clearWhiteboard(state);
  assert.equal(state.elements.length, 0);

  state = undoWhiteboard(state);
  assert.equal(state.elements.length, 2);

  state = removeWhiteboardElement(state, 'el-1');
  assert.equal(state.elements.length, 1);
  assert.equal(state.elements[0].id, 'el-2');
});

test('hit-testing detects strokes, rectangles, and text elements accurately', () => {
  const line = makeElement('line-1', {
    tool: 'line',
    points: [
      { x: 50, y: 50 },
      { x: 200, y: 50 },
    ],
  });
  const rect = makeElement('rect-1', {
    tool: 'rect',
    points: [
      { x: 300, y: 100 },
      { x: 400, y: 200 },
    ],
  });
  const label = makeElement('text-1', {
    tool: 'text',
    text: 'API Gateway',
    points: [{ x: 500, y: 150 }],
  });

  const elements = [line, rect, label];
  assert.equal(findHitElementId(elements, { x: 120, y: 55 }), 'line-1');
  assert.equal(findHitElementId(elements, { x: 350, y: 150 }), 'rect-1');
  assert.equal(findHitElementId(elements, { x: 530, y: 140 }), 'text-1');
  assert.equal(findHitElementId(elements, { x: 10, y: 400 }), null);
});

test('redo after undoing clear broadcasts the removal of every re-added element', () => {
  const all = [
    { ...makeElement('el-1') },
    { ...makeElement('el-2', { id: 'el-2', tool: 'rect' }) },
  ];
  const cleared: WhiteboardElement[] = [];

  const diffAfterUndo = diffWhiteboardElements(cleared, all);
  assert.deepEqual(diffAfterUndo.removedIds, []);
  assert.equal(diffAfterUndo.added.length, 2);

  const diffAfterRedo = diffWhiteboardElements(all, cleared);
  assert.deepEqual(diffAfterRedo.removedIds.sort(), ['el-1', 'el-2']);
  assert.deepEqual(diffAfterRedo.added, []);
});

test('diffWhiteboardElements detects both additions and removals for undo/redo', () => {
  const current = [
    { ...makeElement('el-1') },
    { ...makeElement('el-2', { id: 'el-2', tool: 'rect' }) },
  ];
  const next = [{ ...makeElement('el-1') }];

  const diff = diffWhiteboardElements(current, next);
  assert.deepEqual(diff.removedIds, ['el-2']);
  assert.deepEqual(diff.added, []);
});

test('simplifyStrokePoints preserves endpoints while removing redundant micro-steps', () => {
  const dense = [
    { x: 0, y: 0 },
    { x: 0.5, y: 0.5 },
    { x: 1, y: 1 },
    { x: 10, y: 10 },
    { x: 10.5, y: 10.2 },
    { x: 25, y: 25 },
  ];
  const simplified = simplifyStrokePoints(dense, 3);
  assert.equal(simplified[0].x, 0);
  assert.equal(simplified[simplified.length - 1].x, 25);
  assert.ok(simplified.length < dense.length);
});
