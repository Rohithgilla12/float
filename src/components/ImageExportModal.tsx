import React, { useState, useRef, useLayoutEffect } from 'react';
import { Note } from '../types/note';
import { ThemeConfig } from '../types/theme';
import { X, Copy, Download, Check, Image as ImageIcon } from 'lucide-react';
import { haptics } from '../utils/audioHaptics';

interface ImageExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  note: Note;
  themeConfig: ThemeConfig;
  onShowToast: (msg: string) => void;
}

type BackdropTheme = 'obsidian' | 'sunset' | 'aurora' | 'sonoma';

const BACKDROPS: Record<BackdropTheme, { name: string; stops: [number, string][] }> = {
  sunset: { name: 'Amber Sunset', stops: [[0, '#FF6B4A'], [0.5, '#F59E0B'], [1, '#EC4899']] },
  aurora: { name: 'Cyber Aurora', stops: [[0, '#6366F1'], [0.5, '#A855F7'], [1, '#EC4899']] },
  obsidian: { name: 'Obsidian Noir', stops: [[0, '#18191E'], [1, '#0F1012']] },
  sonoma: { name: 'Sonoma Sky', stops: [[0, '#38BDF8'], [0.5, '#3B82F6'], [1, '#1D4ED8']] },
};

const cssGradient = (stops: [number, string][]) =>
  `linear-gradient(135deg, ${stops.map(([at, color]) => `${color} ${at * 100}%`).join(', ')})`;

export const MAX_CARD_LINES = 6;

export const cardLines = (content: string): string[] =>
  content
    .split('\n')
    .filter(l => l.trim().length > 0 && !l.startsWith('# '))
    .slice(0, MAX_CARD_LINES)
    .map(l =>
      l
        .replace(/^[-*]\s+\[ \]\s*/, '☐ ')
        .replace(/^[-*]\s+\[[xX]\]\s*/, '☑ ')
        .replace(/^[-*]\s+/, '• ')
        .replace(/^#+\s+/, ''),
    );

// Pixel sizes of the preview card's Tailwind classes, so the canvas draws the same card the preview shows.
const CARD_PAD = 32;
const WIN_BORDER = 1;
const WIN_PAD = 20;
const LIGHTS_ROW = 10 + 16;
const TITLE_LINE = 24;
const TITLE_GAP = 12;
const BODY_LINE = 19.5;
const BODY_GAP = 8;
const FOOTER_GAP = 20;
const FOOTER_RULE = 1;
const FOOTER_PAD = 12;
const FOOTER_LINE = 15;

export interface CardLayout {
  height: number;
  win: { x: number; y: number; w: number; h: number };
  textX: number;
  textWidth: number;
  titleY: number;
  body: { lineYs: number[]; lineHeight: number };
  footer: { ruleY: number; textY: number; lineHeight: number } | null;
}

export const cardLayout = (
  width: number,
  lineCount: number,
  opts: { trafficLights: boolean; watermark: boolean },
): CardLayout => {
  const inset = WIN_BORDER + WIN_PAD;
  const win = { x: CARD_PAD, y: CARD_PAD, w: width - CARD_PAD * 2, h: 0 };
  const titleY = win.y + inset + (opts.trafficLights ? LIGHTS_ROW : 0);
  const bodyTop = titleY + TITLE_LINE + TITLE_GAP;
  const lineYs = Array.from({ length: lineCount }, (_, i) => bodyTop + i * (BODY_LINE + BODY_GAP));
  const bodyBottom = lineCount ? lineYs[lineCount - 1] + BODY_LINE : bodyTop;
  const footer = opts.watermark
    ? { ruleY: bodyBottom + FOOTER_GAP, textY: bodyBottom + FOOTER_GAP + FOOTER_RULE + FOOTER_PAD, lineHeight: FOOTER_LINE }
    : null;
  const contentBottom = footer ? footer.textY + footer.lineHeight : bodyBottom;
  win.h = contentBottom + inset - win.y;
  return {
    height: win.y + win.h + CARD_PAD,
    win,
    textX: win.x + inset,
    textWidth: win.w - inset * 2,
    titleY,
    body: { lineYs, lineHeight: BODY_LINE },
    footer,
  };
};

const SANS = 'Geist, -apple-system, BlinkMacSystemFont, "SF Pro Text", Inter, sans-serif';
const MONO = '"Geist Mono", "SF Mono", "JetBrains Mono", Menlo, monospace';
const FONTS = { title: `bold 16px ${SANS}`, body: `12px ${SANS}`, footer: `10px ${MONO}` };

const fitText = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number) => {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(chars.slice(0, mid).join('') + '…').width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return chars.slice(0, lo).join('') + '…';
};

// CanvasRenderingContext2D.roundRect arrived in Safari 16, and the app supports the macOS 11 WebView.
const roundedRect = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
};

export const ImageExportModal: React.FC<ImageExportModalProps> = ({
  isOpen,
  onClose,
  note,
  themeConfig,
  onShowToast,
}) => {
  const [backdrop, setBackdrop] = useState<BackdropTheme>('sunset');
  const [showTrafficLights, setShowTrafficLights] = useState(true);
  const [showWatermark, setShowWatermark] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [copied, setCopied] = useState(false);

  const cardRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (isOpen) dialogRef.current?.focus();
  }, [isOpen]);

  if (!isOpen) return null;

  const title = note.title || 'Untitled Note';
  const lines = cardLines(note.content);

  const renderCardToBlob = async (): Promise<Blob | null> => {
    const cardEl = cardRef.current;
    if (!cardEl) return null;

    const width = cardEl.offsetWidth;
    const layout = cardLayout(width, lines.length, { trafficLights: showTrafficLights, watermark: showWatermark });
    const { height, win } = layout;
    const scale = 2;

    await Promise.all(Object.values(FONTS).map(f => document.fonts.load(f)));

    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.scale(scale, scale);

    // CSS 135deg runs at 45 degrees through the centre, with the far corners at 0% and 100%.
    const half = (width + height) / 4;
    const grad = ctx.createLinearGradient(width / 2 - half, height / 2 - half, width / 2 + half, height / 2 + half);
    for (const [at, color] of BACKDROPS[backdrop].stops) grad.addColorStop(at, color);
    ctx.beginPath();
    roundedRect(ctx, 0, 0, width, height, 16);
    ctx.fillStyle = grad;
    ctx.fill();

    const dark = themeConfig.isDark;
    ctx.fillStyle = dark ? '#141517' : '#FFFFFF';
    for (const [offsetY, blur] of [[20, 25], [8, 10]]) {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.1)';
      ctx.shadowOffsetY = offsetY;
      ctx.shadowBlur = blur;
      ctx.beginPath();
      roundedRect(ctx, win.x, win.y, win.w, win.h, 12);
      ctx.fill();
    }
    ctx.shadowColor = 'transparent';

    ctx.beginPath();
    roundedRect(ctx, win.x + 0.5, win.y + 0.5, win.w - 1, win.h - 1, 11.5);
    ctx.strokeStyle = dark ? 'rgba(255, 255, 255, 0.15)' : 'rgba(0, 0, 0, 0.1)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const top = win.y + WIN_BORDER + WIN_PAD;
    if (showTrafficLights) {
      ['#FF5F56', '#FFBD2E', '#27C93F'].forEach((color, i) => {
        ctx.beginPath();
        ctx.arc(layout.textX + 5 + i * 16, top + 5, 5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      });
    }

    ctx.textBaseline = 'middle';

    ctx.font = FONTS.title;
    ctx.letterSpacing = '-0.4px';
    ctx.fillStyle = dark ? '#FFFFFF' : '#000000';
    ctx.fillText(fitText(ctx, title, layout.textWidth), layout.textX, layout.titleY + TITLE_LINE / 2);
    ctx.letterSpacing = '0px';

    ctx.font = FONTS.body;
    ctx.fillStyle = dark ? 'rgba(255, 255, 255, 0.7)' : 'rgba(0, 0, 0, 0.7)';
    lines.forEach((line, i) => {
      ctx.fillText(fitText(ctx, line, layout.textWidth), layout.textX, layout.body.lineYs[i] + BODY_LINE / 2);
    });

    if (layout.footer) {
      const { ruleY, textY, lineHeight } = layout.footer;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
      ctx.fillRect(layout.textX, ruleY, layout.textWidth, FOOTER_RULE);
      ctx.font = FONTS.footer;
      ctx.fillStyle = dark ? 'rgba(255, 255, 255, 0.5)' : 'rgba(0, 0, 0, 0.5)';
      ctx.fillText('Float • ⌥Space', layout.textX, textY + lineHeight / 2);
      ctx.textAlign = 'right';
      ctx.fillText('float.gilla.fun', layout.textX + layout.textWidth, textY + lineHeight / 2);
    }

    return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  };

  const handleDownload = async () => {
    haptics.playClick();
    setExporting(true);
    try {
      const blob = await renderCardToBlob();
      if (!blob) throw new Error('Render failed');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(note.title || 'note').replace(/[^a-zA-Z0-9_-]/g, '_')}-card.png`;
      a.click();
      URL.revokeObjectURL(url);
      haptics.playSuccess();
      onShowToast('🖼️ Downloaded high-res PNG card!');
    } catch {
      onShowToast('Failed to export image');
    } finally {
      setExporting(false);
    }
  };

  const handleCopyToClipboard = async () => {
    haptics.playClick();
    setExporting(true);
    try {
      const blob = await renderCardToBlob();
      if (!blob) throw new Error('Render failed');
      if (navigator.clipboard && 'ClipboardItem' in window) {
        // eslint-disable-next-line no-undef
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
        haptics.playSuccess();
        onShowToast('📋 Copied visual card to clipboard!');
      } else {
        throw new Error('Clipboard API not supported');
      }
    } catch {
      onShowToast('Clipboard copy not supported on this browser');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fadeIn">
      <div className="absolute inset-0" onClick={onClose} />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="image-export-title"
        tabIndex={-1}
        className="relative z-10 w-full max-w-xl max-h-full rounded-2xl bg-[var(--bg-window-solid)] border border-[var(--border-highlight)] shadow-2xl flex flex-col overflow-hidden text-[var(--text-primary)] font-sans outline-none"
      >
        <div className="shrink-0 px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ImageIcon className="w-4 h-4 text-[var(--accent-color)]" />
            <h2 id="image-export-title" className="font-bold text-sm">Export Note as Image Card</h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto">
          {/* Live Preview Area */}
          <div className="p-6 flex items-center justify-center bg-black/10 overflow-hidden">
            <div
              ref={cardRef}
              style={{ background: cssGradient(BACKDROPS[backdrop].stops) }}
              className="w-full max-w-[460px] p-8 rounded-2xl shadow-2xl transition-all select-none"
            >
              {/* Window Container */}
              <div
                className={`rounded-xl border shadow-xl p-5 ${
                  themeConfig.isDark
                    ? 'bg-[#141517] border-white/15 text-white'
                    : 'bg-white border-black/10 text-black'
                }`}
              >
                {/* Traffic Lights */}
                {showTrafficLights && (
                  <div className="flex items-center gap-1.5 mb-4">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#FF5F56]" />
                    <span className="w-2.5 h-2.5 rounded-full bg-[#FFBD2E]" />
                    <span className="w-2.5 h-2.5 rounded-full bg-[#27C93F]" />
                  </div>
                )}

                {/* Title */}
                <h3 className="font-bold text-base tracking-tight mb-3 truncate">{title}</h3>

                {/* Content Preview */}
                <div className={`text-xs space-y-2 leading-relaxed ${themeConfig.isDark ? 'text-white/70' : 'text-black/70'}`}>
                  {lines.map((l, i) => (
                    <div key={i} className="truncate">
                      {l}
                    </div>
                  ))}
                </div>

                {/* Watermark */}
                {showWatermark && (
                  <div className="mt-5 pt-3 border-t border-white/10 flex items-center justify-between text-[10px] font-mono opacity-50">
                    <span>Float • ⌥Space</span>
                    <span>float.gilla.fun</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Controls */}
          <div className="p-5 border-t border-[var(--border-subtle)] space-y-4 text-xs">
            <div>
              <label className="text-[var(--text-secondary)] font-mono block mb-2">Backdrop Gradient</label>
              <div className="grid grid-cols-4 gap-2">
                {(Object.keys(BACKDROPS) as BackdropTheme[]).map(key => (
                  <button
                    key={key}
                    onClick={() => setBackdrop(key)}
                    className={`p-2 rounded-xl border text-center transition-all cursor-pointer flex flex-col items-center gap-1.5 min-w-0 ${
                      backdrop === key
                        ? 'border-[var(--accent-color)] bg-[var(--accent-glow)] text-[var(--text-primary)] font-semibold'
                        : 'border-[var(--border-subtle)] hover:border-[var(--border-highlight)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                    }`}
                  >
                    <span
                      style={{ background: cssGradient(BACKDROPS[key].stops) }}
                      className="w-6 h-6 rounded-full border border-[var(--border-window)] shadow-sm"
                    />
                    <span className="text-[11px] truncate max-w-full">{BACKDROPS[key].name}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--text-secondary)]">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showTrafficLights}
                  onChange={e => setShowTrafficLights(e.target.checked)}
                  className="rounded accent-[var(--accent-color)]"
                />
                <span>macOS Traffic Lights</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showWatermark}
                  onChange={e => setShowWatermark(e.target.checked)}
                  className="rounded accent-[var(--accent-color)]"
                />
                <span>Float Footer Watermark</span>
              </label>
            </div>
          </div>
        </div>

        <div className="shrink-0 p-5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-end gap-2.5">
          <button
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
          >
            Cancel
          </button>

          <button
            onClick={handleCopyToClipboard}
            disabled={exporting}
            className="px-4 py-2 rounded-xl border border-[var(--border-highlight)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-primary)] text-xs font-medium transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-[var(--accent-color)]" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'Copied!' : 'Copy Image'}</span>
          </button>

          <button
            onClick={handleDownload}
            disabled={exporting}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-black font-bold text-xs shadow-md shadow-amber-500/20 transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download PNG</span>
          </button>
        </div>
      </div>
    </div>
  );
};
