/** 左侧主面板双槽位（main + sidebar.panellist）的运行时能力（issue #144）。 */

import { swallowed } from '../silent.ts'

export interface BillingPanelCapability {
  /** 两个宿主槽位是否同时可用。 */
  available: () => boolean
  /** 订阅能力变化；组件挂载时另读 available() 取初值。 */
  subscribe: (listener: () => void) => () => void
  setMain: (present: boolean) => void
  setNavigation: (present: boolean) => void
}

/** 只有双槽位同时存在才允许隐藏底部入口，避免单侧能力造成不可恢复的空白。 */
export function createBillingPanelCapability(): BillingPanelCapability {
  let main = false
  let navigation = false
  let current = false
  const listeners = new Set<() => void>()
  const update = (): void => {
    const next = main && navigation
    if (next === current) return
    current = next
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        swallowed('billing-panel-capability-listener-threw')
      }
    }
  }
  return {
    available: () => current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    setMain: (present) => { main = present; update() },
    setNavigation: (present) => { navigation = present; update() },
  }
}
