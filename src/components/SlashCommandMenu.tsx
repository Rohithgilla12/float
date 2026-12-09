import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  CheckSquare,
  Heading1,
  Heading2,
  Heading3,
  List,
  Code2,
  Lightbulb,
  Quote,
  Minus,
  Clock,
  Sparkles,
} from 'lucide-react';
import { SlashCommand } from '../types/note';

export interface SlashMenuPlacement {
  left: number;
  /** Set when the menu hangs below the caret. */
  top?: number;
  /** Set when it sits above, so it stays attached to the caret as the list shrinks. */
  bottom?: number;
  maxHeight: number;
}

interface SlashCommandMenuProps {
  /** The commands matching what was typed after the slash. The filter text lives in the note. */
  commands: SlashCommand[];
  selectedIndex: number;
  /** True when the arrow keys moved the selection, so the list follows it. Hovering must not scroll. */
  followSelection: boolean;
  onHover: (index: number) => void;
  onSelectCommand: (command: SlashCommand) => void;
  placement: SlashMenuPlacement;
}

const renderIcon = (iconName: string) => {
  const props = { className: 'w-4 h-4' };
  switch (iconName) {
    case 'CheckSquare': return <CheckSquare {...props} />;
    case 'Heading1': return <Heading1 {...props} />;
    case 'Heading2': return <Heading2 {...props} />;
    case 'Heading3': return <Heading3 {...props} />;
    case 'List': return <List {...props} />;
    case 'Code2': return <Code2 {...props} />;
    case 'Lightbulb': return <Lightbulb {...props} />;
    case 'Quote': return <Quote {...props} />;
    case 'Minus': return <Minus {...props} />;
    case 'Clock': return <Clock {...props} />;
    default: return <Sparkles {...props} />;
  }
};

/**
 * Tells a pointer that moved from one that is resting. The browser also reports the pointer when
 * the menu appears under it or the list scrolls beneath it, and those must not move the selection.
 */
export function pointerMoves() {
  let last: { x: number; y: number } | null = null;
  return ({ clientX: x, clientY: y }: { clientX: number; clientY: number }): boolean => {
    const moved = last !== null && (last.x !== x || last.y !== y);
    last = { x, y };
    return moved;
  };
}

export const SlashCommandMenu: React.FC<SlashCommandMenuProps> = ({
  commands,
  selectedIndex,
  followSelection,
  onHover,
  onSelectCommand,
  placement,
}) => {
  const selectedRef = useRef<HTMLDivElement>(null);
  const [pointerMoved] = useState(pointerMoves);

  useLayoutEffect(() => {
    if (followSelection) selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [followSelection, selectedIndex]);

  const selected = commands[selectedIndex];

  return (
    <div
      className="slash-popover absolute z-50 w-72 rounded-xl bg-[var(--bg-window-solid)] border border-[var(--border-highlight)] shadow-2xl p-1.5 backdrop-blur-xl"
      style={{
        top: placement.top,
        bottom: placement.bottom,
        left: placement.left,
        transformOrigin: placement.bottom === undefined ? undefined : 'bottom left',
      }}
      // The caret stays in the note while the menu is open, so a press here must not take focus.
      onMouseDown={e => e.preventDefault()}
    >
      {/* Focus stays in the note, so the highlighted command is announced from here. */}
      <div className="sr-only" aria-live="polite">
        {selected && `${selected.label}, ${selectedIndex + 1} of ${commands.length}`}
      </div>
      <div
        role="listbox"
        aria-label="Commands"
        className="overflow-y-auto space-y-0.5"
        style={{ maxHeight: placement.maxHeight }}
      >
        {commands.map((cmd, idx) => {
          const isSelected = idx === selectedIndex;
          return (
            <div
              key={cmd.id}
              ref={isSelected ? selectedRef : undefined}
              role="option"
              aria-selected={isSelected}
              onClick={() => onSelectCommand(cmd)}
              onMouseMove={e => {
                if (pointerMoved(e)) onHover(idx);
              }}
              className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                isSelected
                  ? 'bg-[var(--accent-glow)] text-[var(--text-primary)] border border-[color-mix(in_srgb,var(--accent-color)_30%,transparent)] font-medium'
                  : 'hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)] border border-transparent'
              }`}
            >
              <div className="flex items-center gap-2.5 truncate">
                <span
                  className={`w-6 h-6 rounded flex items-center justify-center shrink-0 ${
                    isSelected
                      ? 'bg-[color-mix(in_srgb,var(--accent-color)_20%,transparent)] text-[var(--accent-color)]'
                      : 'bg-[var(--bg-surface-hover)] text-[var(--text-muted)]'
                  }`}
                >
                  {renderIcon(cmd.icon)}
                </span>
                <div className="truncate">
                  <div className="text-xs truncate">{cmd.label}</div>
                  <div className="text-[10px] text-[var(--text-muted)] truncate">
                    {cmd.description}
                  </div>
                </div>
              </div>

              {isSelected && (
                <span className="text-[10px] font-mono text-[var(--text-muted)] shrink-0 pl-1" aria-hidden="true">
                  ↵
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
