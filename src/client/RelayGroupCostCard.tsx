import { useMemo, useState } from 'react'
import type { PricingModel } from '../pricing-shared.ts'
import type { UsageStats } from './domain/types.ts'
import {
  estimateRelayGroupCost, isRelayGroupOrigin, parseRelayGroupHistory, RELAY_GROUP_STORAGE_KEY,
  serializeRelayGroupHistory, type RelayGroupPeriod,
} from './domain/relay-group-cost.ts'
import css from './UsageBilling.module.css'

type Pair = Pick<RelayGroupPeriod, 'origin' | 'model'>
type Discovery = { pending: boolean; partial: boolean; stale?: boolean; unlistedSources?: readonly string[] }
type Props = { stats: UsageStats; language: 'zh' | 'en'; configured: readonly PricingModel[]; discovery?: Discovery }
const pairKey = (p: Pair) => JSON.stringify([p.origin, p.model])
const empty: RelayGroupPeriod[] = []

function readHistory() {
  try {
    const raw = window.localStorage.getItem(RELAY_GROUP_STORAGE_KEY)
    return { raw, periods: parseRelayGroupHistory(raw), unavailable: false }
  } catch { return { raw: null, periods: null, unavailable: true } }
}

function discoverPairs(configured: readonly PricingModel[], stats: UsageStats, periods: readonly RelayGroupPeriod[]) {
  const pairs = new Map<string, Pair>()
  const configuredKeys = new Set<string>()
  function add(origin: string, model: string, current = false) {
    if (typeof model !== 'string' || !model || model !== model.trim() || !isRelayGroupOrigin(origin)) return
    const pair = { origin, model }
    const key = pairKey(pair)
    pairs.set(key, pair)
    if (current) configuredKeys.add(key)
  }
  // statsKey is omitted when the server's usage identity equals the configured id.
  for (const m of configured) if (m.route !== 'deepseek-account') add(m.origin, m.statsKey ?? m.key, true)
  for (const day of Object.values(stats.byDayModelsSite ?? {})) {
    for (const [model, sites] of Object.entries(day ?? {})) {
      for (const [key, cell] of Object.entries(sites ?? {})) if (cell?.calls > 0 && key.startsWith('site:')) add(key.slice(5), model)
    }
  }
  for (const p of periods) add(p.origin, p.model)
  return { options: [...pairs.values()].sort((a, b) => a.origin.localeCompare(b.origin) || a.model.localeCompare(b.model)), configuredKeys }
}

function draftOf(p?: RelayGroupPeriod) {
  const text = (n?: number) => n === undefined ? '' : String(n)
  return {
    effectiveDay: p?.effectiveDay ?? '', group: p?.group ?? '', startsMidday: p?.startsMidday ?? false,
    multiplier: text(p?.multiplier), cnyPerSiteUsd: text(p?.cnyPerSiteUsd),
    input: text(p?.baseUsdPerMillion.input), output: text(p?.baseUsdPerMillion.output),
    cacheHit: text(p?.baseUsdPerMillion.cacheHit), cacheWrite: text(p?.baseUsdPerMillion.cacheWrite),
  }
}
type Draft = ReturnType<typeof draftOf>
type Edit = { draft: Draft; original?: RelayGroupPeriod; templateDay: string | undefined; touched: Partial<Draft> }
const numericFields = ['multiplier', 'cnyPerSiteUsd', 'input', 'output', 'cacheHit', 'cacheWrite'] as const
const wide = { minWidth: 0, maxWidth: '100%' }

export function RelayGroupCostCard({ stats, language, configured, discovery }: Props) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en
  const [history, setHistory] = useState(readHistory)
  const [selection, setSelection] = useState<Pair>()
  const [edit, setEdit] = useState<Edit>()
  const [message, setMessage] = useState('')
  const [saved, setSaved] = useState<'saved' | 'removed'>()
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [conflict, setConflict] = useState(false)
  const periods = history.periods ?? empty
  const { options, configuredKeys } = useMemo(() => discoverPairs(configured, stats, periods), [configured, stats.byDayModelsSite, periods])
  function pairStatus(p: Pair) {
    if (!discovery?.pending && !discovery?.stale && configuredKeys.has(pairKey(p))) return t('已配置', 'Configured')
    if (discovery?.pending || discovery?.stale || discovery?.partial || discovery?.unlistedSources?.includes(`site:${p.origin}`)) return t('待确认', 'Unconfirmed')
    return t('未配置', 'Not configured')
  }
  // A polling discovery refresh must not change the target of an in-progress edit.
  const optionsWithSelection = selection && !options.some(p => pairKey(p) === pairKey(selection)) ? [...options, selection] : options
  const pair = selection ?? options[0]
  const timeline = useMemo(() => periods.filter(p => p.origin === pair?.origin && p.model === pair?.model)
    .sort((a, b) => a.effectiveDay.localeCompare(b.effectiveDay)), [periods, pair?.origin, pair?.model])
  const estimate = useMemo(() => pair && history.periods && estimateRelayGroupCost(stats, history.periods, pair), [stats, history.periods, pair])
  const labels = {
    multiplier: t('分组倍率', 'Group multiplier'), cnyPerSiteUsd: t('每站内美元实付人民币', 'CNY paid per site dollar'),
    input: t('普通输入', 'Uncached input'), output: t('输出', 'Output'),
    cacheHit: t('缓存命中', 'Cache hit'), cacheWrite: t('缓存写入', 'Cache write'),
  }
  const close = () => { setEdit(undefined); setMessage(''); setSaved(undefined); setConfirmRemove(false) }
  const reload = () => { setHistory(readHistory()); setConflict(false); close() }
  function begin(original?: RelayGroupPeriod) {
    if (!pair) return
    setSelection(pair)
    const template = original ?? timeline.at(-1)
    const draft = draftOf(template)
    if (!original) { draft.effectiveDay = ''; draft.startsMidday = false }
    setEdit({ draft, touched: {}, templateDay: original ? undefined : template?.effectiveDay, ...(original && { original }) })
    setMessage(''); setSaved(undefined); setConfirmRemove(false)
  }
  const dirty = edit && Object.keys(edit.touched).length > 0
  function change(patch: Partial<Draft>) {
    if (!edit) return
    const touched = { ...edit.touched, ...patch }
    if (!edit.original && patch.effectiveDay !== undefined) {
      // Backfilling an older period must inherit the preceding tariff, never a newer one.
      // Keep fields the user has already changed when they revise the effective date.
      const previous = timeline.findLast(p => !patch.effectiveDay || p.effectiveDay < patch.effectiveDay)
      setEdit({ ...edit, touched, templateDay: previous?.effectiveDay,
        draft: { ...draftOf(previous), startsMidday: false, ...touched } })
    } else setEdit({ ...edit, touched, draft: { ...edit.draft, ...patch } })
    if (!conflict) setMessage('')
  }
  function save() {
    if (!edit || !pair || !history.periods) return
    const { draft: d, original } = edit
    if (timeline.some(p => p !== original && p.effectiveDay === d.effectiveDay)) {
      return setMessage(t('当天已有规则。请编辑该条规则；若为日内切换，请标记切换日。', 'A rule already starts on this date. Edit that period and mark it as a mid-day switch if needed.'))
    }
    if (!d.effectiveDay || !d.group.trim()) return setMessage(t('请填写生效日期和分组名称。', 'Enter an effective date and group name.'))
    for (const field of numericFields) {
      if ((field === 'cacheHit' || field === 'cacheWrite') && !d[field].trim()) continue
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(d[field].trim()) || !Number.isFinite(Number(d[field]))) {
        return setMessage(`${labels[field]} · ${t('请输入大于或等于 0 的有效数字。', 'Enter a finite number of 0 or greater.')}`)
      }
    }
    const period: RelayGroupPeriod = {
      ...pair, group: d.group.trim(), effectiveDay: d.effectiveDay, startsMidday: d.startsMidday,
      multiplier: Number(d.multiplier), cnyPerSiteUsd: Number(d.cnyPerSiteUsd),
      baseUsdPerMillion: { input: Number(d.input), output: Number(d.output),
        ...(d.cacheHit.trim() && { cacheHit: Number(d.cacheHit) }), ...(d.cacheWrite.trim() && { cacheWrite: Number(d.cacheWrite) }) },
    }
    persist([...periods.filter(p => p !== original), period], 'saved')
  }
  function persist(next: RelayGroupPeriod[], action: 'saved' | 'removed') {
    const raw = serializeRelayGroupHistory(next)
    if (raw === null) return setMessage(t('规则无效，请检查日期与输入。', 'Invalid rule. Check the date and fields.'))
    try {
      if (window.localStorage.getItem(RELAY_GROUP_STORAGE_KEY) !== history.raw) {
        setConflict(true)
        return setMessage(t('本地规则已变更。请先保留草稿内容，再重新载入已保存规则。', 'Stored rules changed. Copy any draft values you need before reloading the saved rules.'))
      }
      window.localStorage.setItem(RELAY_GROUP_STORAGE_KEY, raw)
      setHistory({ raw, periods: next, unavailable: false }); close(); setSaved(action)
    } catch { setMessage(t('本地保存失败，草稿已保留。请检查浏览器存储后重试。', 'Could not save locally. Check browser storage and retry. Your draft is still here.')) }
  }
  function numeric(field: typeof numericFields[number]) {
    return <label className={css.userPriceField} key={field}>
      <span className={css.ctlLabel}>{labels[field]}</span>
      <input className={css.userPriceInputNum} type="text" inputMode="decimal" value={edit!.draft[field]} onChange={e => change({ [field]: e.target.value })} />
    </label>
  }
  const amount = (n: number | null, unit: string) => n === null ? '—' : `${unit}${n.toLocaleString(language, { maximumSignificantDigits: 8 })}`
  return <section className={css.setCard} data-testid="billing-relay-group-cost">
    <div className={css.setCardMeta}>
      <h3 className={css.setCardTitle}>{t('中转分组与充值成本', 'Relay groups and recharge cost')}</h3>
      <p className={css.setCardDesc}>{t('按站点与模型的历史规则估算。规则保存在此浏览器，仅影响此处显示。', 'Estimate from historical rules for each relay and model. Rules are saved in this browser and apply only to this view.')}</p>
    </div>
    {!history.periods && <div role="alert">{history.unavailable ? t('无法读取浏览器存储。', 'Browser storage is unavailable.') : t('本地规则损坏或版本不受支持，已保留原数据并停用编辑。', 'Stored rules are damaged or unsupported. Editing is disabled to preserve the data.')}
      {' '}<button className={css.btn} type="button" onClick={reload}>{t('重新读取', 'Retry')}</button></div>}
    {discovery?.pending ? <small role="status">{t('正在读取已配置模型…', 'Loading configured models…')}</small> :
      (discovery?.stale || discovery?.partial) && <small role="status">{discovery.stale
        ? t('无法更新已配置模型，切回此窗口可重试。', 'Could not refresh configured models. Refocus this window to retry.')
        : t('部分通道未能读取。请检查宿主通道配置后切回此窗口重试。', 'Some channels could not be read. Check their host configuration and refocus this window to retry.')}</small>}
    {pair ? <>
      <label className={css.userPriceField}><span className={css.ctlLabel}>{t('中转来源 / 模型', 'Relay origin / model')}</span>
        <select className={css.userPriceInput} style={wide} value={pairKey(pair)} disabled={dirty || conflict} onChange={e => {
          setSelection(optionsWithSelection.find(p => pairKey(p) === e.target.value)); close()
        }}>{optionsWithSelection.map(p => <option key={pairKey(p)} value={pairKey(p)}>{p.origin} · {p.model} · {pairStatus(p)}</option>)}</select>
      </label>
      {estimate && <div className={css.setCell}>
        <small>{t('所选模型 · 全部已记录日期', 'Selected model · all recorded dates')} · {pair.model}</small>
        <div className={css.ctlGroup}>
          <strong>{t('站内金额小计', 'Site subtotal')} {amount(estimate.faceUsd, '$')}</strong>
          <strong>{t('实付充值成本估算', 'Estimated recharge cost')} {amount(estimate.estimatedCny, '¥')}</strong>
        </div>
        <small>{t('已计价', 'Priced')} {estimate.pricedCalls} · {t('缺少计价依据', 'Missing pricing')} {estimate.missingCalls} · {t('来源不明', 'Unattributed')} {estimate.unattributedCalls} · {t('订阅调用', 'Plan calls')} {estimate.planCalls}</small>
        {estimate.partial && <small>{t('数据不完整，仅汇总可计价的调用。', 'Partial coverage. Subtotals include priced calls only.')}</small>}
      </div>}
      {history.periods && <>
        <small className={css.setHint}>{t('生效日期按宿主时区', 'Effective dates use the host time zone')} · {stats.timezone ? `${stats.timezone.name} (${stats.timezone.offset})` : t('快照未记录时区', 'Time zone unavailable in this snapshot')}</small>
        {timeline.length > 0 && <ol className={css.ctlCol} aria-label={t('规则时间线', 'Rule timeline')} style={{ margin: 0, paddingInlineStart: '1.5em' }}>
          {timeline.map(p => <li key={p.effectiveDay}><div className={css.ctlGroup}>
            <span>{p.effectiveDay} · {p.group} · ×{p.multiplier} · ¥{p.cnyPerSiteUsd}/$1{p.startsMidday ? ` · ${t('切换日不计价', 'Switch day excluded')}` : ''}</span>
            <button type="button" className={css.btn} disabled={dirty || conflict} onClick={() => begin(p)} aria-label={`${t('编辑', 'Edit')} ${p.effectiveDay}`}>{t('编辑', 'Edit')}</button>
          </div></li>)}
        </ol>}
        {!edit ? <div className={css.ctlGroup}><button className={css.btn} type="button" onClick={() => begin()}>{t('新增规则期间', 'Add period')}</button></div> :
          <form className={css.setCell} onSubmit={e => { e.preventDefault(); save() }}>
            <strong>{edit.original ? `${t('编辑期间', 'Edit period')} · ${edit.original.effectiveDay}` : t('新增规则期间', 'New period')}</strong>
            {edit.templateDay && <small>{t('沿用上期规则，可在保存前修改', 'Starting values copied from the preceding period')} · {edit.templateDay}</small>}
            <div className={css.ctlGroup}>
              <label className={css.userPriceField}><span className={css.ctlLabel}>{t('生效日期', 'Effective date')}</span><input className={css.userPriceInput} type="date" value={edit.draft.effectiveDay} onChange={e => change({ effectiveDay: e.target.value })} /></label>
              <label className={css.userPriceField}><span className={css.ctlLabel}>{t('分组名称', 'Group name')}</span><input className={css.userPriceInput} value={edit.draft.group} onChange={e => change({ group: e.target.value })} /></label>
              {numeric('multiplier')}{numeric('cnyPerSiteUsd')}
            </div>
            <small>{t('充值 ¥1 到账站内 $1，填 1；充值 ¥60 到账 $100，填 0.6（60 ÷ 100）。', 'If ¥1 credits $1, enter 1. If ¥60 credits $100, enter 0.6 (60 ÷ 100).')}</small>
            <label><input type="checkbox" className={css.userPriceCheck} checked={edit.draft.startsMidday} onChange={e => change({ startsMidday: e.target.checked })} /> {t('日内切换分组（当天无法拆分，从次日计价）', 'Mid-day switch (exclude this day and price from the next day)')}</label>
            <div className={css.ctlCol}>
              <strong>{t('分组倍率前的站内美元单价 / 百万 token', 'Base site USD per 1M tokens before the group multiplier')}</strong>
              <div className={css.ctlGroup}>{numericFields.slice(2).map(numeric)}</div>
              <small>{t('缓存单价可留空。有相应 token 时，该日调用将缺价；免费请填 0。', 'Cache prices may be blank. Days with those tokens then lack pricing. Enter 0 for a free rate.')}</small>
            </div>
            <div className={css.ctlGroup}>
              <button type="submit" className={css.btn} disabled={conflict || confirmRemove}>{t('保存规则', 'Save rule')}</button>
              {edit.original && !conflict && !confirmRemove && <button type="button" className={css.btn} onClick={() => setConfirmRemove(true)}>{t('删除期间', 'Remove period')}</button>}
              {conflict ? <button type="button" className={css.btn} onClick={reload}>{t('放弃草稿并重新载入', 'Discard draft and reload')}</button> :
                <button type="button" className={css.btn} onClick={close}>{t('取消', 'Cancel')}</button>}
            </div>
            {confirmRemove && edit.original && !conflict && <div className={css.ctlGroup}>
              <span>{t('确认删除此期间？', 'Remove this period?')} {pair.origin} · {pair.model} · {edit.original.effectiveDay} · {edit.original.group}</span>
              <button type="button" className={css.btn} onClick={() => persist(periods.filter(p => p !== edit.original), 'removed')}>{t('确认删除', 'Confirm removal')}</button>
              <button type="button" className={css.btn} onClick={() => setConfirmRemove(false)}>{t('保留期间', 'Keep period')}</button>
            </div>}
          </form>}
      </>}
    </> : !discovery?.pending && <p className={css.setHint}>{t('尚无可识别的中转来源与模型。请在宿主配置中转模型，或通过中转通道使用一次该模型。', 'No identifiable relay and model pairs yet. Configure a relay model in the host or use the model through its relay.')}</p>}
    {message && <small role="alert">{message}</small>}
    {saved && <small role="status">{saved === 'saved' ? t('规则已保存在此浏览器。', 'Rule saved in this browser.') : t('已删除此期间。', 'Period removed.')}</small>}
  </section>
}
