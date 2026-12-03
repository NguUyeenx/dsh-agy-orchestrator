// Client UI half of @local/dsh-agy-orchestrator v3.0 — Precision Instrument Redesign
// Zero-build native DSH module consuming DSH's `--dsw-alias-*`, `--dsw-font-*`, and `--ds-*` tokens.
// Surfaces:
//   1. Header Capsule (`conversation.session.header.utilities`):
//      - Quiet instrument capsule with live worker indicator, model readout, and popover
//      - Dual segmented 5h/weekly quota gauges with reset countdowns and hairline scale ticks
//      - Keyboard-navigable grouped model selector (ArrowUp/ArrowDown/Enter/Escape), Scope, Mode, Effort, Auto-Pilot
//   2. Mission Control Tab (`betterSidebar.registerTab` -> "Agy Live"):
//      - Vertical node-rail Live X-Ray timeline with right-aligned tabular durations, live console, Kill & docked Steer bar
//      - Sticky Workspace Cache manager (Compact / Clear) & Artifact Knowledge Library (1-click Open in Sidebar)
window.__ModuleLoader__.load({
  id: '@local/dsh-agy-orchestrator',
  factory: (require) => {
    const React = require('react')
    const { createElement: h, useCallback, useEffect, useMemo, useRef, useState } = React

    const SLOT_NAME = 'conversation.session.header.utilities'
    const ENTRY_ID = 'dsh-agy-orchestrator:model-picker'
    const TAB_ID = 'agy-mission-control'
    const STYLE_ID = 'dsh-agy-orchestrator-v3-css'

    // -------------------------------------------------------------------------
    // Unified 1.5px-stroke SVG line icon set (zero emoji, zero stray Unicode)
    // -------------------------------------------------------------------------
    function svgIcon(size, children, extraProps = {}) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        style: { flexShrink: 0, display: 'block' },
        ...extraProps,
      }, ...children)
    }

    const Icons = {
      // Signature instrument mark: concentric orbital node (replaces AI sparkle)
      Orbit: (s = 14) => svgIcon(s, [
        h('circle', { key: 'c', cx: 8, cy: 8, r: 2.25 }),
        h('path', { key: 'a', d: 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9' }),
        h('circle', { key: 'd', cx: 12.6, cy: 4.4, r: 1, fill: 'currentColor', stroke: 'none' }),
      ]),
      ChevronDown: (s = 14) => svgIcon(s, [h('path', { key: 'p', d: 'M4.5 6.25L8 9.75l3.5-3.5' })]),
      Refresh: (s = 14) => svgIcon(s, [
        h('path', { key: 'a', d: 'M13 8a5 5 0 1 1-1.3-3.35' }),
        h('path', { key: 'b', d: 'M13 3.25V6h-2.75' }),
      ]),
      Close: (s = 14) => svgIcon(s, [
        h('path', { key: 'a', d: 'M4.5 4.5l7 7' }),
        h('path', { key: 'b', d: 'M11.5 4.5l-7 7' }),
      ]),
      Check: (s = 14) => svgIcon(s, [h('path', { key: 'p', d: 'M3.5 8.5l2.8 2.8L12.5 5' })]),
      Pin: (s = 12) => svgIcon(s, [
        h('path', { key: 'a', d: 'M9.8 2.6l3.6 3.6-1.4 1.4-1-.4-2.2 2.2.4 1.8-1.2 1.2-2.2-2.2-3 3' }),
        h('path', { key: 'b', d: 'M5.8 10.2L3.6 8l1.2-1.2 1.8.4 2.2-2.2-.4-1 1.4-1.4' }),
      ]),
      Search: (s = 14) => svgIcon(s, [
        h('circle', { key: 'c', cx: 7, cy: 7, r: 4.25 }),
        h('path', { key: 'h', d: 'M10.2 10.2L13.25 13.25' }),
      ]),
      PanelOpen: (s = 14) => svgIcon(s, [
        h('rect', { key: 'r', x: 2.25, y: 2.75, width: 11.5, height: 10.5, rx: 1.75 }),
        h('path', { key: 'l', d: 'M9.5 2.75v10.5' }),
      ]),
      Activity: (s = 14) => svgIcon(s, [
        h('path', { key: 'p', d: 'M1.75 8h2.5l1.75-4.25L8.75 12l1.75-4h3.75' }),
      ]),
      Layers: (s = 14) => svgIcon(s, [
        h('path', { key: 'a', d: 'M8 2.5L2.25 5.5 8 8.5l5.75-3L8 2.5z' }),
        h('path', { key: 'b', d: 'M2.25 8.25L8 11.25l5.75-3' }),
        h('path', { key: 'c', d: 'M2.25 10.75L8 13.75l5.75-3' }),
      ]),
      FileText: (s = 14) => svgIcon(s, [
        h('path', { key: 'a', d: 'M4 2.25h5.25L12.5 5.5v8.25H4V2.25z' }),
        h('path', { key: 'b', d: 'M9.25 2.25V5.5h3.25' }),
        h('path', { key: 'c', d: 'M6 8.5h4M6 10.75h2.75' }),
      ]),
      Stop: (s = 12) => svgIcon(s, [
        h('rect', { key: 'r', x: 4, y: 4, width: 8, height: 8, rx: 1.25, fill: 'currentColor', stroke: 'none' }),
      ]),
      Send: (s = 14) => svgIcon(s, [
        h('path', { key: 'a', d: 'M13.25 2.75L7.25 8.75' }),
        h('path', { key: 'b', d: 'M13.25 2.75L9.5 13.25l-2.25-4.5-4.5-2.25 10.5-3.75z' }),
      ]),
      Compress: (s = 12) => svgIcon(s, [
        h('path', { key: 'a', d: 'M3 8h10' }),
        h('path', { key: 'b', d: 'M8 2.5V6m0 0L6 4m2 2l2-2' }),
        h('path', { key: 'c', d: 'M8 13.5V10m0 0l-2 2m2-2l2 2' }),
      ]),
      Trash: (s = 12) => svgIcon(s, [
        h('path', { key: 'a', d: 'M3.25 4.5h9.5' }),
        h('path', { key: 'b', d: 'M6 4.5V3h4v1.5' }),
        h('path', { key: 'c', d: 'M4.75 4.5l.5 8.25h5.5l.5-8.25' }),
      ]),
      Copy: (s = 12) => svgIcon(s, [
        h('rect', { key: 'a', x: 5.5, y: 5.5, width: 7.5, height: 7.5, rx: 1.25 }),
        h('path', { key: 'b', d: 'M3 10.5V3.75A.75.75 0 0 1 3.75 3H10.5' }),
      ]),
      ArrowUpRight: (s = 12) => svgIcon(s, [
        h('path', { key: 'a', d: 'M5 11L11 5' }),
        h('path', { key: 'b', d: 'M6 5h5v5' }),
      ]),
    }

    // -------------------------------------------------------------------------
    // Token-native CSS on strict 4px grid, nested radii, single easing curve
    // -------------------------------------------------------------------------
    const CSS_TEXT = `
:root {
  --agy-ease: cubic-bezier(0.22, 1, 0.36, 1);
  --agy-mono: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
}
@keyframes agyPopoverIn {
  from { opacity: 0; transform: translateY(-4px) scale(0.99); }
  to   { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes agySpin {
  from { transform: rotate(0deg); }
  to   { transform: rotate(360deg); }
}
@keyframes agyLiveRing {
  0%   { transform: scale(0.95); opacity: 0.75; }
  70%  { transform: scale(1.75); opacity: 0; }
  100% { transform: scale(1.75); opacity: 0; }
}

.agy-wrap { position: relative; display: inline-flex; align-items: center; }

/* Header trigger capsule: 28px native DSH control height, quiet chrome */
.agy-trigger {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  padding: 0 8px 0 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22));
  background: var(--dsw-alias-button-floating-fill, var(--dsw-alias-bg-layer-1, transparent));
  color: var(--dsw-alias-label-primary, inherit);
  font: var(--dsw-font-xxs-12, 500 12px/16px inherit);
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
  transition: background-color 140ms var(--agy-ease), border-color 140ms var(--agy-ease), transform 120ms var(--agy-ease);
}
.agy-trigger:hover {
  background: var(--dsw-alias-button-floating-hover, var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1)));
  border-color: var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.34));
}
.agy-trigger:active { transform: scale(0.98); }
.agy-trigger:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb);
  outline-offset: 1px;
}
.agy-trigger[data-open="true"] {
  background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12)));
  border-color: var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.38));
}
.agy-trigger[data-mode="pinned"] {
  border-color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #2563eb));
}
.agy-trigger-prefix {
  color: var(--dsw-alias-label-tertiary, inherit);
  font-family: var(--agy-mono);
  font-size: 11px;
  font-weight: 500;
}
.agy-trigger-model {
  color: var(--dsw-alias-label-primary, inherit);
  font-weight: 500;
  max-width: 148px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.agy-trigger-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--dsw-alias-label-secondary, inherit);
  font-family: var(--agy-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.agy-trigger-pin {
  display: inline-flex;
  align-items: center;
  color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #2563eb));
}
.agy-trigger-caret {
  color: var(--dsw-alias-label-tertiary, inherit);
  transition: transform 160ms var(--agy-ease);
}
.agy-trigger[data-open="true"] .agy-trigger-caret { transform: rotate(180deg); }

/* Live status dot (only animates ring when workers are genuinely active) */
.agy-dot-box {
  position: relative;
  width: 8px;
  height: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.agy-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--dsw-alias-label-tertiary, #737373);
}
.agy-dot[data-tone="ok"]    { background: var(--dsw-alias-state-success-primary, #16a34a); }
.agy-dot[data-tone="warn"]  { background: var(--dsw-alias-state-warn-primary, #d97706); }
.agy-dot[data-tone="error"] { background: var(--dsw-alias-state-error-primary, #dc2626); }
.agy-dot[data-tone="live"]  { background: var(--dsw-alias-state-success-primary, #16a34a); }
.agy-dot-ring {
  position: absolute;
  inset: 0;
  border-radius: 999px;
  border: 1.5px solid var(--dsw-alias-state-success-primary, #16a34a);
  animation: agyLiveRing 1.8s var(--agy-ease) infinite;
}

/* Floating Popover: 12px outer radius, clean surface step + subtle neutral shadow */
.agy-pop {
  position: fixed;
  z-index: 99999;
  width: 368px;
  max-height: min(640px, 84vh);
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, #171717);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.14), 0 2px 6px rgba(0, 0, 0, 0.06);
  font: var(--dsw-font-xxs-12, 400 12px/16px inherit);
  overflow: hidden;
  animation: agyPopoverIn 180ms var(--agy-ease) both;
}

.agy-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 44px;
  padding: 0 12px 0 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  flex-shrink: 0;
}
.agy-pop-brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-primary, inherit);
  font-size: 13px;
  font-weight: 500;
}
.agy-pop-brand-icon { color: var(--dsw-alias-label-secondary, inherit); }
.agy-pop-ver {
  font-family: var(--agy-mono);
  font-size: 11px;
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary, inherit);
  font-variant-numeric: tabular-nums;
}
.agy-pop-actions { display: inline-flex; align-items: center; gap: 4px; }

/* Standard 28px icon button (DSH native kit scale) */
.agy-icon-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  cursor: pointer;
  transition: background-color 140ms var(--agy-ease), color 140ms var(--agy-ease), transform 120ms var(--agy-ease);
}
.agy-icon-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
  color: var(--dsw-alias-label-primary, inherit);
}
.agy-icon-btn:active:not(:disabled) { transform: scale(0.96); }
.agy-icon-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb);
  outline-offset: -1px;
}
.agy-icon-btn:disabled { opacity: 0.4; cursor: default; }
.agy-spin { animation: agySpin 0.8s linear infinite; }

/* Quiet secondary action button */
.agy-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22));
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.06));
  color: var(--dsw-alias-label-primary, inherit);
  font: var(--dsw-font-xxs-12, 500 12px/16px inherit);
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms var(--agy-ease), border-color 140ms var(--agy-ease), color 140ms var(--agy-ease), transform 120ms var(--agy-ease);
}
.agy-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
  border-color: var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.34));
}
.agy-btn:active:not(:disabled) { transform: scale(0.98); }
.agy-btn:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 1px; }
.agy-btn:disabled { opacity: 0.45; cursor: default; }
.agy-btn-sm { height: 24px; padding: 0 8px; font-size: 11px; border-radius: 5px; }
.agy-btn-primary {
  background: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #2563eb));
  border-color: transparent;
  color: #ffffff;
}
.agy-btn-primary:hover:not(:disabled) {
  opacity: 0.92;
  background: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #2563eb));
}
.agy-btn-danger {
  color: var(--dsw-alias-state-error-primary, #dc2626);
  border-color: var(--dsw-alias-border-l2, rgba(220, 38, 38, 0.28));
  background: transparent;
}
.agy-btn-danger:hover:not(:disabled) {
  border-color: var(--dsw-alias-state-error-primary, #dc2626);
  background: rgba(220, 38, 38, 0.08);
}

/* Moment 1: Precision Dual Telemetry Quota Strip */
.agy-quota-strip {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.04));
  flex-shrink: 0;
}
.agy-gauge {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  background: var(--dsw-alias-bg-layer-1, transparent);
}
.agy-gauge-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.agy-gauge-name {
  font-size: 11px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary, inherit);
}
.agy-gauge-val {
  font-family: var(--agy-mono);
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, inherit);
  font-variant-numeric: tabular-nums;
}
.agy-meter {
  position: relative;
  height: 6px;
  border-radius: 3px;
  background: var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18));
  overflow: hidden;
}
.agy-meter-fill {
  position: absolute;
  inset: 0;
  transform-origin: left center;
  border-radius: 3px;
  transition: transform 240ms var(--agy-ease);
}
.agy-meter-fill[data-tone="ok"]    { background: var(--dsw-alias-state-success-primary, #16a34a); }
.agy-meter-fill[data-tone="warn"]  { background: var(--dsw-alias-state-warn-primary, #d97706); }
.agy-meter-fill[data-tone="error"] { background: var(--dsw-alias-state-error-primary, #dc2626); }
.agy-meter-ticks {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-image: linear-gradient(
    to right,
    transparent calc(25% - 0.5px), var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.55)) 25%, transparent calc(25% + 0.5px),
    transparent calc(50% - 0.5px), var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.55)) 50%, transparent calc(50% + 0.5px),
    transparent calc(75% - 0.5px), var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.55)) 75%, transparent calc(75% + 0.5px)
  );
  opacity: 0.7;
}
.agy-gauge-sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-family: var(--agy-mono);
  font-size: 10px;
  color: var(--dsw-alias-label-tertiary, inherit);
  font-variant-numeric: tabular-nums;
}

/* Inline live workers strip inside popover (shown only when jobs are active) */
.agy-live-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  background: var(--dsw-alias-interactive-bg-hover-accent, rgba(37, 99, 235, 0.06));
  flex-shrink: 0;
}
.agy-live-strip-info {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
  color: var(--dsw-alias-label-primary, inherit);
}
.agy-live-strip-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Controls Matrix inside Popover */
.agy-controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  flex-shrink: 0;
}
.agy-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 28px;
}
.agy-row-label {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, inherit);
  flex-shrink: 0;
}

/* Segmented control: 8px outer radius, 2px pad, 6px inner radius */
.agy-seg {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.1));
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  gap: 2px;
}
.agy-seg-item {
  height: 24px;
  padding: 0 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms var(--agy-ease), color 140ms var(--agy-ease);
}
.agy-seg-item:hover { color: var(--dsw-alias-label-primary, inherit); }
.agy-seg-item:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: -1px; }
.agy-seg-item[data-active="true"] {
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, inherit);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

/* Compact option chips (Effort & Auto-Pilot switches) */
.agy-chips { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
.agy-chip {
  box-sizing: border-box;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms var(--agy-ease), border-color 140ms var(--agy-ease), color 140ms var(--agy-ease);
}
.agy-chip:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1));
  color: var(--dsw-alias-label-primary, inherit);
}
.agy-chip:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb); outline-offset: 1px; }
.agy-chip[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-hover-accent, rgba(37, 99, 235, 0.1));
  border-color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #2563eb));
  color: var(--dsw-alias-label-primary, inherit);
}

/* Search field */
.agy-search-box {
  position: relative;
  display: flex;
  align-items: center;
  padding: 8px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  flex-shrink: 0;
}
.agy-search-icon {
  position: absolute;
  left: 24px;
  color: var(--dsw-alias-label-tertiary, inherit);
  pointer-events: none;
}
.agy-search-input {
  box-sizing: border-box;
  width: 100%;
  height: 32px;
  padding: 0 36px 0 32px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22));
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.06));
  color: var(--dsw-alias-label-primary, inherit);
  font-size: 12px;
  outline: none;
  transition: border-color 140ms var(--agy-ease), background-color 140ms var(--agy-ease);
}
.agy-search-input:focus {
  border-color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #2563eb));
  background: var(--dsw-alias-bg-layer-1, transparent);
}
.agy-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 18px;
  min-width: 18px;
  padding: 0 4px;
  border-radius: 4px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-tertiary, inherit);
  font-family: var(--agy-mono);
  font-size: 10px;
  line-height: 1;
}
.agy-search-kbd { position: absolute; right: 24px; pointer-events: none; }

/* Model list: consistent 36px row height, aligned columns, sentence-case group labels */
.agy-list {
  flex: 1;
  min-height: 140px;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.agy-group-label {
  padding: 12px 8px 4px;
  font-size: 11px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary, inherit);
}
.agy-group-label:first-child { padding-top: 4px; }
.agy-model-row {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 36px;
  padding: 4px 8px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-primary, inherit);
  cursor: pointer;
  text-align: left;
  width: 100%;
  transition: background-color 120ms var(--agy-ease), border-color 120ms var(--agy-ease);
}
.agy-model-row:hover,
.agy-model-row[data-focused="true"] {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.08));
}
.agy-model-row[data-selected="true"] {
  background: var(--dsw-alias-interactive-bg-hover-accent, rgba(37, 99, 235, 0.07));
  border-color: var(--dsw-alias-border-l2, rgba(37, 99, 235, 0.24));
}
.agy-model-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.agy-model-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, inherit);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.agy-model-id {
  font-family: var(--agy-mono);
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, inherit);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agy-model-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #2563eb));
}
/* Compact inline tier/variant selector inside each family row */
.agy-variant-seg {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.1));
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  gap: 2px;
  flex-shrink: 0;
}
.agy-variant-btn {
  height: 22px;
  padding: 0 7px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font-family: var(--agy-mono);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms var(--agy-ease), color 120ms var(--agy-ease);
}
.agy-variant-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.14));
  color: var(--dsw-alias-label-primary, inherit);
}
.agy-variant-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb);
  outline-offset: -1px;
}
.agy-variant-btn[data-selected="true"] {
  background: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #2563eb));
  color: #ffffff;
}

.agy-pop-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 32px;
  padding: 0 16px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.04));
  color: var(--dsw-alias-label-tertiary, inherit);
  font-size: 11px;
  flex-shrink: 0;
}
.agy-foot-hints { display: inline-flex; align-items: center; gap: 8px; }
.agy-foot-hint { display: inline-flex; align-items: center; gap: 4px; }

.agy-banner {
  padding: 8px 16px;
  font-size: 11px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  flex-shrink: 0;
}
.agy-banner-error { color: var(--dsw-alias-state-error-primary, #dc2626); background: rgba(220, 38, 38, 0.07); }
.agy-banner-warn  { color: var(--dsw-alias-state-warn-primary, #d97706); background: rgba(217, 119, 6, 0.07); }

/* ============================================================================
   Mission Control Sidebar Tab ("Agy Live") — Flight-deck instrument layout
   ============================================================================ */
.agy-mc {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  font: var(--dsw-font-xxs-12, 400 12px/16px inherit);
  overflow: hidden;
}
.agy-mc-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 44px;
  padding: 0 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.16));
  flex-shrink: 0;
}
.agy-mc-tabs { display: inline-flex; align-items: center; gap: 4px; }
.agy-mc-tab {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 140ms var(--agy-ease), color 140ms var(--agy-ease);
}
.agy-mc-tab:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1));
  color: var(--dsw-alias-label-primary, inherit);
}
.agy-mc-tab[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-hover-accent, rgba(37, 99, 235, 0.1));
  color: var(--dsw-alias-label-primary, inherit);
}
.agy-mc-count {
  font-family: var(--agy-mono);
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, inherit);
  font-variant-numeric: tabular-nums;
}
.agy-mc-tab[data-active="true"] .agy-mc-count {
  color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #2563eb));
}

/* Telemetry summary ribbon inside Mission Control */
.agy-mc-metrics {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.04));
  flex-shrink: 0;
}
.agy-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 12px;
  border-right: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.12));
}
.agy-metric:last-child { border-right: none; }
.agy-metric-label { font-size: 11px; color: var(--dsw-alias-label-tertiary, inherit); }
.agy-metric-val {
  font-family: var(--agy-mono);
  font-size: 15px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, inherit);
  font-variant-numeric: tabular-nums;
}

.agy-mc-body {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* Job / Thread / Artifact card: 10px radius, hairline border, consistent 12px padding */
.agy-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
  background: var(--dsw-alias-bg-layer-1, transparent);
  transition: border-color 140ms var(--agy-ease), background-color 140ms var(--agy-ease);
}
.agy-card:hover { border-color: var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.32)); }
.agy-card[data-selected="true"] {
  border-color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #2563eb));
}
.agy-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
}
.agy-card-title-wrap { display: flex; align-items: center; gap: 8px; min-width: 0; }
.agy-card-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, inherit);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agy-card-time {
  font-family: var(--agy-mono);
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, inherit);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.agy-card-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-family: var(--agy-mono);
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, inherit);
  font-variant-numeric: tabular-nums;
}
.agy-status-text {
  font-family: var(--agy-mono);
  font-size: 11px;
  font-weight: 500;
}
.agy-status-text[data-status="running"] { color: var(--dsw-alias-state-success-primary, #16a34a); }
.agy-status-text[data-status="done"]    { color: var(--dsw-alias-label-secondary, inherit); }
.agy-status-text[data-status="refused"] { color: var(--dsw-alias-state-warn-primary, #d97706); }
.agy-status-text[data-status="error"],
.agy-status-text[data-status="aborted"] { color: var(--dsw-alias-state-error-primary, #dc2626); }

/* Moment 2: Vertical Node-Rail X-Ray Timeline */
.agy-rail {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 8px 8px 20px;
  max-height: 184px;
  overflow-y: auto;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.04));
}
.agy-rail::before {
  content: '';
  position: absolute;
  left: 11px;
  top: 12px;
  bottom: 12px;
  width: 1px;
  background: var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
}
.agy-step {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: baseline;
  gap: 8px;
  font-family: var(--agy-mono);
  font-size: 11px;
  line-height: 16px;
}
.agy-step-node {
  position: absolute;
  left: -12px;
  top: 5px;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  border: 1.5px solid var(--dsw-alias-label-tertiary, #737373);
  box-sizing: border-box;
}
.agy-step-node[data-state="DONE"] {
  background: var(--dsw-alias-label-secondary, #525252);
  border-color: var(--dsw-alias-label-secondary, #525252);
}
.agy-step-node[data-state="RUNNING"] {
  border-color: var(--dsw-alias-state-success-primary, #16a34a);
  background: var(--dsw-alias-state-success-primary, #16a34a);
}
.agy-step-text {
  color: var(--dsw-alias-label-primary, inherit);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agy-step-type { color: var(--dsw-alias-label-secondary, inherit); }
.agy-step-dur {
  color: var(--dsw-alias-label-tertiary, inherit);
  font-variant-numeric: tabular-nums;
}

.agy-console {
  margin: 0;
  padding: 8px 10px;
  max-height: 176px;
  overflow: auto;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.05));
  color: var(--dsw-alias-label-primary, inherit);
  font-family: var(--agy-mono);
  font-size: 11px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
}

/* Docked Steer input inside expanded job card */
.agy-steer {
  display: flex;
  align-items: center;
  gap: 8px;
}
.agy-steer-input {
  box-sizing: border-box;
  flex: 1;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.06));
  color: var(--dsw-alias-label-primary, inherit);
  font-size: 12px;
  outline: none;
}
.agy-steer-input:focus {
  border-color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #2563eb));
  background: var(--dsw-alias-bg-layer-1, transparent);
}

.agy-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 36px 20px;
  text-align: center;
  color: var(--dsw-alias-label-tertiary, inherit);
}
.agy-empty-title { font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-secondary, inherit); }
.agy-empty-sub   { font-size: 11px; max-width: 260px; line-height: 1.5; }
`

    function ensureStyles() {
      if (typeof document === 'undefined') return () => {}
      let el = document.getElementById(STYLE_ID)
      if (!el) {
        el = document.createElement('style')
        el.id = STYLE_ID
        el.textContent = CSS_TEXT
        document.head.appendChild(el)
      }
      return () => {
        const cur = document.getElementById(STYLE_ID)
        if (cur) cur.remove()
      }
    }

    function apiUrl(method) {
      const baseStr = (typeof document !== 'undefined' && document.baseURI) ? document.baseURI : window.location.href
      const base = new URL(baseStr)
      base.search = ''
      base.hash = ''
      if (!base.pathname.endsWith('/')) base.pathname += '/'
      return new URL(`agy-orchestrator/api/${method}`, base).href
    }

    async function callApi(method, payload) {
      const resp = await fetch(apiUrl(method), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload || {}),
      })
      const json = await resp.json().catch(() => null)
      if (!resp.ok || !json || json.ok !== true) {
        throw new Error(json?.error?.message || `HTTP ${resp.status}`)
      }
      return json.data
    }

    const TIER_ORDER = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4 }
    const TIER_SHORT = { low: 'Low', medium: 'Med', high: 'High', xhigh: 'XHigh', max: 'Max' }

    /**
     * Collapse flat models (`gemini-4-neon-low/medium/high/xhigh`, `claude-opus-5-5-low/medium/high`,
     * `Orchestrator (Neon/Carbon/Argon)`) into compact 1-row family entries with inline variant pills.
     */
    function buildModelFamilyGroups(models) {
      const familyMap = new Map()
      for (const m of models || []) {
        const id = String(m.id || '')
        const label = String(m.label || id)
        const provider = m.quotaGroup === 'claude' ? 'Claude' : (m.quotaGroup === 'gemini' ? 'Gemini' : 'Other')

        let familyKey = id
        let familyName = label
        let variantKey = ''
        let variantLabel = ''
        let sortRank = 99

        const tierMatch = id.match(/^(.+)-(low|medium|high|xhigh|max)$/i)
        const parenMatch = label.match(/^(.+?)\s*\(([^)]+)\)\s*$/)

        if (tierMatch) {
          familyKey = tierMatch[1].toLowerCase()
          variantKey = tierMatch[2].toLowerCase()
          variantLabel = TIER_SHORT[variantKey] || variantKey
          sortRank = TIER_ORDER[variantKey] ?? 50
          familyName = parenMatch ? parenMatch[1].trim() : (m.family || familyKey)
        } else if (parenMatch && /^orchestrator$/i.test(parenMatch[1].trim())) {
          familyKey = 'orchestrator'
          familyName = 'Orchestrator'
          variantKey = parenMatch[2].trim().toLowerCase()
          variantLabel = parenMatch[2].trim()
          sortRank = variantKey === 'neon' ? 0 : (variantKey === 'carbon' ? 1 : (variantKey === 'argon' ? 2 : 10))
        }

        if (!familyMap.has(familyKey)) {
          familyMap.set(familyKey, { key: familyKey, name: familyName, provider, variants: [] })
        }
        familyMap.get(familyKey).variants.push({
          ...m,
          variantKey,
          variantLabel,
          sortRank,
        })
      }

      const byProvider = new Map()
      for (const fam of familyMap.values()) {
        fam.variants.sort((a, b) => a.sortRank - b.sortRank)
        if (!byProvider.has(fam.provider)) byProvider.set(fam.provider, [])
        byProvider.get(fam.provider).push(fam)
      }
      return [...byProvider.entries()]
    }

    function pickDefaultVariant(variants, currentModelId) {
      if (!variants || variants.length === 0) return null
      // Preserve current tier when jumping between families (e.g. Neon High -> Opus High)
      const curTierMatch = String(currentModelId || '').match(/-(low|medium|high|xhigh|max)$/i)
      if (curTierMatch) {
        const wanted = curTierMatch[1].toLowerCase()
        const sameTier = variants.find((v) => v.variantKey === wanted)
        if (sameTier) return sameTier
      }
      return variants.find((v) => v.variantKey === 'high')
        || variants.find((v) => v.variantKey === 'medium')
        || variants[variants.length - 1]
    }

    function shortModelName(modelId, models) {
      if (!modelId) return 'Default'
      const hit = (models || []).find((m) => m.id === modelId)
      if (hit && hit.label) {
        return hit.label
          .replace(/^Gemini 4\s+/i, '')
          .replace(/^Claude\s+/i, '')
          .replace(/\s+\(/, ' ')
          .replace(/\)$/, '')
      }
      return modelId
    }

    function quotaTone(pct) {
      if (typeof pct !== 'number') return 'neutral'
      if (pct >= 35) return 'ok'
      if (pct >= 15) return 'warn'
      return 'error'
    }

    function fmtTok(n) {
      if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '0'
      if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
      if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
      return String(n)
    }

    function fmtDur(sec) {
      if (typeof sec !== 'number' || !Number.isFinite(sec)) return '0.0s'
      if (sec >= 60) return `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`
      return `${sec.toFixed(1)}s`
    }

    function fmtResetCountdown(isoStr) {
      if (!isoStr) return ''
      const ts = Date.parse(isoStr)
      if (!Number.isFinite(ts) || ts < 946684800000) return ''
      const diffMs = ts - Date.now()
      if (diffMs <= 0) return 'ready'
      const mins = Math.floor(diffMs / 60_000)
      const hrs = Math.floor(mins / 60)
      const days = Math.floor(hrs / 24)
      if (days > 0) return `${days}d ${hrs % 24}h`
      if (hrs > 0) return `${hrs}h ${mins % 60}m`
      return `${mins}m`
    }

    // ---- Shared SSE Live Job Store ----
    function createLiveJobStore() {
      let state = { activeCount: 0, jobs: [], connected: false }
      const listeners = new Set()
      let es = null
      let reconnectTimer = null
      let disposed = false

      const notify = () => {
        for (const fn of listeners) {
          try { fn(state) } catch { /* ignore */ }
        }
      }

      const upsertJob = (job) => {
        if (!job || !job.id) return
        const next = state.jobs.filter((j) => j.id !== job.id)
        next.unshift(job)
        next.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
        const sliced = next.slice(0, 40)
        state = {
          ...state,
          jobs: sliced,
          activeCount: sliced.filter((j) => j.status === 'running').length,
        }
        notify()
      }

      const connect = () => {
        if (disposed || typeof EventSource === 'undefined' || es) return
        try {
          es = new EventSource(apiUrl('stream'), { withCredentials: true })
          es.addEventListener('open', () => { state = { ...state, connected: true }; notify() })
          es.addEventListener('snapshot', (ev) => {
            try {
              const snap = JSON.parse(ev.data)
              state = {
                connected: true,
                activeCount: snap.activeCount ?? 0,
                jobs: Array.isArray(snap.jobs) ? snap.jobs : [],
              }
              notify()
            } catch { /* ignore */ }
          })
          const onJob = (ev) => { try { upsertJob(JSON.parse(ev.data)) } catch { /* ignore */ } }
          es.addEventListener('job:created', onJob)
          es.addEventListener('job:update', onJob)
          es.addEventListener('job:done', onJob)
          es.onerror = () => {
            if (es) { es.close(); es = null }
            state = { ...state, connected: false }
            notify()
            if (!disposed && !reconnectTimer) {
              reconnectTimer = setTimeout(() => {
                reconnectTimer = null
                if (listeners.size > 0) connect()
              }, 4000)
            }
          }
        } catch { /* ignore */ }
      }

      return {
        getSnapshot: () => state,
        subscribe(fn) {
          listeners.add(fn)
          if (!es) connect()
          return () => {
            listeners.delete(fn)
            if (listeners.size === 0 && es) { es.close(); es = null }
          }
        },
        async refresh() {
          try {
            const snap = await callApi('jobs', { limit: 30, includeSteps: true })
            state = {
              ...state,
              activeCount: snap.activeCount ?? 0,
              jobs: Array.isArray(snap.jobs) ? snap.jobs : [],
            }
            notify()
          } catch { /* ignore */ }
        },
        dispose() {
          disposed = true
          if (reconnectTimer) clearTimeout(reconnectTimer)
          if (es) { es.close(); es = null }
          listeners.clear()
        },
      }
    }

    function useLiveJobs(jobStore) {
      const [snap, setSnap] = useState(() => jobStore.getSnapshot())
      useEffect(() => {
        setSnap(jobStore.getSnapshot())
        return jobStore.subscribe((next) => setSnap(next))
      }, [jobStore])
      return snap
    }

    function QuotaGauges({ quota }) {
      if (!quota?.ok || !Array.isArray(quota.groups) || quota.groups.length === 0) return null
      return h('div', { className: 'agy-quota-strip' },
        quota.groups.map((g) => {
          const p5 = typeof g.fiveHourPercent === 'number' ? g.fiveHourPercent : null
          const pw = typeof g.weeklyPercent === 'number' ? g.weeklyPercent : null
          const b5 = (g.buckets || []).find((b) => b.window === '5h')
          const reset5 = fmtResetCountdown(b5?.resetTime)
          const ratio = p5 !== null ? Math.max(0, Math.min(1, p5 / 100)) : 0
          return h('div', { key: g.key, className: 'agy-gauge' },
            h('div', { className: 'agy-gauge-top' },
              h('span', { className: 'agy-gauge-name' }, g.key === 'gemini' ? 'Gemini' : 'Claude'),
              h('span', { className: 'agy-gauge-val' }, p5 !== null ? `${Math.round(p5)}%` : '—'),
            ),
            h('div', { className: 'agy-meter' },
              h('div', {
                className: 'agy-meter-fill',
                'data-tone': quotaTone(p5),
                style: { transform: `scaleX(${ratio})` },
              }),
              h('div', { className: 'agy-meter-ticks' }),
            ),
            h('div', { className: 'agy-gauge-sub' },
              h('span', null, `5h${reset5 ? ` · ${reset5}` : ''}`),
              h('span', null, `wk ${pw !== null ? `${Math.round(pw)}%` : '—'}`),
            ),
          )
        }),
      )
    }

    // =========================================================================
    // 1. Header Model Picker Capsule + Precision Popover
    // =========================================================================
    function AgyModelPickerHeader(props) {
      const sessionId = props && typeof props.sessionId === 'string' ? props.sessionId : ''
      const jobStore = props.jobStore
      const openMissionControl = props.openMissionControl
      const hasMissionControl = typeof props.hasMissionControl === 'function' ? props.hasMissionControl() : Boolean(openMissionControl)
      const liveJobs = useLiveJobs(jobStore)

      const [open, setOpen] = useState(false)
      const [data, setData] = useState(null)
      const [scope, setScope] = useState('global')
      const [query, setQuery] = useState('')
      const [focusIdx, setFocusIdx] = useState(-1)
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const [pos, setPos] = useState({ top: 44, right: 16 })

      const btnRef = useRef(null)
      const popRef = useRef(null)
      const searchRef = useRef(null)

      const loadState = useCallback(async (refresh = false) => {
        setBusy(true)
        setErr('')
        try {
          const next = await callApi(refresh ? 'refresh' : 'state', { sessionId, refresh })
          setData(next)
          if (next?.sessionOverride) setScope('session')
        } catch (e) {
          setErr(String(e?.message || e))
        } finally {
          setBusy(false)
        }
      }, [sessionId])

      useEffect(() => { void loadState(false) }, [loadState])

      const applyPatch = useCallback(async (patch) => {
        setBusy(true)
        setErr('')
        try {
          const next = await callApi('set', {
            scope: sessionId ? scope : 'global',
            sessionId,
            ...patch,
          })
          setData(next)
        } catch (e) {
          setErr(String(e?.message || e))
        } finally {
          setBusy(false)
        }
      }, [scope, sessionId])

      const effective = data?.effective
      const activeView = scope === 'session' && data?.sessionOverride
        ? data.sessionOverride
        : (data?.global
          ? {
              modelMode: data.global.modelMode,
              selectedModel: data.global.effectiveModel,
              selectedEffort: data.global.selectedEffort,
            }
          : { modelMode: 'auto', selectedModel: '', selectedEffort: 'auto' })

      const effMode = effective?.modelMode || 'auto'
      const effModel = effective?.selectedModel || ''
      const effEffort = effective?.selectedEffort || 'auto'
      const isSessionScoped = effective?.scope === 'session'
      const activeCount = liveJobs.activeCount || 0
      const runningJob = useMemo(() => (liveJobs.jobs || []).find((j) => j.status === 'running') || null, [liveJobs.jobs])

      const { providerGroups, flatRows } = useMemo(() => {
        const list = data?.models || []
        const q = query.trim().toLowerCase()
        const filtered = q
          ? list.filter((m) => m.id.toLowerCase().includes(q) || (m.label || '').toLowerCase().includes(q) || (m.family || '').toLowerCase().includes(q))
          : list
        const grouped = buildModelFamilyGroups(filtered)
        const flat = [{ kind: 'auto', key: '__auto__' }]
        for (const [, families] of grouped) {
          for (const fam of families) flat.push({ kind: 'family', family: fam })
        }
        return { providerGroups: grouped, flatRows: flat }
      }, [data, query])

      useEffect(() => {
        if (!open) return
        setFocusIdx(-1)
        const updatePos = () => {
          const rect = btnRef.current?.getBoundingClientRect()
          if (!rect) return
          setPos({
            top: Math.min(window.innerHeight - 160, Math.round(rect.bottom + 8)),
            right: Math.max(12, Math.round(window.innerWidth - rect.right)),
          })
        }
        updatePos()
        const onDocDown = (ev) => {
          if (popRef.current?.contains(ev.target) || btnRef.current?.contains(ev.target)) return
          setOpen(false)
        }
        const onKey = (ev) => {
          if (ev.key === 'Escape') {
            ev.preventDefault()
            setOpen(false)
            btnRef.current?.focus()
          }
        }
        window.addEventListener('resize', updatePos)
        document.addEventListener('mousedown', onDocDown)
        document.addEventListener('keydown', onKey)
        return () => {
          window.removeEventListener('resize', updatePos)
          document.removeEventListener('mousedown', onDocDown)
          document.removeEventListener('keydown', onKey)
        }
      }, [open])

      const selectModelId = useCallback((modelId) => {
        const nextMode = activeView.modelMode === 'auto' ? 'pinned' : activeView.modelMode
        void applyPatch({ modelMode: nextMode, selectedModel: modelId })
      }, [activeView.modelMode, applyPatch])

      const onSearchKeyDown = (ev) => {
        if (ev.key === 'ArrowDown') {
          ev.preventDefault()
          setFocusIdx((i) => (i + 1) % flatRows.length)
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault()
          setFocusIdx((i) => (i <= 0 ? flatRows.length - 1 : i - 1))
        } else if (ev.key === 'Enter' && focusIdx >= 0 && flatRows[focusIdx]) {
          ev.preventDefault()
          const row = flatRows[focusIdx]
          if (row.kind === 'auto') {
            void applyPatch({ modelMode: 'auto' })
          } else {
            const pick = pickDefaultVariant(row.family.variants, activeView.selectedModel)
            if (pick) selectModelId(pick.id)
          }
        }
      }

      const statusTone = useMemo(() => {
        if (activeCount > 0) return 'live'
        const groups = data?.quota?.groups || []
        if (groups.length === 0) return 'neutral'
        if (effModel) {
          const lower = effModel.toLowerCase()
          const targetKey = lower.includes('claude') || lower.includes('gpt') ? 'claude' : 'gemini'
          const g = groups.find((x) => x.key === targetKey)
          return quotaTone(g?.fiveHourPercent)
        }
        const mins = groups.map((g) => g.fiveHourPercent).filter((v) => typeof v === 'number')
        return quotaTone(mins.length > 0 ? Math.min(...mins) : null)
      }, [activeCount, data, effModel])

      const modelDisplay = effMode === 'auto'
        ? 'Auto'
        : shortModelName(effModel, data?.models)

      let flatCursor = 0

      return h('div', { className: 'agy-wrap' },
        h('button', {
          ref: btnRef,
          type: 'button',
          className: 'agy-trigger',
          'data-mode': effMode,
          'data-open': String(open),
          'aria-expanded': String(open),
          'aria-haspopup': 'dialog',
          title: `Antigravity model: ${effMode}${effModel ? ` (${effModel})` : ''}${effEffort !== 'auto' ? ` · effort ${effEffort}` : ''}`,
          onClick: () => {
            const next = !open
            setOpen(next)
            if (next) void loadState(false)
          },
        },
          h('span', { className: 'agy-dot-box' },
            activeCount > 0 ? h('span', { className: 'agy-dot-ring' }) : null,
            h('span', { className: 'agy-dot', 'data-tone': statusTone }),
          ),
          h('span', { className: 'agy-trigger-prefix' }, 'agy'),
          h('span', { className: 'agy-trigger-model' }, modelDisplay),
          effMode === 'pinned'
            ? h('span', { className: 'agy-trigger-pin', title: 'Locked' }, Icons.Pin(12))
            : null,
          activeCount > 0
            ? h('span', { className: 'agy-trigger-meta' }, `${activeCount} live`)
            : (isSessionScoped ? h('span', { className: 'agy-trigger-meta' }, 'chat') : null),
          h('span', { className: 'agy-trigger-caret' }, Icons.ChevronDown(14)),
        ),

        open ? h('div', {
          ref: popRef,
          role: 'dialog',
          'aria-label': 'Antigravity model selector',
          className: 'agy-pop',
          style: { top: `${pos.top}px`, right: `${pos.right}px` },
        },
          // Top header bar
          h('div', { className: 'agy-pop-head' },
            h('div', { className: 'agy-pop-brand' },
              h('span', { className: 'agy-pop-brand-icon' }, Icons.Orbit(16)),
              h('span', null, 'Antigravity'),
              h('span', { className: 'agy-pop-ver' }, '3.0'),
            ),
            h('div', { className: 'agy-pop-actions' },
              hasMissionControl ? h('button', {
                type: 'button',
                className: 'agy-btn agy-btn-sm',
                title: 'Open Agy Live panel',
                onClick: () => { setOpen(false); openMissionControl(sessionId) },
              },
                Icons.PanelOpen(12),
                h('span', null, activeCount > 0 ? `Live (${activeCount})` : 'Panel'),
              ) : null,
              h('button', {
                type: 'button',
                className: 'agy-icon-btn',
                title: 'Refresh models and quota',
                disabled: busy,
                onClick: () => { void loadState(true) },
              }, h('span', { className: busy ? 'agy-spin' : '' }, Icons.Refresh(14))),
              h('button', {
                type: 'button',
                className: 'agy-icon-btn',
                title: 'Close',
                onClick: () => setOpen(false),
              }, Icons.Close(14)),
            ),
          ),

          err ? h('div', { className: 'agy-banner agy-banner-error' }, err) : null,

          // Active worker live strip (only shown when a worker is currently executing)
          runningJob ? h('div', { className: 'agy-live-strip' },
            h('div', { className: 'agy-live-strip-info' },
              h('span', { className: 'agy-dot-box' },
                h('span', { className: 'agy-dot-ring' }),
                h('span', { className: 'agy-dot', 'data-tone': 'live' }),
              ),
              h('span', { className: 'agy-live-strip-label' }, runningJob.label || runningJob.kind),
            ),
            h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flexShrink: 0 } },
              h('span', { className: 'agy-card-time' }, fmtDur(runningJob.elapsedSeconds)),
              h('button', {
                type: 'button',
                className: 'agy-btn agy-btn-sm agy-btn-danger',
                title: 'Stop worker',
                onClick: () => { void callApi('job.kill', { jobId: runningJob.id }).then(() => jobStore.refresh()) },
              }, Icons.Stop(10), 'Stop'),
            ),
          ) : null,

          // Moment 1: Dual Precision Quota Telemetry Gauges
          h(QuotaGauges, { quota: data?.quota }),

          // Clean aligned controls matrix
          h('div', { className: 'agy-controls' },
            sessionId ? h('div', { className: 'agy-row' },
              h('span', { className: 'agy-row-label' }, 'Scope'),
              h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px' } },
                data?.sessionOverride ? h('button', {
                  type: 'button',
                  className: 'agy-chip',
                  onClick: () => { setScope('global'); void applyPatch({ clearSession: true }) },
                }, 'Reset chat') : null,
                h('div', { className: 'agy-seg' },
                  h('button', { type: 'button', className: 'agy-seg-item', 'data-active': String(scope === 'global'), onClick: () => setScope('global') }, 'Global'),
                  h('button', { type: 'button', className: 'agy-seg-item', 'data-active': String(scope === 'session'), onClick: () => setScope('session') }, 'This chat'),
                ),
              ),
            ) : null,

            h('div', { className: 'agy-row' },
              h('span', { className: 'agy-row-label' }, 'Routing'),
              h('div', { className: 'agy-seg' },
                [['auto', 'Auto'], ['pinned', 'Pinned'], ['preferred', 'Preferred']].map(([m, lbl]) =>
                  h('button', {
                    key: m,
                    type: 'button',
                    className: 'agy-seg-item',
                    'data-active': String(activeView.modelMode === m),
                    onClick: () => { void applyPatch({ modelMode: m }) },
                  }, lbl),
                ),
              ),
            ),

            h('div', { className: 'agy-row' },
              h('span', { className: 'agy-row-label' }, 'Effort'),
              h('div', { className: 'agy-chips' },
                (data?.effortLevels || ['auto', 'low', 'medium', 'high', 'xhigh', 'max']).map((ef) =>
                  h('button', {
                    key: ef,
                    type: 'button',
                    className: 'agy-chip',
                    'data-active': String((activeView.selectedEffort || 'auto') === ef),
                    onClick: () => { void applyPatch({ selectedEffort: ef }) },
                  }, ef === 'auto' ? 'Auto' : ef),
                ),
              ),
            ),

            data?.global ? h('div', { className: 'agy-row' },
              h('span', { className: 'agy-row-label' }, 'Auto-pilot'),
              h('div', { className: 'agy-chips' },
                h('button', {
                  type: 'button',
                  className: 'agy-chip',
                  'data-active': String(Boolean(data.global.autoQuotaFallback)),
                  title: 'Switch Gemini and Claude quota buckets automatically when low',
                  onClick: () => {
                    void callApi('set', { scope: 'global', sessionId, autoQuotaFallback: !data.global.autoQuotaFallback })
                      .then(setData).catch(() => {})
                  },
                }, 'Quota failover'),
                h('button', {
                  type: 'button',
                  className: 'agy-chip',
                  'data-active': String(Boolean(data.global.autoResumeOnTimeout)),
                  title: 'Resume automatically on print_timeout using the same conversation',
                  onClick: () => {
                    void callApi('set', { scope: 'global', sessionId, autoResumeOnTimeout: !data.global.autoResumeOnTimeout })
                      .then(setData).catch(() => {})
                  },
                }, 'Timeout resume'),
              ),
            ) : null,
          ),

          activeView.modelMode === 'pinned' && !activeView.selectedModel
            ? h('div', { className: 'agy-banner agy-banner-warn' }, 'Choose a model below to lock')
            : null,

          // Search input
          h('div', { className: 'agy-search-box' },
            h('span', { className: 'agy-search-icon' }, Icons.Search(14)),
            h('input', {
              ref: searchRef,
              type: 'text',
              className: 'agy-search-input',
              placeholder: 'Filter models',
              value: query,
              onChange: (ev) => { setQuery(ev.target.value); setFocusIdx(0) },
              onKeyDown: onSearchKeyDown,
            }),
            h('span', { className: 'agy-kbd agy-search-kbd' }, 'Esc'),
          ),

          // Model list
          h('div', { className: 'agy-list', role: 'listbox' },
            (() => {
              const autoIndex = flatCursor++
              return h('button', {
                type: 'button',
                role: 'option',
                className: 'agy-model-row',
                'data-selected': String(activeView.modelMode === 'auto'),
                'data-focused': String(focusIdx === autoIndex),
                onMouseEnter: () => setFocusIdx(autoIndex),
                onClick: () => { void applyPatch({ modelMode: 'auto' }) },
              },
                h('div', { className: 'agy-model-main' },
                  h('span', { className: 'agy-model-name' }, 'Auto'),
                  h('span', { className: 'agy-model-id' }, 'DSH selects by task tier'),
                ),
                h('span', { className: 'agy-model-right' },
                  activeView.modelMode === 'auto' ? Icons.Check(14) : null,
                ),
              )
            })(),

            providerGroups.map(([provider, families]) =>
              h(React.Fragment, { key: provider },
                h('div', { className: 'agy-group-label' }, provider),
                families.map((fam) => {
                  const rowIdx = flatCursor++
                  const selectedVariant = activeView.modelMode !== 'auto'
                    ? fam.variants.find((v) => v.id === activeView.selectedModel)
                    : null
                  const isMulti = fam.variants.length > 1
                  const singleModel = fam.variants[0]

                  if (!isMulti && singleModel) {
                    return h('button', {
                      key: fam.key,
                      type: 'button',
                      role: 'option',
                      className: 'agy-model-row',
                      'data-selected': String(Boolean(selectedVariant)),
                      'data-focused': String(focusIdx === rowIdx),
                      onMouseEnter: () => setFocusIdx(rowIdx),
                      onClick: () => selectModelId(singleModel.id),
                    },
                      h('div', { className: 'agy-model-main' },
                        h('span', { className: 'agy-model-name' }, singleModel.label),
                        h('span', { className: 'agy-model-id' }, singleModel.id),
                      ),
                      h('span', { className: 'agy-model-right' },
                        selectedVariant ? Icons.Check(14) : null,
                      ),
                    )
                  }

                  return h('div', {
                    key: fam.key,
                    role: 'option',
                    'aria-selected': String(Boolean(selectedVariant)),
                    className: 'agy-model-row',
                    'data-selected': String(Boolean(selectedVariant)),
                    'data-focused': String(focusIdx === rowIdx),
                    onMouseEnter: () => setFocusIdx(rowIdx),
                    onClick: () => {
                      const pick = pickDefaultVariant(fam.variants, activeView.selectedModel)
                      if (pick) selectModelId(pick.id)
                    },
                  },
                    h('div', { className: 'agy-model-main' },
                      h('span', { className: 'agy-model-name' }, fam.name),
                    ),
                    h('div', {
                      className: 'agy-variant-seg',
                      onClick: (ev) => ev.stopPropagation(),
                    },
                      fam.variants.map((v) => {
                        const vSel = activeView.modelMode !== 'auto' && activeView.selectedModel === v.id
                        return h('button', {
                          key: v.id,
                          type: 'button',
                          className: 'agy-variant-btn',
                          'data-selected': String(vSel),
                          title: v.id,
                          onClick: () => selectModelId(v.id),
                        }, v.variantLabel || v.tier || v.id)
                      }),
                    ),
                  )
                }),
              ),
            ),
          ),

          // Quiet footer bar with keyboard keycaps
          h('div', { className: 'agy-pop-foot' },
            h('span', { className: 'agy-foot-hints' },
              h('span', { className: 'agy-foot-hint' }, h('span', { className: 'agy-kbd' }, '↑↓'), 'Navigate'),
              h('span', { className: 'agy-foot-hint' }, h('span', { className: 'agy-kbd' }, '↵'), 'Select'),
            ),
            h('span', { style: { fontFamily: 'var(--agy-mono)', fontVariantNumeric: 'tabular-nums' } },
              `${(data?.models || []).length} models`,
            ),
          ),
        ) : null,
      )
    }

    // =========================================================================
    // 2. Mission Control Sidebar Tab ("Agy Live")
    // =========================================================================
    function createMissionControlComponent(jobStore) {
      return function AgyMissionControlTab(props) {
        const live = useLiveJobs(jobStore)
        const [subtab, setSubtab] = useState('jobs')
        const [selectedJobId, setSelectedJobId] = useState(null)
        const [selectedJobDetail, setSelectedJobDetail] = useState(null)
        const [steerText, setSteerText] = useState('')
        const [stickyThreads, setStickyThreads] = useState([])
        const [artifacts, setArtifacts] = useState([])
        const [artQuery, setArtQuery] = useState('')
        const [quota, setQuota] = useState(null)
        const [statusMsg, setStatusMsg] = useState('')
        const [refreshing, setRefreshing] = useState(false)

        const loadQuota = useCallback(async (force = false) => {
          try {
            const st = await callApi(force ? 'refresh' : 'state', { refresh: force })
            if (st?.quota) setQuota(st.quota)
          } catch { /* ignore */ }
        }, [])

        const loadJobDetail = useCallback(async (id) => {
          if (!id) return
          try {
            const res = await callApi('jobs', { jobId: id, includeResult: true })
            if (res?.job) setSelectedJobDetail(res.job)
          } catch { /* ignore */ }
        }, [])

        const loadSticky = useCallback(async () => {
          try {
            const res = await callApi('sticky.list', {})
            setStickyThreads(res?.threads || [])
          } catch { /* ignore */ }
        }, [])

        const loadArtifacts = useCallback(async (q = '') => {
          try {
            const res = await callApi('artifacts.search', { query: q, limit: 30 })
            setArtifacts(res?.artifacts || [])
          } catch { /* ignore */ }
        }, [])

        useEffect(() => { void loadQuota(false) }, [loadQuota])

        useEffect(() => {
          if (subtab === 'jobs') void jobStore.refresh()
          else if (subtab === 'sticky') void loadSticky()
          else if (subtab === 'artifacts') void loadArtifacts(artQuery)
        }, [subtab, loadSticky, loadArtifacts, artQuery])

        useEffect(() => {
          if (selectedJobId) void loadJobDetail(selectedJobId)
        }, [selectedJobId, live.jobs, loadJobDetail])

        const totals = useMemo(() => {
          let tok = 0
          let cache = 0
          for (const j of live.jobs || []) {
            tok += j.usage?.totalTokens || 0
            cache += j.usage?.cacheReadTokens || 0
          }
          return { tok, cache }
        }, [live.jobs])

        const handleRefresh = async () => {
          setRefreshing(true)
          try {
            await Promise.all([
              loadQuota(true),
              subtab === 'jobs' ? jobStore.refresh() : (subtab === 'sticky' ? loadSticky() : loadArtifacts(artQuery)),
            ])
          } finally {
            setRefreshing(false)
          }
        }

        const handleKill = async (jobId) => {
          setStatusMsg(`Stopping ${jobId}`)
          try {
            await callApi('job.kill', { jobId })
            setStatusMsg(`Stopped ${jobId}`)
            void jobStore.refresh()
          } catch (e) {
            setStatusMsg(String(e?.message || e))
          }
        }

        const handleSteer = async (jobId) => {
          const msg = steerText.trim()
          if (!msg) return
          setStatusMsg(`Steering ${jobId}`)
          try {
            const res = await callApi('job.steer', { jobId, message: msg, abortCurrent: true })
            setSteerText('')
            setStatusMsg(`Follow-up launched: ${res?.newJob?.id || ''}`)
            if (res?.newJob?.id) setSelectedJobId(res.newJob.id)
            void jobStore.refresh()
          } catch (e) {
            setStatusMsg(String(e?.message || e))
          }
        }

        const copyPath = (p) => {
          try {
            navigator.clipboard?.writeText(p)
            setStatusMsg('Path copied')
          } catch { /* ignore */ }
        }

        return h('div', { className: 'agy-mc' },
          // Top sub-navigation bar
          h('div', { className: 'agy-mc-top' },
            h('div', { className: 'agy-mc-tabs', role: 'tablist' },
              [
                ['jobs', 'Live', Icons.Activity(14), live.activeCount],
                ['sticky', 'Cache', Icons.Layers(14), stickyThreads.length || null],
                ['artifacts', 'Artifacts', Icons.FileText(14), artifacts.length || null],
              ].map(([id, label, icon, count]) =>
                h('button', {
                  key: id,
                  type: 'button',
                  role: 'tab',
                  'aria-selected': String(subtab === id),
                  className: 'agy-mc-tab',
                  'data-active': String(subtab === id),
                  onClick: () => setSubtab(id),
                },
                  icon,
                  h('span', null, label),
                  typeof count === 'number' && count > 0 ? h('span', { className: 'agy-mc-count' }, String(count)) : null,
                ),
              ),
            ),
            h('button', {
              type: 'button',
              className: 'agy-icon-btn',
              title: 'Refresh telemetry',
              disabled: refreshing,
              onClick: () => { void handleRefresh() },
            }, h('span', { className: refreshing ? 'agy-spin' : '' }, Icons.Refresh(14))),
          ),

          // Telemetry ribbon: 3 crisp tabular stat cells
          h('div', { className: 'agy-mc-metrics' },
            h('div', { className: 'agy-metric' },
              h('span', { className: 'agy-metric-label' }, 'Active'),
              h('span', { className: 'agy-metric-val' }, String(live.activeCount)),
            ),
            h('div', { className: 'agy-metric' },
              h('span', { className: 'agy-metric-label' }, 'Session tokens'),
              h('span', { className: 'agy-metric-val' }, fmtTok(totals.tok)),
            ),
            h('div', { className: 'agy-metric' },
              h('span', { className: 'agy-metric-label' }, 'Cache read'),
              h('span', { className: 'agy-metric-val' }, fmtTok(totals.cache)),
            ),
          ),

          // Dual Quota Telemetry Gauges
          h(QuotaGauges, { quota }),

          statusMsg ? h('div', { className: 'agy-banner' }, statusMsg) : null,

          // Subtab 1: Live X-Ray Jobs
          subtab === 'jobs' ? h('div', { className: 'agy-mc-body' },
            live.jobs.length === 0
              ? h('div', { className: 'agy-empty' },
                  Icons.Orbit(24),
                  h('div', { className: 'agy-empty-title' }, 'No active runs'),
                  h('div', { className: 'agy-empty-sub' }, 'Tasks from agy_run, agy_spawn, agy_map_reduce, agy_verify, and agy_patch stream here in real time'),
                )
              : live.jobs.map((job) => {
                  const isSel = selectedJobId === job.id
                  const detail = isSel && selectedJobDetail?.id === job.id ? selectedJobDetail : job
                  const steps = detail.steps || []
                  const statusTone = job.status === 'running' ? 'live'
                    : (job.status === 'done' ? 'ok' : (job.status === 'refused' ? 'warn' : 'error'))
                  const progRatio = job.progress?.total > 0
                    ? Math.max(0, Math.min(1, job.progress.completed / job.progress.total))
                    : null

                  return h('div', { key: job.id, className: 'agy-card', 'data-selected': String(isSel) },
                    h('div', {
                      className: 'agy-card-head',
                      onClick: () => setSelectedJobId(isSel ? null : job.id),
                    },
                      h('div', { className: 'agy-card-title-wrap' },
                        h('span', { className: 'agy-dot-box' },
                          job.status === 'running' ? h('span', { className: 'agy-dot-ring' }) : null,
                          h('span', { className: 'agy-dot', 'data-tone': statusTone }),
                        ),
                        h('span', { className: 'agy-card-title' }, job.label || job.kind),
                      ),
                      h('span', { className: 'agy-card-time' }, fmtDur(job.elapsedSeconds)),
                    ),

                    h('div', { className: 'agy-card-meta' },
                      h('span', null,
                        h('span', { className: 'agy-status-text', 'data-status': job.status }, job.status),
                        ` · ${job.kind} · ${job.model || 'default'}${job.topic ? ` · ${job.topic}` : ''}`,
                      ),
                      job.usage?.totalTokens
                        ? h('span', null, `${fmtTok(job.usage.totalTokens)} tok`)
                        : null,
                    ),

                    progRatio !== null ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                      h('div', { className: 'agy-gauge-sub' },
                        h('span', null, job.progress.phase || 'Progress'),
                        h('span', null, `${job.progress.completed}/${job.progress.total}`),
                      ),
                      h('div', { className: 'agy-meter' },
                        h('div', {
                          className: 'agy-meter-fill',
                          'data-tone': 'ok',
                          style: { transform: `scaleX(${progRatio})` },
                        }),
                      ),
                    ) : null,

                    job.lastStep && !isSel ? h('div', { className: 'agy-model-id' },
                      `${job.lastStep.type}${job.lastStep.detail ? ` — ${job.lastStep.detail}` : ''}`,
                    ) : null,

                    h('div', { className: 'agy-row', style: { minHeight: '24px' } },
                      h('div', { style: { display: 'inline-flex', gap: '6px' } },
                        job.status === 'running' ? h('button', {
                          type: 'button',
                          className: 'agy-btn agy-btn-sm agy-btn-danger',
                          onClick: () => { void handleKill(job.id) },
                        }, Icons.Stop(10), 'Stop') : null,
                        job.artifactPath && typeof props?.onOpenFile === 'function' ? h('button', {
                          type: 'button',
                          className: 'agy-btn agy-btn-sm',
                          onClick: () => props.onOpenFile(job.artifactPath),
                        }, Icons.ArrowUpRight(12), 'Artifact') : null,
                      ),
                      h('button', {
                        type: 'button',
                        className: 'agy-btn agy-btn-sm',
                        onClick: () => setSelectedJobId(isSel ? null : job.id),
                      }, isSel ? 'Collapse' : 'Inspect'),
                    ),

                    // Moment 2: Expanded Vertical Node-Rail X-Ray Timeline + Live Console + Docked Steer
                    isSel ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '4px' } },
                      steps.length > 0 ? h('div', { className: 'agy-rail' },
                        steps.map((s, idx) =>
                          h('div', { key: `${s.index}-${idx}`, className: 'agy-step' },
                            h('span', { className: 'agy-step-node', 'data-state': s.state || 'DONE' }),
                            h('span', { className: 'agy-step-text' },
                              h('span', { className: 'agy-step-type' }, s.type),
                              s.detail ? `  ${s.detail}` : '',
                            ),
                            h('span', { className: 'agy-step-dur' },
                              typeof s.durationSeconds === 'number' ? fmtDur(s.durationSeconds) : '',
                            ),
                          ),
                        ),
                      ) : null,

                      detail.liveText ? h('pre', { className: 'agy-console' }, detail.liveText) : null,

                      detail.conversationId ? h('div', { className: 'agy-steer' },
                        h('input', {
                          type: 'text',
                          className: 'agy-steer-input',
                          placeholder: job.status === 'running' ? 'Steer current run' : 'Follow up on conversation',
                          value: steerText,
                          onChange: (ev) => setSteerText(ev.target.value),
                          onKeyDown: (ev) => { if (ev.key === 'Enter') void handleSteer(job.id) },
                        }),
                        h('button', {
                          type: 'button',
                          className: 'agy-btn agy-btn-primary',
                          disabled: !steerText.trim(),
                          onClick: () => { void handleSteer(job.id) },
                        },
                          Icons.Send(12),
                          h('span', null, 'Send'),
                          h('span', { className: 'agy-kbd', style: { borderColor: 'rgba(255,255,255,0.35)', color: '#fff', background: 'transparent' } }, '↵'),
                        ),
                      ) : null,
                    ) : null,
                  )
                }),
          ) : null,

          // Subtab 2: Sticky Workspace Cache
          subtab === 'sticky' ? h('div', { className: 'agy-mc-body' },
            stickyThreads.length === 0
              ? h('div', { className: 'agy-empty' },
                  Icons.Layers(24),
                  h('div', { className: 'agy-empty-title' }, 'No warm threads'),
                  h('div', { className: 'agy-empty-sub' }, 'Pass a topic to agy_run to keep a warm cached conversation per workspace'),
                )
              : stickyThreads.map((t) =>
                  h('div', { key: t.key, className: 'agy-card' },
                    h('div', { className: 'agy-card-head', style: { cursor: 'default' } },
                      h('span', { className: 'agy-card-title' }, t.topic),
                      h('span', { className: 'agy-card-time' }, `${t.turns} turns · ${fmtTok(t.cacheReadTokens)} cache`),
                    ),
                    h('div', { className: 'agy-model-id' }, `${t.model || 'default'} · ${String(t.conversationId).slice(0, 12)}`),
                    h('div', { className: 'agy-model-id' }, t.workingDirectory || 'Global'),
                    h('div', { style: { display: 'inline-flex', gap: '6px' } },
                      h('button', {
                        type: 'button',
                        className: 'agy-btn agy-btn-sm',
                        onClick: async () => {
                          setStatusMsg(`Compacting ${t.topic}`)
                          await callApi('sticky.compact', { conversationId: t.conversationId }).catch(() => {})
                          setStatusMsg(`Compacted ${t.topic}`)
                        },
                      }, Icons.Compress(12), 'Compact'),
                      h('button', {
                        type: 'button',
                        className: 'agy-btn agy-btn-sm agy-btn-danger',
                        onClick: async () => {
                          const res = await callApi('sticky.clear', { key: t.key }).catch(() => null)
                          if (res?.threads) setStickyThreads(res.threads)
                        },
                      }, Icons.Trash(12), 'Clear'),
                    ),
                  ),
                ),
          ) : null,

          // Subtab 3: Artifact Knowledge Library
          subtab === 'artifacts' ? h('div', { className: 'agy-mc-body' },
            h('div', { style: { position: 'relative', display: 'flex', alignItems: 'center' } },
              h('span', { style: { position: 'absolute', left: '10px', color: 'var(--dsw-alias-label-tertiary, inherit)', pointerEvents: 'none' } }, Icons.Search(14)),
              h('input', {
                type: 'text',
                className: 'agy-search-input',
                placeholder: 'Search artifacts',
                value: artQuery,
                onChange: (ev) => { setArtQuery(ev.target.value); void loadArtifacts(ev.target.value) },
              }),
            ),
            artifacts.length === 0
              ? h('div', { className: 'agy-empty' },
                  Icons.FileText(24),
                  h('div', { className: 'agy-empty-title' }, 'No saved artifacts'),
                  h('div', { className: 'agy-empty-sub' }, 'Long agy reports, map-reduce outputs, and worktree patches are indexed here automatically'),
                )
              : artifacts.map((a) =>
                  h('div', { key: a.id || a.path, className: 'agy-card' },
                    h('div', { className: 'agy-card-head', style: { cursor: 'default' } },
                      h('span', { className: 'agy-card-title' }, a.topic ? `${a.topic} · ${a.label}` : a.label),
                      h('span', { className: 'agy-card-time' }, `${Math.max(1, Math.round((a.chars || 0) / 1000))}k chars`),
                    ),
                    h('div', { className: 'agy-model-id' }, a.path),
                    a.summary ? h('div', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary, inherit)', lineHeight: 1.45 } }, a.summary) : null,
                    h('div', { style: { display: 'inline-flex', gap: '6px' } },
                      typeof props?.onOpenFile === 'function' ? h('button', {
                        type: 'button',
                        className: 'agy-btn agy-btn-sm',
                        onClick: () => props.onOpenFile(a.path),
                      }, Icons.ArrowUpRight(12), 'Open') : null,
                      h('button', {
                        type: 'button',
                        className: 'agy-btn agy-btn-sm',
                        onClick: () => copyPath(a.path),
                      }, Icons.Copy(12), 'Copy path'),
                    ),
                  ),
                ),
          ) : null,
        )
      }
    }

    const inject = ['slots']
    function apply(ctx) {
      const jobStore = createLiveJobStore()
      ctx.effect(() => () => jobStore.dispose(), 'dsh-agy-orchestrator: live job store')
      ctx.effect(() => ensureStyles(), 'dsh-agy-orchestrator: v3 instrument styles')

      let openMissionControl
      const MissionControlTab = createMissionControlComponent(jobStore)

      try {
        ctx.inject?.(['betterSidebar'], (bctx) => {
          const svc = bctx.betterSidebar
          if (!svc || typeof svc.registerTab !== 'function') return
          openMissionControl = (sid) => {
            try {
              svc.openTab?.({ type: TAB_ID, title: 'Agy Live' }, sid ? { sessionId: sid } : undefined)
            } catch { /* ignore */ }
          }
          bctx.effect(() => svc.registerTab({
            id: TAB_ID,
            title: 'Agy Live',
            description: 'Live Antigravity worker streams, quota telemetry, cache threads, and artifacts',
            order: 45,
            single: true,
            icon: (size) => Icons.Orbit(size || 14),
            badge: () => {
              const n = jobStore.getSnapshot().activeCount
              return n > 0 ? n : null
            },
            component: MissionControlTab,
          }), 'dsh-agy-orchestrator: mission control sidebar tab')
        })
      } catch {
        // Better Sidebar optional
      }

      ctx.effect(() => ctx.slots.inject(SLOT_NAME, () => ctx.slots.register({
        name: SLOT_NAME,
        id: ENTRY_ID,
        order: 5,
        registrant: '@local/dsh-agy-orchestrator',
        inject: (sessionId) => ({
          sessionId,
          jobStore,
          hasMissionControl: () => typeof openMissionControl === 'function',
          openMissionControl: (sid) => openMissionControl?.(sid || sessionId),
        }),
      }, AgyModelPickerHeader)), 'dsh-agy-orchestrator: header model picker')
    }

    const exports = {}
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    exports.inject = inject
    exports.apply = apply
    return exports
  },
})
