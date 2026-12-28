// @vitest-environment jsdom
/**
 * issue #152 第三项：设置页只读的「不探测余额的站点」清单。
 *
 * 报告者的场景：排除项 `relayQuotaExclusions` 只能手写配置，面板里看不到配了什么、
 * 命中没有——把带路径的地址原样粘进配置时不命中，界面上没有任何提示（表面看就是
 * 「配了还在 404」）。
 *
 * 契约：
 * 1. 排除项仍只能写在插件配置里；这张卡**只读**，列出每条命中的路由数；
 * 2. 未配置排除项（端点不带 `exclusions`）时整张卡不渲染——没配的用户界面与此前一致；
 * 3. 「配了却没命中」必须看得见：行内写「未命中任何路由」，卡底给出核对办法；
 * 4. 被服务端脱敏的条目（label 为空）显示「无法识别」占位，不猜原值；
 * 5. 读数过期时卡片内写明「显示上次结果」。
 */

import { applyBuiltinCatalog } from '../src/client/pricing.ts'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'

applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { bindSnapshotSelector } from './bind-snapshot-selector'
import { UsageBilling } from '../src/client/UsageBilling.tsx'
import { createBillingBudgetStore } from '../src/client/budget-store.ts'
import { zh } from '../src/client/locales.ts'

const t = (key: string, params?: Record<string, unknown>): string => {
  const text = (zh as Record<string, string>)[key] ?? key
  return params === undefined ? text : text.replace('{count}', String(params.count))
}

/** 本地时区今日日期戳（与组件的 localDayStamp 同规则）。 */
function todayStamp(): string {
  const date = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

beforeEach(() => { localStorage.clear() })
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function makeProps(): ComponentProps<typeof UsageBilling> {
  const budgetStore = createBillingBudgetStore().create()
  return {
    wide: true,
    t,
    checkModels: async () => ({ checked: true, available: true, models: 1, failures: 0, okProviders: [], badProviders: [] }),
    publishCosts: () => {},
    registerOpen: () => () => {},
    renderSlot: () => null,
    useStore: bindSnapshotSelector(budgetStore),
    actions: budgetStore.actions,
  } as unknown as ComponentProps<typeof UsageBilling>
}

/** 四路端点都给合法形状；`relayBody` 是 `/api/billing/relay-quotas` 的响应。 */
function stubBilling(relayBody: Record<string, unknown>): void {
  const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  const row = { calls: 1, input: 1000, output: 100, cacheHit: 0, cacheMiss: 1000, cost: 1 }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/billing/pricing')) return json({ source: 'builtin' })
    if (url.includes('/api/billing/balance')) return json({ balances: [] })
    if (url.includes('/api/billing/subscriptions')) return json({ quotas: [] })
    if (url.includes('/api/billing/relay-quotas')) return json(relayBody)
    return json({ total: row, byModel: { flash: row }, byDay: { [todayStamp()]: row }, byDayModels: {}, bySession: [] })
  }))
}

async function openSettings(): Promise<void> {
  render(<UsageBilling {...makeProps()} />)
  fireEvent.click(screen.getByTestId('billing-trigger'))
  await screen.findByTestId('billing-dashboard')
  fireEvent.click(screen.getByTestId('billing-tab-settings'))
  await screen.findByTestId('billing-tab-panel-settings')
}

describe('issue #152 设置页只读排除清单', () => {
  it('未配置排除项：设置页没有这张卡（界面与此前一致）', async () => {
    stubBilling({ quotas: [] })
    await openSettings()
    await screen.findByTestId('billing-user-prices')
    expect(screen.queryByTestId('billing-relay-exclusions')).toBeNull()
  })

  it('端点下发空数组（规范化后为空）时同样不渲染', async () => {
    stubBilling({ quotas: [], exclusions: [] })
    await openSettings()
    await screen.findByTestId('billing-user-prices')
    expect(screen.queryByTestId('billing-relay-exclusions')).toBeNull()
  })

  it('列出每条排除项与命中数；没命中的行与汇总提示都看得见', async () => {
    stubBilling({
      quotas: [],
      exclusions: [{ label: 'nas', matches: 2 }, { label: 'http://192.168.2.13:8080', matches: 0 }],
    })
    await openSettings()
    const card = await screen.findByTestId('billing-relay-exclusions')
    expect(card.textContent).toContain(zh.relayExclusionsTitle)
    // 说明走帮助气泡（aria-label），写明排除项只能写在配置里、这张卡只读。
    expect(card.querySelector('[role="note"]')?.getAttribute('aria-label')).toBe(zh.relayExclusionsHint)

    const rows = screen.getAllByTestId('billing-relay-exclusion-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.textContent).toContain('nas')
    expect(rows[0]!.textContent).toContain('匹配 2 条路由')
    expect(rows[1]!.textContent).toContain('http://192.168.2.13:8080')
    expect(rows[1]!.textContent).toContain(zh.relayExclusionNoMatch)

    const hint = screen.getByTestId('billing-relay-exclusion-unmatched')
    expect(hint.textContent).toContain('1 条排除项没有命中任何路由')
    expect(hint.textContent).toContain('协议 + 主机 + 端口')
  })

  it('全部命中时不出未命中提示；被脱敏的条目显示「无法识别」占位', async () => {
    stubBilling({
      quotas: [],
      exclusions: [{ label: 'nas', matches: 1 }, { label: '', matches: 3 }],
    })
    await openSettings()
    await screen.findByTestId('billing-relay-exclusions')
    expect(screen.queryByTestId('billing-relay-exclusion-unmatched')).toBeNull()
    const rows = screen.getAllByTestId('billing-relay-exclusion-row')
    expect(rows[1]!.textContent).toContain(zh.relayExclusionRedacted)
    expect(rows[1]!.textContent).toContain('匹配 3 条路由')
  })

  it('读数过期：卡片内写明显示的是上次结果', async () => {
    stubBilling({ quotas: [], exclusions: [{ label: 'nas', matches: 1 }], stale: true })
    await openSettings()
    const card = await screen.findByTestId('billing-relay-exclusions')
    expect(card.textContent).toContain(zh.relayStale)
    expect(screen.getAllByTestId('billing-relay-exclusion-row')).toHaveLength(1)
  })
})
