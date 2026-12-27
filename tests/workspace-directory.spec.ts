/**
 * 宿主工作区记录的归一（宿主 0.4.0 适配，2026-12-27）。
 *
 * 真机 A/B（rc.5 基线 + 0.4.0-alpha.1 / alpha.2 / alpha.3 / rc.1，同一份 97 会话的验收副本）：
 * 13 条端点里只有 `task-queue.workspaces` 不同——rc.5 是 8 项，0.4.0 四个版本上都是空。
 * 根因：宿主 0.4.0 起工作区记录**不再自带 `path`**（工作区可配多个本地目录，目录改由默认
 * 环境给），插件三处消费方各读一遍 `record.path`，一起读空：队列选不到目标工作区，
 * 已排任务启动即报「workspace is no longer available」。
 *
 * 契约：
 * 1. 两代形状都归一成 `{ id, path, title }`：旧形状读记录自带的 `path`，新形状取
 *    `environments.mainDirectory(defaultEnvironmentId)`；顺序跟宿主的登记顺序；
 * 2. 目录取不到的工作区**跳过**（不猜目录——猜错会把任务排进别的工程），其余照常；
 * 3. 可选依赖的任何失败都不外溢：registry 缺席 / 形状不认识 / 读取抛错 → 空数组；
 * 4. 标题缺省回落为目录本身。
 */

import { describe, expect, it } from 'vitest'
import { workspaceDirectoriesOf } from '../src/workspace-directory.ts'

/** 宿主 ≤ 0.3.x 的形状：记录自带 path。 */
const LEGACY_REGISTRY = {
  list: () => [
    { id: 'ws-1', path: '/Users/me/design', title: 'design', createdAt: '2026-12-01T00:00:00.000Z' },
    { id: 'ws-2', path: '/Users/me/deepseek-harness', title: 'harness', createdAt: '2026-12-02T00:00:00.000Z' },
  ],
}

/** 宿主 0.4.0 的形状：记录不命名目录，目录由 registry.environments 给。 */
function modernRegistry() {
  const directories = new Map<string, string>([
    ['env-1', '/Users/me/design'],
    ['env-2', '/Users/me/deepseek-harness'],
  ])
  const environments = {
    get: (id: string) => (directories.has(id) ? { id, resources: [{ kind: 'dir', path: directories.get(id) }] } : undefined),
    require: (id: string) => {
      const environment = environments.get(id)
      if (environment === undefined) throw new Error(`unknown environment ${id}`)
      return environment
    },
    mainDirectory(id: string) {
      const environment = this.require(id)
      return (environment.resources[0] as { path: string }).path
    },
  }
  return {
    environments,
    list: () => [
      { id: 'ws-1', defaultEnvironmentId: 'env-1', title: 'design', createdAt: '2026-12-01T00:00:00.000Z' },
      { id: 'ws-2', defaultEnvironmentId: 'env-2', title: 'harness', createdAt: '2026-12-02T00:00:00.000Z' },
    ],
  }
}

describe('宿主工作区记录的归一（宿主 0.4.0：记录不再自带 path）', () => {
  it('旧形状（≤ 0.3.x）：读记录自带的 path，顺序与标题原样保留', () => {
    expect(workspaceDirectoriesOf(LEGACY_REGISTRY)).toEqual([
      { id: 'ws-1', path: '/Users/me/design', title: 'design' },
      { id: 'ws-2', path: '/Users/me/deepseek-harness', title: 'harness' },
    ])
  })

  it('新形状（0.4.0）：目录取默认环境的主目录，结果与旧形状逐字段相同', () => {
    expect(workspaceDirectoriesOf(modernRegistry())).toEqual(workspaceDirectoriesOf(LEGACY_REGISTRY))
  })

  it('新形状：mainDirectory 以 environments 为 this 调用（依赖 this 的实现也能用）', () => {
    const seen: unknown[] = []
    const registry = {
      environments: {
        mainDirectory(this: unknown, id: string) {
          seen.push(this)
          return `/Users/me/${id}`
        },
      },
      list: () => [{ id: 'ws-9', defaultEnvironmentId: 'ws-dir', title: 't' }],
    }
    expect(workspaceDirectoriesOf(registry)[0]?.path).toBe('/Users/me/ws-dir')
    expect(seen).toEqual([registry.environments])
  })

  it('两代形状混在一份登记表里也能归一（宿主迁移期）', () => {
    const registry = {
      environments: { mainDirectory: () => '/Users/me/new' },
      list: () => [
        { id: 'ws-old', path: '/Users/me/old', title: 'old' },
        { id: 'ws-new', defaultEnvironmentId: 'env-new', title: 'new' },
      ],
    }
    expect(workspaceDirectoriesOf(registry)).toEqual([
      { id: 'ws-old', path: '/Users/me/old', title: 'old' },
      { id: 'ws-new', path: '/Users/me/new', title: 'new' },
    ])
  })

  it('目录取不到的工作区跳过，不影响其余工作区，也不抛错', () => {
    const base = modernRegistry()
    const cases: { name: string; registry: unknown }[] = [
      { name: 'mainDirectory 抛错（环境记录缺失）', registry: { environments: { mainDirectory: () => { throw new Error('unknown environment') } }, list: base.list } },
      { name: 'mainDirectory 返回非字符串', registry: { environments: { mainDirectory: () => undefined }, list: base.list } },
      { name: 'mainDirectory 返回空串', registry: { environments: { mainDirectory: () => '' }, list: base.list } },
      { name: 'registry 没有 environments', registry: { list: base.list } },
      { name: 'environments 没有 mainDirectory', registry: { environments: {}, list: base.list } },
      { name: 'defaultEnvironmentId 不是字符串', registry: { ...base, list: () => [{ id: 'ws-1', title: 'design' }] } },
    ]
    for (const testCase of cases) {
      expect(workspaceDirectoriesOf(testCase.registry), testCase.name).toEqual([])
    }
    // 只有一个工作区取不到目录时，另一个照常出现。
    const registry = modernRegistry()
    const original = registry.environments.mainDirectory
    registry.environments.mainDirectory = function (this: typeof registry.environments, id: string) {
      return id === 'env-1' ? original.call(this, id) : undefined
    }
    expect(workspaceDirectoriesOf(registry).map(workspace => workspace.id)).toEqual(['ws-1'])
  })

  it('malformed 记录跳过；标题缺省回落为目录本身', () => {
    const registry = {
      list: () => [
        null,
        'not a record',
        { id: 'ws-empty', path: '', title: 'empty path' },
        { id: 'ws-num', path: 42 },
        { path: '/Users/me/untitled' },
        { id: 'ws-blank', path: '/Users/me/blank', title: '' },
      ],
    }
    expect(workspaceDirectoriesOf(registry)).toEqual([
      { id: undefined, path: '/Users/me/untitled', title: '/Users/me/untitled' },
      { id: 'ws-blank', path: '/Users/me/blank', title: '/Users/me/blank' },
    ])
  })

  it('registry 缺席 / 形状不认识 / 读取失败一律空数组，绝不抛错', () => {
    expect(workspaceDirectoriesOf(undefined)).toEqual([])
    expect(workspaceDirectoriesOf(null)).toEqual([])
    expect(workspaceDirectoriesOf('workspaceRegistry')).toEqual([])
    expect(workspaceDirectoriesOf({})).toEqual([])
    expect(workspaceDirectoriesOf({ list: 'not a function' })).toEqual([])
    expect(workspaceDirectoriesOf({ list: () => { throw new Error('storage offline') } })).toEqual([])
    expect(workspaceDirectoriesOf({ list: () => undefined })).toEqual([])
    expect(workspaceDirectoriesOf({ list: () => ({ items: [] }) })).toEqual([])
    expect(workspaceDirectoriesOf({ list: () => [] })).toEqual([])
  })

  it('回归钉：0.4.0 形状的记录确实没有 path——按旧写法直读会读空', () => {
    const registry = modernRegistry()
    const records = registry.list() as { path?: unknown }[]
    expect(records.length).toBe(2)
    expect(records.filter(record => typeof record.path === 'string' && record.path !== '')).toEqual([])
    expect(workspaceDirectoriesOf(registry).length).toBe(2)
  })
})
