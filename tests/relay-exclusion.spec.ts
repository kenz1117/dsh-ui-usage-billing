/**
 * 中转站额度探测的排除项（issue #152）。
 *
 * 报告者实测：自建网关只实现 OpenAI 兼容接口、没有余额/额度端点，插件每 10 分钟
 * 稳定探测一次 `/v1/usage` 与 `/api/status` → 持续 404，污染网关日志与错误率
 * 告警，面板上却完全无感知（识别失败被静默标 `unavailable`）。
 *
 * 契约：
 * 1. **未配置时行为逐字不变**——排除项是纯增量，存量中转站用户不受影响；
 * 2. 命中排除项的路由**完全不发探测请求**，也不在面板占位；
 * 3. 匹配语义保守——**精确匹配**路由名或 origin，**不支持通配/后缀**
 *    （排除错了会让用户以为额度还在，漏看余额比多探测一次代价更大）；
 * 4. 同一 origin 的多条路由都排除时，整站都不探测。
 */

import { describe, expect, it } from 'vitest'
import { isRelayQuotaExcluded, selectRelayQuotaCandidates } from '../src/relay-exclusion.ts'

const NAS_URL = 'http://192.168.1.10:8080/v1'
const RELAY_URL = 'https://relay.example.com/v1'

describe('中转站额度探测排除项（issue #152）', () => {
  it('未配置排除项时一律不排除（存量行为不变）', () => {
    expect(isRelayQuotaExcluded('nas', NAS_URL, undefined)).toBe(false)
    expect(isRelayQuotaExcluded('nas', NAS_URL, [])).toBe(false)
    expect(isRelayQuotaExcluded('nas', NAS_URL, ['', '  '])).toBe(false)
  })

  it('按路由名精确排除', () => {
    expect(isRelayQuotaExcluded('nas', NAS_URL, ['nas'])).toBe(true)
    // 路由名不同不误伤（NAS 与 NAS2 是两条路由）。
    expect(isRelayQuotaExcluded('nas2', NAS_URL, ['nas'])).toBe(false)
  })

  it('按 origin 精确排除（带路径的 baseURL 也归一到 origin）', () => {
    expect(isRelayQuotaExcluded('nas', NAS_URL, ['http://192.168.1.10:8080'])).toBe(true)
    // 同一 origin 的另一条路由（不同路由名）同样被排除。
    expect(isRelayQuotaExcluded('nas-backup', NAS_URL, ['http://192.168.1.10:8080'])).toBe(true)
    // 不同 origin 不受影响。
    expect(isRelayQuotaExcluded('relay', RELAY_URL, ['http://192.168.1.10:8080'])).toBe(false)
  })

  it('不支持通配与后缀（排除错了代价更大，宁可多探测一次）', () => {
    expect(isRelayQuotaExcluded('nas', NAS_URL, ['na*'])).toBe(false)
    expect(isRelayQuotaExcluded('nas', NAS_URL, ['nas*'])).toBe(false)
    expect(isRelayQuotaExcluded('nas', NAS_URL, ['192.168.1.10'])).toBe(false)
    expect(isRelayQuotaExcluded('nas', NAS_URL, ['192.168.1.10:8080'])).toBe(false)
    expect(isRelayQuotaExcluded('nas', NAS_URL, ['http://192.168.1.10'])).toBe(false)
  })

  it('origin 匹配忽略大小写（主机名本就不区分大小写）', () => {
    expect(isRelayQuotaExcluded('nas', 'https://Relay.Example.COM/v1', ['https://relay.example.com'])).toBe(true)
  })

  it('路由名精确匹配（大小写敏感——路由名是配置键，不是主机名）', () => {
    expect(isRelayQuotaExcluded('nas', NAS_URL, ['NAS'])).toBe(false)
  })

  it('多条排除项任一命中即排除', () => {
    expect(isRelayQuotaExcluded('nas', NAS_URL, ['other', 'nas'])).toBe(true)
    expect(isRelayQuotaExcluded('nas', NAS_URL, ['other', 'http://192.168.1.10:8080'])).toBe(true)
    expect(isRelayQuotaExcluded('nas', NAS_URL, ['other', 'another'])).toBe(false)
  })
})

describe('探测候选筛选（issue #152）', () => {
  const providers = {
    // 自建网关：只有 OpenAI 兼容接口，没有额度端点。
    nas: { baseURL: NAS_URL },
    // 真的中转站：应当照常探测。
    relay: { baseURL: RELAY_URL },
    // 官方厂商端点：卖官方按量余额，不是中转站额度。
    'deepseek-api': { baseURL: 'https://api.deepseek.com/v1' },
    // 厂商直连（没有 baseURL）：不是中转站形态。
    'deepseek-official': {},
  }
  const isOfficial = (baseURL: string): boolean => baseURL.includes('api.deepseek.com')

  it('未配置排除项时：只跳过无 baseURL 与官方端点，其余照常探测', () => {
    const selected = selectRelayQuotaCandidates(providers, isOfficial, undefined)
    expect(selected.map(entry => entry.route)).toEqual(['nas', 'relay'])
  })

  it('排除项命中的路由不进候选 → 完全不发探测请求', () => {
    const selected = selectRelayQuotaCandidates(providers, isOfficial, ['nas'])
    expect(selected.map(entry => entry.route)).toEqual(['relay'])
    // 被排除的路由不再出现在面板候选里（探测与展示共用这一份清单）。
    expect(selected.some(entry => entry.route === 'nas')).toBe(false)
  })

  it('按 origin 排除时，同站的所有路由都不探测', () => {
    const selected = selectRelayQuotaCandidates(
      { nas: { baseURL: NAS_URL }, 'nas-backup': { baseURL: NAS_URL }, relay: { baseURL: RELAY_URL } },
      isOfficial,
      ['http://192.168.1.10:8080'],
    )
    expect(selected.map(entry => entry.route)).toEqual(['relay'])
  })

  it('排除全部路由时不产生任何候选（网关日志彻底安静）', () => {
    const selected = selectRelayQuotaCandidates(providers, isOfficial, ['nas', 'relay'])
    expect(selected).toEqual([])
  })
})
