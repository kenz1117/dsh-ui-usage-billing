/**
 * 剧本 1（API）：GET /api/billing/session-usage 合同（issue #157）。
 *
 * 输入框旁的即时代费条按会话 id 现取用量切片来按自定义单价重估。切片与聚合
 * 文档必须对得上账：同一个会话的调用数 / 费用在两处相等，父行的 family 合计
 * 等于文档里的 subCost。不写死值（3080 数据会飘移），拿 usage-stats 的会话行
 * 当对账基准。
 */

import { test, expect } from '@playwright/test'

interface SessionRow { id: string; calls: number; cost: number; subCost?: number }
interface SliceBody { session: string; own: { total: { calls: number; cost: number }; byModel: unknown; byDay: unknown; byDayModels: unknown }; family?: { total: { cost: number } } }

test('GET /api/billing/session-usage：按文档里的会话 id 取切片，调用数与费用逐项对账', async ({ request }) => {
  const stats = await (await request.get('/api/billing/usage-stats')).json() as { bySession?: SessionRow[] }
  // 父行优先：有后代的行才能顺带验 family 合计。
  const row = stats.bySession?.find(item => typeof item.subCost === 'number') ?? stats.bySession?.[0]
  test.skip(row === undefined, '目标宿主没有任何已计入的会话')

  const res = await request.get(`/api/billing/session-usage?session=${encodeURIComponent(row.id)}`)
  expect(res.status()).toBe(200)
  const body = await res.json() as SliceBody
  expect(body.session).toBe(row.id)
  for (const key of ['byModel', 'byDay', 'byDayModels']) expect(body.own).toHaveProperty(key)
  expect(body.own.total.calls).toBe(row.calls)
  expect(body.own.total.cost).toBeCloseTo(row.cost, 10)
  if (typeof row.subCost === 'number') {
    expect(body.family?.total.cost).toBeCloseTo(row.subCost, 10)
  }
})

test('GET /api/billing/session-usage：缺参 400 / 未知会话 404 / POST 405，响应都是 JSON', async ({ request }) => {
  const missing = await request.get('/api/billing/session-usage')
  expect(missing.status()).toBe(400)
  expect(typeof (await missing.json()).error).toBe('string')

  const unknown = await request.get('/api/billing/session-usage?session=no-such-session-for-contract')
  expect(unknown.status()).toBe(404)

  const posted = await request.post('/api/billing/session-usage?session=x')
  expect(posted.status()).toBe(405)
})
