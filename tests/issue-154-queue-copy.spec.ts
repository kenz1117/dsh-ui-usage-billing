// issue #154：低谷队列快捷入队的中文提示说「输入框 / 输入内容」，不说「草稿 / 清稿」。
// 输入框里是随时可以点发送的正文，用户不会把它当草稿；「清稿」也不是输入框场景的说法。
import { describe, expect, it } from 'vitest'
import { en, zh } from '../src/client/locales.ts'

const QUICK_QUEUE_KEYS = Object.keys(zh).filter(key => key.startsWith('quickQueue')) as (keyof typeof zh)[]

describe('issue #154: quick-queue copy speaks of the input box, not drafts', () => {
  it('labels the clear option as clearing the input box', () => {
    expect(zh.quickQueueClear).toBe('入队后清空输入框')
  })

  it('keeps the English label as-is (draft is the usual English term)', () => {
    expect(en.quickQueueClear).toBe('Clear after enqueue')
  })

  it('never says 草稿 or 清稿 in any quick-queue Chinese string', () => {
    expect(QUICK_QUEUE_KEYS.length).toBeGreaterThan(5)
    for (const key of QUICK_QUEUE_KEYS) {
      expect(zh[key], key).not.toMatch(/草稿|清稿/)
    }
  })

  it.each([
    'quickQueueEmpty',
    'quickQueueBusy',
    'quickQueueAttachments',
    'quickQueueDraftChanged',
    'quickQueueUnsupported',
  ] as const)('%s names the input box or its content', key => {
    expect(zh[key]).toMatch(/输入框|输入内容/)
  })
})
