/** 宿主 main 主面板：复用完整仪表盘，不再套底部触发器或 Modal（issue #144）。 */

import type { ReactNode } from 'react'
import clsx from 'clsx'
import { UsageBilling, type UsageBillingProps } from './UsageBilling.tsx'
import { BILLING_ROOT_CLASS } from './constants.ts'
import css from './UsageBilling.module.css'

type UsageBillingMainPanelProps = Omit<UsageBillingProps, 'wide' | 'embeddedSettings' | 'embeddedPanel' | 'renderSlot' | '__renders'>

export function UsageBillingMainPanel(props: UsageBillingMainPanelProps): ReactNode {
  return (
    <div className={clsx(css.mainPanelRoot, BILLING_ROOT_CLASS)} data-testid="billing-main-panel">
      {/* 装饰子槽只由底部实例声明；主面板不重复声明，避免宿主拒绝整组注册。 */}
      <UsageBilling {...props} renderSlot={() => null} wide embeddedPanel />
    </div>
  )
}
