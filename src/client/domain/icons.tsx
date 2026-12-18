/**
 * v1.5 Tab 内联 SVG 图标（14×14，无外部依赖；用 stroke="currentColor" 复用单 CSS 规则）。
 * 抽到独立文件让 UsageBilling.tsx 体积下降；每个图标是 React.ReactNode，可被
 * `<span aria-hidden>{icon}</span>` 包装嵌入。
 */

import type { ReactNode } from 'react'
import type { DashboardTab } from './types.ts'

const COMMON_PROPS = {
  fill: 'none',
  'aria-hidden': true,
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
}

export const TAB_ICONS: Record<DashboardTab, ReactNode> = {
  overview: (
    <svg viewBox="0 0 16 16" {...COMMON_PROPS}>
      <rect x="1.8" y="1.8" width="5" height="5" rx="1" />
      <rect x="9.2" y="1.8" width="5" height="5" rx="1" />
      <rect x="1.8" y="9.2" width="5" height="5" rx="1" />
      <rect x="9.2" y="9.2" width="5" height="5" rx="1" />
    </svg>
  ),
  queue: (
    <svg viewBox="0 0 16 16" {...COMMON_PROPS}>
      <path d="M3 4h10M3 8h10M3 12h6" />
      <path d="M12 10v4m-2-2h4" />
    </svg>
  ),
  agents: (
    <svg viewBox="0 0 16 16" {...COMMON_PROPS}>
      <circle cx="8" cy="3.5" r="2" />
      <circle cx="3.5" cy="12.5" r="2" />
      <circle cx="12.5" cy="12.5" r="2" />
      <path d="M8 5.5v2.5M6.5 10.5L5 11.5M9.5 10.5L11 11.5" />
    </svg>
  ),
  providers: (
    <svg viewBox="0 0 16 16" {...COMMON_PROPS}>
      <path d="M3 1.7h10v12.6l-2.5-1.5L8 14.3l-2.5-1.5L3 14.3zM6 5h4M6 8.5h3" />
    </svg>
  ),
  token: (
    <svg viewBox="0 0 16 16" {...COMMON_PROPS}>
      <path d="M2 13.5h12M3.5 10.5V7m4.5 3.5V2m4.5 8.5v-6" />
    </svg>
  ),
  trends: (
    <svg viewBox="0 0 16 16" {...COMMON_PROPS}>
      <path d="M1.5 12l4.2-5 3.1 2.8 5.7-6.3m-4.2 0h4.2v4.2" />
    </svg>
  ),
  pricing: (
    <svg viewBox="0 0 16 16" {...COMMON_PROPS}>
      <path d="M2 2h6l6.5 6.5-6 6L2 8z" />
      <circle cx="5.4" cy="5.4" r=".8" />
    </svg>
  ),
  settings: (
    <svg viewBox="0 0 16 16" {...COMMON_PROPS}>
      <path d="M1.5 5h2M8 5h6.5m-13 6H8m4.5 0h2" />
      <circle cx="5.75" cy="5" r="2" />
      <circle cx="10.25" cy="11" r="2" />
    </svg>
  ),
}
