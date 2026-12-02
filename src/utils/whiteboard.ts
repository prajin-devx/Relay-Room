import type { Point, WhiteboardElement } from '../types/collaboration';

export interface WhiteboardState {
  elements: WhiteboardElement[];
  undoStack: WhiteboardElement[][];
  redoStack: WhiteboardElement[][];
}

export function createInitialWhiteboardState(initial: WhiteboardElement[] = []): WhiteboardState {
  return {
    elements: initial,
    undoStack: [],
    redoStack: [],
  };
}

export function addWhiteboardElement(
  state: WhiteboardState,
  element: WhiteboardElement,
): WhiteboardState {
  if (state.elements.some((el) => el.id === element.id)) {
    return state;
  }
  return {
    elements: [...state.elements, element],
    undoStack: [...state.undoStack.slice(-29), state.elements],
    redoStack: [],
  };
}

export function removeWhiteboardElement(
  state: WhiteboardState,
  elementId: string,
): WhiteboardState {
  if (!state.elements.some((el) => el.id === elementId)) {
    return state;
  }
  return {
    elements: state.elements.filter((el) => el.id !== elementId),
    undoStack: [...state.undoStack.slice(-29), state.elements],
    redoStack: [],
  };
}

export function clearWhiteboard(state: WhiteboardState): WhiteboardState {
  if (state.elements.length === 0) {
    return state;
  }
  return {
    elements: [],
    undoStack: [...state.undoStack.slice(-29), state.elements],
    redoStack: [],
  };
}

export function undoWhiteboard(state: WhiteboardState): WhiteboardState {
  if (state.undoStack.length === 0) return state;
  const previous = state.undoStack[state.undoStack.length - 1];
  return {
    elements: previous,
    undoStack: state.undoStack.slice(0, -1),
    redoStack: [...state.redoStack, state.elements],
  };
}

export function redoWhiteboard(state: WhiteboardState): WhiteboardState {
  if (state.redoStack.length === 0) return state;
  const next = state.redoStack[state.redoStack.length - 1];
  return {
    elements: next,
    undoStack: [...state.undoStack, state.elements],
    redoStack: state.redoStack.slice(0, -1),
  };
}

export interface WhiteboardElementDiff {
  added: WhiteboardElement[];
  removedIds: string[];
}

/**
 * Computes the operations needed to turn the current board into the target
 * board. Undo/redo can both add and remove elements, so broadcasts must cover
 * both directions.
 */
export function diffWhiteboardElements(
  current: readonly WhiteboardElement[],
  next: readonly WhiteboardElement[],
): WhiteboardElementDiff {
  const currentIds = new Set(current.map((element) => element.id));
  const nextIds = new Set(next.map((element) => element.id));
  return {
    added: next.filter((element) => !currentIds.has(element.id)),
    removedIds: current.filter((element) => !nextIds.has(element.id)).map((element) => element.id),
  };
}

export function distanceBetweenPoints(a: Point, b: Point): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

export function pointToSegmentDistance(p: Point, a: Point, b: Point): number {
  const lenSq = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  if (lenSq === 0) return distanceBetweenPoints(p, a);
  let t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return distanceBetweenPoints(p, {
    x: a.x + t * (b.x - a.x),
    y: a.y + t * (b.y - a.y),
  });
}

export function hitTestElement(element: WhiteboardElement, point: Point, tolerance = 12): boolean {
  if (element.points.length === 0) return false;

  if (element.tool === 'text') {
    const anchor = element.points[0];
    const width = Math.max(60, (element.text?.length || 4) * 9.5);
    const height = 28;
    return (
      point.x >= anchor.x - tolerance &&
      point.x <= anchor.x + width + tolerance &&
      point.y >= anchor.y - height - tolerance &&
      point.y <= anchor.y + tolerance
    );
  }

  if (element.tool === 'rect' || element.tool === 'ellipse') {
    const start = element.points[0];
    const end = element.points[element.points.length - 1];
    const minX = Math.min(start.x, end.x) - tolerance;
    const maxX = Math.max(start.x, end.x) + tolerance;
    const minY = Math.min(start.y, end.y) - tolerance;
    const maxY = Math.max(start.y, end.y) + tolerance;
    return point.x >= minX && point.x <= maxX && point.y >= minY && point.y <= maxY;
  }

  if (element.points.length === 1) {
    return distanceBetweenPoints(point, element.points[0]) <= tolerance + element.strokeWidth / 2;
  }

  for (let i = 0; i < element.points.length - 1; i++) {
    const dist = pointToSegmentDistance(point, element.points[i], element.points[i + 1]);
    if (dist <= tolerance + element.strokeWidth / 2) {
      return true;
    }
  }
  return false;
}

export function findHitElementId(
  elements: WhiteboardElement[],
  point: Point,
  tolerance = 12,
): string | null {
  for (let i = elements.length - 1; i >= 0; i--) {
    if (hitTestElement(elements[i], point, tolerance)) {
      return elements[i].id;
    }
  }
  return null;
}

export function simplifyStrokePoints(points: Point[], minDistance = 2.5): Point[] {
  if (points.length <= 2) return points;
  const result: Point[] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    if (distanceBetweenPoints(result[result.length - 1], points[i]) >= minDistance) {
      result.push(points[i]);
    }
  }
  result.push(points[points.length - 1]);
  return result;
}
