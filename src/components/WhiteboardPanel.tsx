import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Pen,
  Highlighter,
  Minus,
  ArrowUpRight,
  Square,
  Circle,
  Type,
  Eraser,
  Undo2,
  Redo2,
  Trash2,
  Download,
  Lock,
  FolderPlus,
  Loader2,
} from 'lucide-react';
import type {
  Point,
  RemoteCursor,
  WhiteboardElement,
  WhiteboardOpEnvelope,
  WhiteboardTool,
} from '../types/collaboration';
import {
  addWhiteboardElement,
  clearWhiteboard,
  createInitialWhiteboardState,
  diffWhiteboardElements,
  findHitElementId,
  redoWhiteboard,
  removeWhiteboardElement,
  simplifyStrokePoints,
  undoWhiteboard,
  type WhiteboardState,
} from '../utils/whiteboard';
import { decryptJson, encryptJson } from '../utils/crypto';

interface WhiteboardPanelProps {
  roomId: string;
  userId: string;
  userName: string;
  roomKey?: CryptoKey;
  initialOps: WhiteboardOpEnvelope[];
  incomingOp: WhiteboardOpEnvelope | null;
  remoteCursors: RemoteCursor[];
  onEmitOp: (op: WhiteboardOpEnvelope) => void;
  onEmitCursor: (pos: { x: number; y: number; color: string }) => void;
  onSaveSnapshotToVault?: (pngBytes: Uint8Array) => Promise<void>;
  onRequestUnlock: () => void;
}

const COLORS = [
  { label: 'Slate', value: '#0f172a' },
  { label: 'Indigo', value: '#4f46e5' },
  { label: 'Teal', value: '#0f766e' },
  { label: 'Amber', value: '#d97706' },
  { label: 'Crimson', value: '#dc2626' },
];

const STROKE_WIDTHS = [2, 4, 8];

export function WhiteboardPanel({
  userId,
  userName,
  roomKey,
  initialOps,
  incomingOp,
  remoteCursors,
  onEmitOp,
  onEmitCursor,
  onSaveSnapshotToVault,
  onRequestUnlock,
}: WhiteboardPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [tool, setTool] = useState<WhiteboardTool>('pen');
  const [color, setColor] = useState<string>('#4f46e5');
  const [strokeWidth, setStrokeWidth] = useState<number>(2);
  const [boardState, setBoardState] = useState<WhiteboardState>(() =>
    createInitialWhiteboardState(),
  );
  const [draftElement, setDraftElement] = useState<WhiteboardElement | null>(null);
  const [pendingTextAnchor, setPendingTextAnchor] = useState<Point | null>(null);
  const [textInputValue, setTextInputValue] = useState('');
  const [undecryptableCount, setUndecryptableCount] = useState(0);
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [snapshotNotice, setSnapshotNotice] = useState<{
    text: string;
    tone: 'success' | 'error';
  } | null>(null);
  const [, setCursorTick] = useState(0);

  const isDrawingRef = useRef(false);
  const draftRef = useRef<WhiteboardElement | null>(null);
  const lastCursorEmitRef = useRef(0);
  const snapshotNoticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (snapshotNoticeTimerRef.current !== null) {
        window.clearTimeout(snapshotNoticeTimerRef.current);
      }
    };
  }, []);

  // Remote cursors expire after four seconds; tick once per second so stale
  // labels disappear even if no further cursor events arrive.
  useEffect(() => {
    if (remoteCursors.length === 0) return;
    const timer = window.setInterval(() => setCursorTick((tick) => tick + 1), 1000);
    return () => window.clearInterval(timer);
  }, [remoteCursors.length]);

  useEffect(() => {
    let cancelled = false;

    async function hydrateInitialOps() {
      let state = createInitialWhiteboardState();
      let failed = 0;

      for (const op of initialOps) {
        if (op.opType === 'clear') {
          state = createInitialWhiteboardState();
          continue;
        }
        if (op.opType === 'remove' && op.targetId) {
          state = removeWhiteboardElement(state, op.targetId);
          continue;
        }
        if (op.opType === 'add') {
          if (op.plainElement) {
            state = addWhiteboardElement(state, op.plainElement);
          } else if (op.encryptedPayload && roomKey) {
            try {
              const el = await decryptJson<WhiteboardElement>(roomKey, op.encryptedPayload);
              state = addWhiteboardElement(state, el);
            } catch {
              failed += 1;
            }
          } else if (op.encryptedPayload && !roomKey) {
            failed += 1;
          }
        }
      }

      if (!cancelled) {
        setBoardState({ ...state, undoStack: [], redoStack: [] });
        setUndecryptableCount(failed);
      }
    }

    void hydrateInitialOps();
    return () => {
      cancelled = true;
    };
  }, [initialOps, roomKey]);

  useEffect(() => {
    if (!incomingOp) return;
    let cancelled = false;

    async function applyRemoteOp(op: WhiteboardOpEnvelope) {
      if (op.opType === 'clear') {
        if (!cancelled) setBoardState((prev) => clearWhiteboard(prev));
        return;
      }
      if (op.opType === 'remove' && op.targetId) {
        if (!cancelled) setBoardState((prev) => removeWhiteboardElement(prev, op.targetId!));
        return;
      }
      if (op.opType === 'add') {
        if (op.plainElement) {
          if (!cancelled) setBoardState((prev) => addWhiteboardElement(prev, op.plainElement!));
          return;
        }
        if (op.encryptedPayload && roomKey) {
          try {
            const el = await decryptJson<WhiteboardElement>(roomKey, op.encryptedPayload);
            if (!cancelled) setBoardState((prev) => addWhiteboardElement(prev, el));
          } catch {
            if (!cancelled) setUndecryptableCount((c) => c + 1);
          }
        } else if (op.encryptedPayload) {
          if (!cancelled) setUndecryptableCount((c) => c + 1);
        }
      }
    }

    void applyRemoteOp(incomingOp);
    return () => {
      cancelled = true;
    };
  }, [incomingOp, roomKey]);

  const drawElementOnCtx = useCallback((ctx: CanvasRenderingContext2D, el: WhiteboardElement) => {
    if (el.points.length === 0) return;
    ctx.save();
    ctx.globalAlpha = el.opacity;
    ctx.strokeStyle = el.color;
    ctx.fillStyle = el.color;
    ctx.lineWidth = el.strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (el.tool === 'text') {
      ctx.font = '600 15px "DM Sans", system-ui, sans-serif';
      ctx.fillText(el.text || '', el.points[0].x, el.points[0].y);
      ctx.restore();
      return;
    }

    if (el.tool === 'rect') {
      const start = el.points[0];
      const end = el.points[el.points.length - 1];
      ctx.strokeRect(start.x, start.y, end.x - start.x, end.y - start.y);
      ctx.restore();
      return;
    }

    if (el.tool === 'ellipse') {
      const start = el.points[0];
      const end = el.points[el.points.length - 1];
      const cx = (start.x + end.x) / 2;
      const cy = (start.y + end.y) / 2;
      const rx = Math.abs(end.x - start.x) / 2;
      const ry = Math.abs(end.y - start.y) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (el.tool === 'line' || el.tool === 'arrow') {
      const start = el.points[0];
      const end = el.points[el.points.length - 1];
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();

      if (el.tool === 'arrow') {
        const angle = Math.atan2(end.y - start.y, end.x - start.x);
        const headLen = Math.max(10, el.strokeWidth * 3.5);
        ctx.beginPath();
        ctx.moveTo(end.x, end.y);
        ctx.lineTo(
          end.x - headLen * Math.cos(angle - Math.PI / 6),
          end.y - headLen * Math.sin(angle - Math.PI / 6),
        );
        ctx.moveTo(end.x, end.y);
        ctx.lineTo(
          end.x - headLen * Math.cos(angle + Math.PI / 6),
          end.y - headLen * Math.sin(angle + Math.PI / 6),
        );
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    ctx.beginPath();
    ctx.moveTo(el.points[0].x, el.points[0].y);
    if (el.points.length === 1) {
      ctx.lineTo(el.points[0].x + 0.5, el.points[0].y + 0.5);
    } else {
      for (let i = 1; i < el.points.length - 1; i++) {
        const midX = (el.points[i].x + el.points[i + 1].x) / 2;
        const midY = (el.points[i].y + el.points[i + 1].y) / 2;
        ctx.quadraticCurveTo(el.points[i].x, el.points[i].y, midX, midY);
      }
      const last = el.points[el.points.length - 1];
      ctx.lineTo(last.x, last.y);
    }
    ctx.stroke();
    ctx.restore();
  }, []);

  const renderCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const rect = container.getBoundingClientRect();
    const width = Math.max(300, Math.floor(rect.width));
    const height = Math.max(260, Math.floor(rect.height));
    const dpr = window.devicePixelRatio || 1;

    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = '#e2e8f0';
    for (let gx = 24; gx < width; gx += 24) {
      for (let gy = 24; gy < height; gy += 24) {
        ctx.fillRect(gx, gy, 1.25, 1.25);
      }
    }

    for (const el of boardState.elements) {
      drawElementOnCtx(ctx, el);
    }
    if (draftElement) {
      drawElementOnCtx(ctx, draftElement);
    }
  }, [boardState.elements, draftElement, drawElementOnCtx]);

  useEffect(() => {
    renderCanvas();
  }, [renderCanvas]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(() => renderCanvas());
    observer.observe(container);
    return () => observer.disconnect();
  }, [renderCanvas]);

  function getCanvasPoint(e: React.PointerEvent<HTMLCanvasElement>): Point {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.round((e.clientX - rect.left) * 10) / 10,
      y: Math.round((e.clientY - rect.top) * 10) / 10,
    };
  }

  function createOpId(prefix: string): string {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function showSnapshotNotice(text: string, tone: 'success' | 'error') {
    if (snapshotNoticeTimerRef.current !== null) {
      window.clearTimeout(snapshotNoticeTimerRef.current);
    }
    setSnapshotNotice({ text, tone });
    snapshotNoticeTimerRef.current = window.setTimeout(
      () => setSnapshotNotice(null),
      tone === 'error' ? 6000 : 3000,
    );
  }

  async function broadcastElementAdd(element: WhiteboardElement) {
    if (!roomKey) return;
    const encryptedPayload = await encryptJson(roomKey, element);
    onEmitOp({
      // Op IDs must stay unique even when the same element is re-added after
      // undo/redo, because the server de-duplicates persisted ops by op ID.
      id: createOpId('wb-op'),
      opType: 'add',
      authorId: userId,
      authorName: userName,
      timestamp: Date.now(),
      encryptedPayload,
    });
  }

  function broadcastBoardDiff(nextElements: WhiteboardElement[]) {
    const { added, removedIds } = diffWhiteboardElements(boardState.elements, nextElements);
    for (const elementId of removedIds) {
      onEmitOp({
        id: createOpId('wb-rem'),
        opType: 'remove',
        targetId: elementId,
        authorId: userId,
        authorName: userName,
        timestamp: Date.now(),
      });
    }
    for (const element of added) {
      void broadcastElementAdd(element);
    }
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!roomKey) {
      onRequestUnlock();
      return;
    }

    const pt = getCanvasPoint(e);

    if (tool === 'text') {
      setPendingTextAnchor(pt);
      setTextInputValue('');
      return;
    }

    if (tool === 'eraser') {
      const hitId = findHitElementId(boardState.elements, pt, 14);
      if (hitId) {
        setBoardState((prev) => removeWhiteboardElement(prev, hitId));
        onEmitOp({
          id: createOpId('wb-rem'),
          opType: 'remove',
          targetId: hitId,
          authorId: userId,
          authorName: userName,
          timestamp: Date.now(),
        });
      }
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    isDrawingRef.current = true;

    const newEl: WhiteboardElement = {
      id: `wb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      tool,
      color,
      strokeWidth: tool === 'highlighter' ? strokeWidth * 3 : strokeWidth,
      opacity: tool === 'highlighter' ? 0.32 : 1,
      points: [pt],
      authorId: userId,
      authorName: userName,
      createdAt: Date.now(),
    };

    draftRef.current = newEl;
    setDraftElement(newEl);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const pt = getCanvasPoint(e);
    const now = Date.now();
    if (now - lastCursorEmitRef.current > 65) {
      lastCursorEmitRef.current = now;
      onEmitCursor({ x: pt.x, y: pt.y, color });
    }

    if (!isDrawingRef.current || !draftRef.current) return;

    const current = draftRef.current;
    const nextPoints =
      current.tool === 'pen' || current.tool === 'highlighter'
        ? [...current.points, pt]
        : [current.points[0], pt];

    const updated: WhiteboardElement = {
      ...current,
      points: nextPoints,
    };
    draftRef.current = updated;
    setDraftElement(updated);
  }

  function handlePointerUp() {
    if (!isDrawingRef.current || !draftRef.current) return;
    isDrawingRef.current = false;

    const finalEl: WhiteboardElement = {
      ...draftRef.current,
      points:
        draftRef.current.tool === 'pen' || draftRef.current.tool === 'highlighter'
          ? simplifyStrokePoints(draftRef.current.points, 2)
          : draftRef.current.points,
    };

    draftRef.current = null;
    setDraftElement(null);

    setBoardState((prev) => addWhiteboardElement(prev, finalEl));
    void broadcastElementAdd(finalEl);
  }

  function commitTextElement() {
    if (!pendingTextAnchor || !textInputValue.trim() || !roomKey) {
      setPendingTextAnchor(null);
      setTextInputValue('');
      return;
    }

    const textEl: WhiteboardElement = {
      id: `wb-txt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      tool: 'text',
      color,
      strokeWidth: 2,
      opacity: 1,
      points: [pendingTextAnchor],
      text: textInputValue.trim(),
      authorId: userId,
      authorName: userName,
      createdAt: Date.now(),
    };

    setBoardState((prev) => addWhiteboardElement(prev, textEl));
    void broadcastElementAdd(textEl);
    setPendingTextAnchor(null);
    setTextInputValue('');
  }

  function handleUndo() {
    if (boardState.undoStack.length === 0) return;
    const prevElements = boardState.undoStack[boardState.undoStack.length - 1];
    broadcastBoardDiff(prevElements);
    setBoardState((prev) => undoWhiteboard(prev));
  }

  function handleRedo() {
    if (boardState.redoStack.length === 0) return;
    const nextElements = boardState.redoStack[boardState.redoStack.length - 1];
    broadcastBoardDiff(nextElements);
    setBoardState((prev) => redoWhiteboard(prev));
  }

  function handleClear() {
    setBoardState((prev) => clearWhiteboard(prev));
    onEmitOp({
      id: createOpId('wb-clr'),
      opType: 'clear',
      authorId: userId,
      authorName: userName,
      timestamp: Date.now(),
    });
  }

  function handleExportPng() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement('a');
    link.download = `relayroom-whiteboard-${Date.now()}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  }

  async function handleSaveToVault() {
    if (!roomKey) {
      onRequestUnlock();
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas || !onSaveSnapshotToVault) return;
    setSavingSnapshot(true);
    setSnapshotNotice(null);
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Unable to capture whiteboard image.');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await onSaveSnapshotToVault(bytes);
      showSnapshotNotice('Saved encrypted snapshot to room files', 'success');
    } catch (err) {
      showSnapshotNotice(
        err instanceof Error ? err.message : 'Failed to save whiteboard snapshot.',
        'error',
      );
    } finally {
      setSavingSnapshot(false);
    }
  }

  const tools: { id: WhiteboardTool; label: string; icon: React.ReactNode }[] = [
    { id: 'pen', label: 'Pen', icon: <Pen className="w-4 h-4" /> },
    { id: 'highlighter', label: 'Highlighter', icon: <Highlighter className="w-4 h-4" /> },
    { id: 'line', label: 'Line', icon: <Minus className="w-4 h-4" /> },
    { id: 'arrow', label: 'Arrow', icon: <ArrowUpRight className="w-4 h-4" /> },
    { id: 'rect', label: 'Rectangle', icon: <Square className="w-4 h-4" /> },
    { id: 'ellipse', label: 'Circle', icon: <Circle className="w-4 h-4" /> },
    { id: 'text', label: 'Text', icon: <Type className="w-4 h-4" /> },
    { id: 'eraser', label: 'Eraser', icon: <Eraser className="w-4 h-4" /> },
  ];

  const activeCursors = remoteCursors.filter((c) => Date.now() - c.updatedAt < 4000);

  return (
    <div className="flex flex-col h-full bg-white border border-slate-200 rounded-xl overflow-hidden">
      {/* Toolbar */}
      <div className="px-3 py-2 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex items-center gap-1 flex-wrap"
          role="toolbar"
          aria-label="Whiteboard drawing tools"
        >
          {tools.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-label={item.label}
              title={item.label}
              onClick={() => setTool(item.id)}
              className={`p-2 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                tool === item.id
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
              }`}
            >
              {item.icon}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-1.5" role="group" aria-label="Stroke colors">
            {COLORS.map((swatch) => (
              <button
                key={swatch.value}
                type="button"
                aria-label={`Color ${swatch.label}`}
                onClick={() => setColor(swatch.value)}
                className={`w-5 h-5 rounded-full border transition-transform cursor-pointer ${
                  color === swatch.value
                    ? 'ring-2 ring-offset-1 ring-indigo-600 scale-110'
                    : 'border-slate-300'
                }`}
                style={{ backgroundColor: swatch.value }}
              />
            ))}
          </div>

          <div className="flex items-center gap-1 border-l border-slate-200 pl-2">
            {STROKE_WIDTHS.map((w) => (
              <button
                key={w}
                type="button"
                aria-label={`Stroke width ${w}px`}
                onClick={() => setStrokeWidth(w)}
                className={`px-2 py-1 text-[11px] font-mono rounded cursor-pointer ${
                  strokeWidth === w
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-200/70'
                }`}
              >
                {w}px
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 border-l border-slate-200 pl-2">
            <button
              type="button"
              aria-label="Undo"
              disabled={boardState.undoStack.length === 0}
              onClick={handleUndo}
              className="p-1.5 text-slate-600 hover:text-slate-900 disabled:opacity-35 rounded hover:bg-slate-200/70 cursor-pointer"
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label="Redo"
              disabled={boardState.redoStack.length === 0}
              onClick={handleRedo}
              className="p-1.5 text-slate-600 hover:text-slate-900 disabled:opacity-35 rounded hover:bg-slate-200/70 cursor-pointer"
            >
              <Redo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label="Clear whiteboard"
              onClick={handleClear}
              className="p-1.5 text-slate-600 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label="Export whiteboard as PNG"
              title="Download PNG"
              onClick={handleExportPng}
              className="p-1.5 text-slate-600 hover:text-slate-900 rounded hover:bg-slate-200/70 cursor-pointer"
            >
              <Download className="w-4 h-4" />
            </button>
            {onSaveSnapshotToVault && (
              <button
                type="button"
                disabled={savingSnapshot}
                onClick={() => void handleSaveToVault()}
                aria-label="Save whiteboard snapshot to encrypted room files"
                title="Save encrypted snapshot to Vault"
                className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-md whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                {savingSnapshot ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FolderPlus className="w-3.5 h-3.5" />
                )}
                <span className="hidden sm:inline">Save to Vault</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {!roomKey && (
        <div className="px-4 py-2.5 bg-amber-50 border-b border-amber-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-amber-900">
            <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
            <span>
              Room key required to draw or decrypt{' '}
              {undecryptableCount > 0 ? `${undecryptableCount} encrypted ` : ''}
              whiteboard items.
            </span>
          </div>
          <button
            type="button"
            onClick={onRequestUnlock}
            className="px-3 py-1 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded whitespace-nowrap shrink-0 cursor-pointer"
          >
            Unlock Key
          </button>
        </div>
      )}

      {/* Canvas Container */}
      <div
        ref={containerRef}
        className="relative flex-1 min-h-[300px] overflow-hidden select-none touch-none"
      >
        <canvas
          ref={canvasRef}
          data-testid="whiteboard-canvas"
          data-element-count={boardState.elements.length}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`block w-full h-full ${
            tool === 'eraser' ? 'cursor-cell' : tool === 'text' ? 'cursor-text' : 'cursor-crosshair'
          }`}
        />

        {pendingTextAnchor && (
          <div
            className="absolute z-20 flex items-center gap-1.5 bg-white border border-indigo-400 rounded-lg p-1.5 shadow-sm"
            style={{
              left: Math.max(8, Math.min(pendingTextAnchor.x, 380)),
              top: Math.max(8, pendingTextAnchor.y - 16),
            }}
          >
            <input
              type="text"
              autoFocus
              aria-label="Whiteboard text annotation"
              value={textInputValue}
              onChange={(e) => setTextInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitTextElement();
                if (e.key === 'Escape') setPendingTextAnchor(null);
              }}
              placeholder="Write text..."
              className="px-2 py-1 text-xs text-slate-900 border border-slate-200 rounded focus:outline-none focus:ring-1 focus:ring-indigo-500 w-40"
            />
            <button
              type="button"
              onClick={commitTextElement}
              className="px-2.5 py-1 text-xs font-medium text-white bg-indigo-600 rounded hover:bg-indigo-700 cursor-pointer"
            >
              Add
            </button>
          </div>
        )}

        {activeCursors.map((cursor) => (
          <div
            key={cursor.socketId}
            className="pointer-events-none absolute z-10 flex items-start gap-1"
            style={{
              transform: `translate(${cursor.x}px, ${cursor.y}px)`,
            }}
          >
            <span
              className="w-2.5 h-2.5 rounded-full border border-white"
              style={{ backgroundColor: cursor.color }}
            />
            <span className="px-1.5 py-0.5 text-[10px] font-medium text-white bg-slate-900/80 rounded">
              {cursor.name}
            </span>
          </div>
        ))}
      </div>

      {/* Footer Info */}
      <div className="px-3.5 py-1.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-[11px] text-slate-500">
        <span className="tabular-nums">{boardState.elements.length} objects on board</span>
        <span>
          {snapshotNotice ? (
            <span
              role={snapshotNotice.tone === 'error' ? 'alert' : 'status'}
              className={
                snapshotNotice.tone === 'error'
                  ? 'text-red-600 font-medium'
                  : 'text-emerald-700 font-medium'
              }
            >
              {snapshotNotice.text}
            </span>
          ) : roomKey ? (
            'AES-256-GCM encrypted sync'
          ) : (
            'Read-only until key unlocked'
          )}
        </span>
      </div>
    </div>
  );
}
