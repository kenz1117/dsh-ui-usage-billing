/** sidebar.panellist 的纯导航图标；宿主拥有外层按钮与选中态。 */

import { cloneElement, type ReactElement, type ReactNode } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { TAB_ICONS } from './domain/icons.tsx'

export function UsageBillingPanelIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  const icon = TAB_ICONS.overview as ReactElement<{ width?: number; height?: number; 'data-testid'?: string }>
  return cloneElement(icon, { width: size, height: size, 'data-testid': 'billing-main-panel-icon' })
}
