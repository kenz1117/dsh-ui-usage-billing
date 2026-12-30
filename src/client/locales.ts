/** Locale dictionaries for the usage billing surface. */

import { peakZh, peakEn } from './peak-schedule-locales.ts'

export type UsageBillingKey =
  | keyof typeof peakZh
  | 'title'
  | 'cost'
  | 'todayCost'
  | 'monthCost'
  | 'yearCost'
  | 'monthProjected'
  | 'monthProjectedHint'
  | 'liveTurn'
  | 'liveSession'
  | 'liveSessionSub'
  | 'calls'
  | 'cacheHitRate'
  | 'tokens'
  | 'inputTokens'
  | 'outputTokens'
  | 'avgCost'
  | 'weekSpend'
  | 'kpiOverview'
  | 'kpiRange'
  | 'avgRangeToday'
  | 'avgRange7d'
  | 'avgRangeWeek'
  | 'avgRangeMonth'
  | 'avgRangeAll'
  | 'avgRangeCustom'
  | 'customRangeStart'
  | 'customRangeEnd'
  | 'trend'
  | 'trend7d'
  | 'trend30d'
  | 'trendMetric'
  | 'trendMetricCost'
  | 'trendMetricTokens'
  | 'pricingSearch'
  | 'bandPinHint'
  | 'trendEmpty'
  | 'trendTotal'
  | 'roundsUnit'
  | 'healthModelsLive'
  | 'healthVendorsDown'
  | 'healthVendorsUnavailable'
  | 'budget'
  | 'budgetRemain'
  | 'budgetAmount'
  | 'budgetSummary'
  | 'sessions'
  | 'sessionTitle'
  | 'lastActive'
  | 'sessionOverflow'
  | 'budgetTierBody'
  | 'models'
  | 'allTimeModels'
  | 'providerBilling'
  | 'channelUnknown'
  | 'directTag'
  | 'relayTag'
  | 'unknownTag'
  | 'missingChannelTag'
  | 'unverifiedChannelTag'
  | 'brokenChannelTag'
  | 'missingChannelHint'
  | 'unverifiedChannelHint'
  | 'brokenChannelHint'
  | 'costPartial'
  | 'snapshotSourceIncompleteNotice'
  | 'channelUsageTooltip'
  | 'costUnavailable'
  | 'unknownChannelHint'
  | 'planCountUnit'
  | 'actual'
  | 'pricing'
  | 'input'
  | 'output'
  | 'cacheHit'
  | 'peak'
  | 'offPeak'
  | 'flat'
  | 'band'
  | 'close'
  | 'footer'
  | 'footerCredit'
  | 'lastUpdated'
  | 'noData'
  | 'todayRate'
  | 'rateLive'
  | 'rateBuiltin'
  | 'pricingSyncedAt'
  | 'pricingSyncNow'
  | 'pricingSyncing'
  | 'promoBadge'
  | 'promoUntil'
  | 'promoOpenEnded'
  | 'pricingTip'
  | 'pricingUnit'
  | 'pricingNotes'
  | 'ubPeak'
  | 'ubOff'
  | 'ubStd'
  | 'peakBand'
  | 'pricingSource'
  | 'noteCache'
  | 'noteBand'
  | 'noteSource'
  | 'balance'
  | 'recharge'
  | 'rechargeHint'
  | 'balanceUnconfigured'
  | 'balanceUnauthorized'
  | 'walletLogin'
  | 'walletPlatform'
  | 'walletInvalid'
  | 'walletNoService'
  | 'walletNoMetadata'
  | 'walletSignedOut'
  | 'balanceUnreachable'
  | 'uncatalogued'
  | 'estimatedPricing'
  | 'balanceDays'
  | 'balanceLowBody'
  | 'reconcileDrift'
  | 'reconcileDismiss'
  | 'subscriptionNotConfigured'
  | 'subscriptionUnauthorized'
  | 'subscriptionUnavailable'
  | 'subscriptionInvalid'
  | 'subscriptionRateLimited'
  | 'subscriptionSession'
  | 'subscriptionDaily'
  | 'subscriptionWeekly'
  | 'subscriptionMonthly'
  | 'subscriptionBilling'
  | 'subscriptionRemaining'
  | 'subscriptionExhausted'
  | 'subscriptionReset'
  | 'subscriptionNoApi'
  | 'floatWindow'
  | 'floatModeCombined'
  | 'floatModeSubscription'
  | 'floatMode'
  | 'floatTargets'
  | 'floatWindowHint'
  | 'floatPrimaryToday'
  | 'floatPrimaryWeek'
  | 'floatPrimaryMonth'
  | 'floatNoTargets'
  | 'floatNoTargetsHint'
  | 'cardDisplay'
  | 'cardDisplayHint'
  | 'displayPlacement'
  | 'displayPlacementFooter'
  | 'displayPlacementLeft'
  | 'displayPlacementBoth'
  | 'displayPlacementHint'
  | 'displayPlacementFallback'
  | 'cardTone'
  | 'cardNeutral'
  | 'cardBlue'
  | 'cardMode'
  | 'cardModeAuto'
  | 'cardModeAutoHint'
  | 'cardModeFull'
  | 'cardModeFullHint'
  | 'cardModeFullSqueezeHint'
  | 'cardModeCompact'
  | 'cardModeHidden'
  | 'cardModeHiddenHint'
  | 'cardModeFallback'
  | 'nativeSettingsNav'
  | 'nativeSettingsIntro'
  | 'nativeSettingsHiddenHint'
  | 'shortcutOpenDashboard'
  | 'cardMetric'
  | 'cardMetricMoney'
  | 'cardMetricTokens'
  | 'cardSpan'
  | 'cardSpanDay'
  | 'cardSpanWeek'
  | 'cardSpanMonth'
  | 'cardDeltaBadge'
  | 'cardDeltaShow'
  | 'cardDeltaHide'
  | 'planEstimateTitle'
  | 'planEstimateHint'
  | 'planEstimateEnable'
  | 'planEstimateOn'
  | 'planEstimateOff'
  | 'planEstimateBenchmark'
  | 'planBenchmarkOfficial'
  | 'planBenchmarkOfficialShort'
  | 'planBenchmarkOpencodeGo'
  | 'planBenchmarkOpencode'
  | 'planBenchmarkOpencodeGoFull'
  | 'planBenchmarkOpencodeFull'
  | 'planBenchmarkOpencodeGoDesc'
  | 'planBenchmarkOpencodeDesc'
  | 'planBenchmarkAlibabaCn'
  | 'planEstimateChannels'
  | 'planEstimateAllChannels'
  | 'planEstimateNoChannels'
  | 'planEstimateCompareToday'
  | 'planNoPlanTodayHint'
  | 'planEstimateFallbackHint'
  | 'planQuotaBadge'
  | 'planCardParen'
  | 'planEquivParen'
  | 'planEquivShort'
  | 'planPeakOffShort'
  | 'planPopHeader'
  | 'planPopCashLine'
  | 'planBenchmarkFlatRate'
  | 'planBenchmarkUnavailable'
  | 'planBenchmarkUnavailableHint'
  | 'planBenchmarkSourceNote'
  | 'planCacheHitEstimatedHint'
  | 'planPrecisionSessionRatio'
  | 'planPrecisionApprox'
  | 'planOfficialWindowNote'
  | 'planTrendLegend'
  | 'planRoundLegend'
  | 'planShareTitle'
  | 'planShareSavings'
  | 'triggerMonthTokens'
  | 'triggerTodayTokens'
  | 'triggerWeekTokens'
  | 'subscriptionsStale'
  | 'balanceStaleNotice'
  | 'staleLedgerNotice'
  | 'staleSnapshotNotice'
  | 'retryChannelDetails'
  | 'retryUsageStats'
  | 'updatingUsage'
  | 'vsYesterday'
  | 'vsPreviousWeek'
  | 'yesterdayCost'
  | 'sparkWeek'
  | 'noComparison'
  | 'points'
  | 'tryAgain'
  | 'usageUnavailable'
  | 'readingData'
  | 'cachedData'
  | 'lastSuccess'
  | 'balanceUnavailable'
  | 'subsUnavailable'
  | 'relayStale'
  | 'relayUnavailable'
  | 'referenceRate'
  | 'priceReadFailed'
  | 'syncBuiltin'
  | 'syncDone'
  | 'catalogUnavailable'
  | 'noRateMatches'
  | 'scrollPrices'
  | 'displayOptions'
  | 'sessionSample'
  | 'costTop'
  | 'sessionBasis'
  | 'allTimeTokens'
  | 'staleShort'
  | 'tokenScope'
  | 'statsPartial'
  | 'statsLoadFailed'
  | 'unreadableNotice'
  | 'unreadableFormatNotice'
  | 'unreadableNoLedgerNotice'
  | 'tokenCacheWrite'
  | 'toolRank'
  | 'toolName'
  | 'userPrices'
  | 'userPricesHint'
  | 'userPriceSave' | 'priceSaved'
  | 'userPriceEditIdentity'
  | 'priceFromConfig' | 'priceNotConfigured' | 'priceConfigUnknown' | 'priceFromHistory' | 'priceSearchCount' | 'priceSearchHint' | 'priceSearchRate' | 'priceOptionsHint'
  | 'priceCatalogToggle' | 'pricePickerUsed' | 'pricePickerEmpty' | 'priceSourceNoSite' | 'priceMissingScopeHint' | 'priceEditModelWide'
  | 'pricePicker' | 'priceModelsPartial' | 'priceModelsPending' | 'priceModelDefault' | 'priceIncomplete' | 'priceUnpriced'
  | 'userPriceModel'
  | 'userPriceSource'
  | 'userPriceSourceHint'
  | 'userPriceOffPeak'
  | 'userPriceNormal'
  | 'userPriceCurrency'
  | 'userPriceAdd'
  | 'userPriceRemoveSelected'
  | 'userPriceSelect'
  | 'sessionStaleBadge'
  | 'sessionUntitled'
  | 'sessionSubCost'
  | 'sessionSubCalls'
  | 'sessionSubRow'
  | 'heatmapLess'
  | 'heatmapMore'
  | 'currency'
  | 'currencyCny'
  | 'currencyUsd'
  | 'currencyEur'
  | 'language'
  | 'heatmap'
  | 'rounds'
  | 'roundsHint'
  | 'anomaly'
  | 'model'
  | 'thModel'
  | 'thInputMiss'
  | 'thInputHit'
  | 'costAbbr'
  | 'tabOverview'
  | 'tabTrends'
  | 'tabProviders'
  | 'tabPricing'
  | 'tabSettings'
  | 'budgetHint'
  | 'peakAlertHint'
  | 'peakAlertDescPeak'
  | 'peakAlertDescOff'
  | 'peakAlertDescPeakZhipu'
  | 'peakAlertDescOffZhipu'
  | 'peakAlertQueuePeak'
  | 'peakAlertQueueOff'
  | 'export'
  | 'exportCsvDay'
  | 'exportCsvSession'
  | 'exportJson'
  | 'peakShare'
  | 'peakSharePerCall'
  | 'offPeakSavings'
  | 'perfMax'
  | 'weekCost'
  | 'roleCost'
  | 'roleUser'
  | 'roleAssistant'
  | 'roleTool'
  | 'roleHint'
  | 'tierPeak'
  | 'tierOff'
  | 'tierToPeak'
  | 'tierToOff'
  | 'tierAlertEnterPeak'
  | 'tierAlertEnterOff'
  | 'tierAlertEnterPeakZhipu'
  | 'tierAlertEnterOffZhipu'
  | 'peakAlertTitlePeak'
  | 'peakAlertTitleOff'
  | 'peakAlert'
  | 'peakAlertLeadMin'
  | 'peakAlertPos'
  | 'peakAlertMode'
  | 'peakAlertPosCorner'
  | 'peakAlertPosCenter'
  | 'peakAlertModePeak'
  | 'peakAlertModeOff'
  | 'peakAlertModeBoth'
  | 'peakAlertWebNotify'
  | 'peakAlertPreview'
  | 'balanceAlert'
  | 'balanceAlertHint'
  | 'balanceAlertOnDesc'
  | 'balanceAlertOffDesc'
  | 'balanceAlertThreshold'
  | 'sessionCleanupSetting'
  | 'sessionCleanupSettingHint'
  | 'sessionCleanupDeductToggle'
  | 'sessionCleanupDeductOn'
  | 'sessionCleanupDeductOff'
  | 'sessionCleanupRestore'
  | 'sessionCleanupCount'
  | 'sessionRemove'
  | 'sessionRemoveHint'
  | 'sessionClearList'
  | 'sessionClearListHint'
  | 'sessionCleanupFailed'
  | 'sessionCleanupLoadFailed'
  | 'planTypeCode'
  | 'planTypeToken'
  | 'subscriptionFeePerMonth'
  | 'triggerToday'
  | 'triggerMonth'
  | 'subscriptionTag'
  | 'cellEstimateHint'
  | 'free'
  | 'perfSamples'
  | 'perfTtft'
  | 'perfP50'
  | 'perfP90'
  | 'perfTps'
  | 'perfLatency'
  | 'perfEstimated'
  | 'perfEmpty'
  | 'perfTpsUnit'
  | 'perfTitle'
  | 'perfHint'
  | 'perfAll'
  | 'perfChartEmpty'
  | 'heatmapYear'
  | 'heatmapHalf'
  | 'heatmapMonth'
  | 'metricCost'
  | 'metricTokens'
  | 'heatmapTotal'
  | 'activeDays'
  | 'streakDays'
  | 'subscriptionAutoDetect'
  | 'pluginAuthor'
  | 'pluginRepository'
  | 'pluginNpm'
  | 'pluginLicense'
  | 'tabToken'
  | 'tokenExport'
  | 'tokenExportCsv'
  | 'tokenReasoningShare'
  | 'tokenReasoningShort'
  | 'tokenIo'
  | 'tokenPeak'
  | 'densityLabel'
  | 'densityHint'
  | 'densityCompact'
  | 'densityDefault'
  | 'densityComfortable'
  | 'motionLabel'
  | 'motionHint'
  | 'motionOff'
  | 'motionSubtle'
  | 'motionRich'
  | 'settingsNavDisplayPref'
  | 'settingsNavBudget'
  | 'settingsNavAlert'
  | 'settingsNavDisplay'
  | 'settingsNavAdvanced'
  | 'settingsNavAbout'
  | 'settingsSearchPlaceholder'
  | 'settingsSearchEmpty'
  | 'sessionsViewAll'
  | 'sessionsViewTop'
  | 'sessionViewerSearch'
  | 'modelBudgetTitle'
  | 'modelBudgetHint'
  | 'modelBudgetBody'
  | 'modelBudgetPlaceholder'
  | 'moreWorksTitle'
  | 'adEngramName'
  | 'adEngramDesc'
  | 'adRainbowName'
  | 'adRainbowDesc'
  | 'kpiDescCacheHit'
  | 'kpiDescTokens'
  | 'kpiDescAvgCost'
  | 'kpiDescCalls'
  | 'kpiDescReasoning'
  | 'kpiDescIo'
  | 'kpiDescPeak'
  | 'healthDotLive'
  | 'healthDotFailed'
  | 'healthDotUnknown'
  | 'settingsSectionDisplay'
  | 'emptyHint'
  | 'tokenDaily'
  | 'tokenByModel'
  | 'tokenMiss'
  | 'tokenHit'
  | 'tokenOutput'
  | 'tokenViewStructure'
  | 'tokenViewModel'
  | 'tokenHitShort'
  | 'tokenMissShort'
  | 'tokenTotal'
  | 'tokenShare'
  | 'usageStatsTool'
  | 'usageStatsToolHint'
  | 'balanceGranted'
  | 'balanceTopped'
  | 'balanceDaily'
  | 'balanceDaysLong'
  | 'balanceDaysUnit'
  | 'popTodayModel'
  | 'popNoConsumption'
  | 'popTitle'
  | 'popBalanceUnavailable'
  | 'popQuotaUnavailable'
  | 'popSourceUnknown'
  | 'popPartialSource'
  | 'popMultipleSources'
  | 'popUnknownUnit'
  | 'popDirectLead'
  | 'popSubLead'
  | 'sourceEstimate'
  | 'unpricedHint'
  | 'channelVisibility'
  | 'channelVisibilityHint'
  | 'channelVisibilityShowAll'
  | 'channelVisibilityHidden'
  | 'channelVisibilityEmpty'
  | 'unpricedMore'
  | 'unpricedFix'
  | 'searchEstimateHint'
  | 'siteListDisplay'
  | 'siteListDisplayHint'
  | 'liveCostBar'
  | 'liveCostBarHint'
  | 'liveCostBarPosition'
  | 'liveCostBarPosBelow'
  | 'liveCostBarPosAbove'
  | 'liveCostBarPosToolbar'
  | 'exportCsvSite'
  | 'panelRelayQuota'
  | 'relayBalance'
  | 'relayNoQuota'
  | 'relayWindowUsed'
  | 'relayKindNewApi'
  | 'relayKindSub2Api'
  | 'relayKindUnknown'
  | 'relayExclusionsTitle'
  | 'relayExclusionsHint'
  | 'relayExclusionMatches'
  | 'relayExclusionNoMatch'
  | 'relayExclusionRedacted'
  | 'relayExclusionUnmatchedHint'
  | 'expandAll'
  | 'collapseAll'
  | 'todayOnly'
  | 'todayNoConsumption'
  | 'commandUsageLabel'
  | 'commandUsageDescription'
  | 'sessionOpen'
  | 'sessionOpenFailed'
  | 'sessionOpenUnavailable'
  | 'tabAgents'
  | 'tabQueue'
  | 'queueSubtitle'
  | 'queueUntilPeak'
  | 'queueUntilOffPeak'
  | 'queueSavingCash'
  | 'queueSavingQuota'
  | 'queueSavingSchedule'
  | 'queueUnsupportedTitle'
  | 'queueUnsupportedBody'
  | 'queueSafety'
  | 'queueSafetyIsolated'
  | 'queueSafetyReuse'
  | 'queueReusePlanned'
  | 'queueReuseDone'
  | 'queueFallbackReason'
  | 'queueReuseModelNote'
  | 'queueWorkspace'
  | 'queueModel'
  | 'queueNoOptions'
  | 'queueNoWorkspace'
  | 'queueWorkspaceUnresolved'
  | 'queueNoOfficialRoute'
  | 'queueNoOfficialModel'
  | 'queueNoScheduledModel'
  | 'queuePromptLabel'
  | 'queuePromptPlaceholder'
  | 'queuePrivacy'
  | 'queueEnqueue'
  | 'queueImport'
  | 'queueImportHint'
  | 'queueImported'
  | 'queueImportFormat'
  | 'queueImportTooLarge'
  | 'queueActive'
  | 'queueClearFinished'
  | 'queueEmpty'
  | 'queueLoading'
  | 'queueOpenSession'
  | 'queueRemoveQueued'
  | 'queueRemoveHistory'
  | 'queueStatusQueued'
  | 'queueStatusStarting'
  | 'queueStatusRunning'
  | 'queueStatusCompleted'
  | 'queueStatusFailed'
  | 'quickQueueToggle'
  | 'quickQueueEntry'
  | 'quickQueueEntryHint'
  | 'quickQueueReuseEntry'
  | 'quickQueueReuseEntryHint'
  | 'quickQueueEnqueue'
  | 'quickQueueEnqueueing'
  | 'quickQueueWaiting'
  | 'quickQueueClear'
  | 'quickQueueEnqueued'
  | 'quickQueueEmpty'
  | 'quickQueueBusy'
  | 'quickQueueAttachments'
  | 'quickQueueContext'
  | 'quickQueueModelNotEligible'
  | 'quickQueueWorkspaceUnknown'
  | 'quickQueueDraftChanged'
  | 'quickQueueUnsupported'
  | 'quickQueueFailed'
  | 'agentsSummary'
  | 'agentsCount'
  | 'agentsDelegations'
  | 'agentsRoots'
  | 'agentsMostExpensive'
  | 'agentsChainTotal'
  | 'agentsNoData'
  | 'agentsEmptyHint'
  | 'agentsSubagent'
  | 'agentsRoot'

export const NS = 'usageBilling'

export const zh: Record<UsageBillingKey, string> = {
  ...peakZh,
  'title': '使用统计',
  'cost': '费用',
  'todayCost': '今日费用',
  'monthCost': '本月费用',
  'yearCost': '本年费用',
  'monthProjected': '本月预计',
  'monthProjectedHint': '本月已发生 + 近 7 天节奏 × 剩余天数',
  'liveTurn': '本轮',
  'liveSession': '会话',
  'liveSessionSub': '含子 {cost}',
  'calls': '调用',
  'cacheHitRate': '缓存命中率',
  'tokens': 'Token',
  'inputTokens': '输入',
  'outputTokens': '输出',
  'avgCost': '平均成本',
  'weekSpend': '近 7 天费用',
  'kpiOverview': '用量概况',
  'kpiRange': '统计范围',
  'avgRangeToday': '今日',
  'avgRange7d': '近7天',
  'avgRangeWeek': '本周',
  'avgRangeMonth': '本月',
  'avgRangeAll': '累计',
  'avgRangeCustom': '自定义',
  'customRangeStart': '开始日期',
  'customRangeEnd': '结束日期',
  'trend': '每日费用与调用趋势',
  'trend7d': '7 天',
  'trend30d': '30 天',
  'trendMetric': '趋势指标',
  'trendMetricCost': '费用',
  'trendMetricTokens': 'Token',
  'pricingSearch': '搜索模型 / 厂商',
  'bandPinHint': '点击固定到输入框',
  'trendEmpty': '暂无趋势数据',
  'trendTotal': '总计',
  'roundsUnit': '轮',
  'healthModelsLive': '{n} 模型可用',
  'healthVendorsDown': '{n} 厂商失效',
  'healthVendorsUnavailable': '{n} 厂商不可用',
  'budget': '本月预算',
  'budgetRemain': '剩余预算',
  'budgetAmount': '预算金额',
  'budgetSummary': '本月已用 {used} / {total}；达到 80% 时提醒，达到 100% 时红色脉冲警示',
  'sessions': '会话明细',
  'sessionTitle': '标题',
  'lastActive': '最后活跃',
  'sessionOverflow': '仅显示花费前 {limit} 个，共 {total} 个会话',
  'budgetTierBody': '本月花费 {cost} 已达预算 {budget} 的 {pct}%',
  'models': '模型数',
  'allTimeModels': '累计模型数',
  'providerBilling': '提供商计费与订阅',
  'channelUnknown': '未知路由',
  'directTag': '直连',
  'relayTag': '中转',
  'unknownTag': '未知',
  'costUnavailable': '费用不可确认',
  'costPartial': '部分费用不可确认',
  'brokenChannelTag': '通道端点无效',
  'brokenChannelHint': '请检查该通道的 baseURL，补全 http:// 或 https:// 和主机名。历史用量与已记录费用保留，钱包归属待确认。',
  'missingChannelHint': '当前配置中没有这条历史通道。已记录费用保留，可在通道设置中核对来源。',
  'unverifiedChannelHint': '暂时无法核实通道清单。已记录费用保留，请在提供商服务恢复后刷新。',
  'snapshotSourceIncompleteNotice': '快照中的部分通道明细损坏，已保留汇总金额。请刷新重试。',
  'retryChannelDetails': '重试加载通道明细',
  'retryUsageStats': '重试获取统计数据',
  'missingChannelTag': '当前配置中无此渠道',
  'unverifiedChannelTag': '通道清单不可用',
  'channelUsageTooltip': '{name} · {calls} 次调用 · {tokens} token · {cost}',
  'unknownChannelHint': '支出主体无法核实。已记录费用保留，缺少计价依据的用量单独标明。',
  'planCountUnit': '套餐',
  'actual': '实际',
  'pricing': '模型单价表',
  'input': '输入',
  'output': '输出',
  'cacheHit': '缓存命中',
  'peak': '高峰',
  'offPeak': '低谷',
  'flat': '全天统一',
  'band': '时段',
  'close': '关闭',
  'footer': '每 30s 自动轮询 · 仅统计本机 dsh 会话',
  'footerCredit': 'dsh-ui-usage-billing {version} · MIT',
  'lastUpdated': '数据更新于',
  'noData': '暂无计费数据',
  'todayRate': '今日汇率',
  'rateLive': '实时',
  'rateBuiltin': '内置',
  'pricingSyncedAt': '上次同步',
  'pricingSyncNow': '立即同步',
  'pricingSyncing': '同步中…',
  'promoBadge': '促',
  'promoUntil': '促销价至 {date}，之后自动恢复刊例价',
  'promoOpenEnded': '厂商未公布截止时间，当前按折扣计价；公告截止后自动恢复刊例价',
  'pricingTip': 'DeepSeek 现行刊例：V4.1 Flash 谷档 未命中 ¥1 / 缓存命中 ¥0.02 / 输出 ¥4；V4 Pro 谷档 未命中 ¥4.5 / 缓存命中 ¥0.15 / 输出 ¥13.5；峰价均为谷价 × 2。工作日 9-12 / 14-18 为高峰价，其余时段（含周末全天）为低谷价；费用按调用时刻计。',
  'pricingUnit': '单位：人民币 / 每百万 Token',
  'pricingNotes': '计价说明',
  'ubPeak': '峰',
  'ubOff': '谷',
  'ubStd': '标准',
  'peakBand': '峰谷分带',
  'pricingSource': '数据来源',
  'noteCache': '命中部分按缓存价计费，显著降低成本。',
  'noteBand': '高峰与空闲时段单价不同，空闲约半价。',
  'noteSource': '价格来自实时汇率 + 模型定价目录，未收录模型按 0 计并提示。',
  'balance': '余额',
  'recharge': '充值',
  'rechargeHint': '打开该厂商官方平台的充值页',
  'balanceUnconfigured': '未配置',
  'balanceUnauthorized': '密钥无效',
  'walletLogin': '登录钱包',
  'walletPlatform': 'API Key 钱包',
  'walletInvalid': '余额响应格式异常',
  'walletNoService': '宿主未提供登录服务',
  'walletNoMetadata': '缺少界面版本或区域信息',
  'walletSignedOut': '未登录',
  'balanceUnreachable': '查询失败',
  'uncatalogued': '未收录',
  'estimatedPricing': '估算价',
  'balanceDays': '约可撑 {days} 天',
  'balanceLowBody': '{name} 余额 {balance}，约可撑 {days} 天，请及时充值',
  'reconcileDrift': '系统监控到{provider}官方余额变动 {spent}，本面板记录 {today}，差额通常由其它工具或 API 的消耗所致',
  'reconcileDismiss': '知道了',
  'subscriptionNotConfigured': '未配置密钥',
  'subscriptionUnauthorized': '密钥无效',
  'subscriptionUnavailable': '查询失败',
  'subscriptionInvalid': '响应异常',
  'subscriptionRateLimited': '触发限流',
  'subscriptionSession': '本次',
  'subscriptionDaily': '今日',
  'subscriptionWeekly': '本周',
  'subscriptionMonthly': '本月',
  'subscriptionBilling': '计费周期',
  'subscriptionRemaining': '剩余 {pct}%',
  'subscriptionExhausted': '已用尽',
  'subscriptionReset': '{date} 重置',
  'subscriptionNoApi': '该厂商暂未提供用量查询接口',
  'floatWindow': '模型用量悬浮窗',
  'floatModeCombined': '综合',
  'floatModeSubscription': '订阅卡',
  'floatMode': '展示模式',
  'floatTargets': '订阅目标',
  'floatWindowHint': '综合速览按所选范围展示费用最高的按量模型和调用最多的订阅模型。订阅卡模式可逐张查看所选套餐的额度。',
  'floatPrimaryToday': '今日',
  'floatPrimaryWeek': '本周',
  'floatPrimaryMonth': '本月',

  'cardDisplay': '计费卡显示',
  'cardDisplayHint': '选择侧栏入口的占用方式，并切换主指标与统计范围；完全隐藏后可从宿主设置或 /usage 恢复。隐藏不会停止统计或提醒。',
  'displayPlacement': '显示位置',
  'displayPlacementFooter': '底侧边栏',
  'displayPlacementLeft': '左侧边栏',
  'displayPlacementBoth': '均显示',
  'displayPlacementHint': '左侧入口打开宿主主面板；底部入口仍打开独立弹窗。位置与完整卡片、紧凑图标、完全隐藏互不影响。',
  'displayPlacementFallback': '当前宿主没有左侧主面板所需的插槽，已保留底侧边栏入口；左侧选项在支持的宿主上可用。',
  'cardTone': '卡片配色',
  'cardNeutral': '中性',
  'cardBlue': '蓝色',
  'cardMode': '侧栏入口',
  'cardModeAuto': '自动（按空间）',
  'cardModeAutoHint': '按座位容量自动决定形态：放得下就显示完整卡片，同槽有其它入口或座位过窄时收为图标钮，点击仍可查看完整仪表盘。',
  'cardModeFull': '完整卡片（强制）',
  'cardModeFullHint': '始终显示完整卡片，不做空间判断；同槽有其它入口时会挤压它们（触发卡悬停提示会写明挤了几个），可随时切回「自动」。',
  'cardModeFullSqueezeHint': '当前为强制宽卡，已挤压同槽邻居 {count} 个，可切到「自动」',
  'cardModeCompact': '紧凑图标',
  'cardModeHidden': '完全隐藏',
  'cardModeHiddenHint': '恢复显示：打开宿主设置 → 用量与费用 → 完整卡片；也可通过 /usage 或「打开用量计费仪表盘」快捷键直接打开仪表盘后恢复。',
  'cardModeFallback': '当前宿主没有原生设置页或 /usage 入口，完全隐藏已降级为紧凑图标，避免仪表盘无法打开。',
  'nativeSettingsNav': '用量与费用',
  'nativeSettingsIntro': '管理侧栏计费入口的显示方式。修改即时生效，并与仪表盘内的设置同步。',
  'nativeSettingsHiddenHint': '侧栏入口当前已隐藏。选择「完整卡片」或「紧凑图标」即可恢复；隐藏期间也可用「打开用量计费仪表盘」快捷键直接打开面板（绑定在宿主设置 → 快捷键里修改）。统计与提醒一直保持运行。',
  'shortcutOpenDashboard': '打开用量计费仪表盘',
  'cardMetric': '主指标',
  'cardMetricMoney': '金额',
  'cardMetricTokens': 'Token',
  'cardSpan': '统计范围',
  'cardSpanDay': '日',
  'cardSpanWeek': '周',
  'cardSpanMonth': '月',
  'cardDeltaBadge': '今日环比徽章',
  'cardDeltaShow': '显示',
  'cardDeltaHide': '隐藏',
  'planEstimateTitle': '订阅套餐按量折算',
  'planEstimateHint': '按所选单价并列折算订阅用量，不影响实付、账单、环比与异常检测',
  'planEstimateEnable': '并列显示折算额',
  'planEstimateOn': '开启',
  'planEstimateOff': '关闭',
  'planEstimateBenchmark': '折算基准',
  'planBenchmarkOfficial': '原厂官方 API（默认）',
  'planBenchmarkOfficialShort': '官网价',
  'planBenchmarkOpencodeGo': 'OpenCode Go',
  'planBenchmarkOpencode': 'OpenCode 按量',
  'planBenchmarkOpencodeGoFull': 'OpenCode Go（订阅价目）',
  'planBenchmarkOpencodeFull': 'OpenCode 按量（API 价目）',
  'planBenchmarkOpencodeGoDesc': '按 OpenCode Go 套餐自己的按量价目折算——用 Go 套餐时选这个',
  'planBenchmarkOpencodeDesc': '按 OpenCode 按量 API 的价目折算，与 Go 订阅是两套价目',
  'planBenchmarkAlibabaCn': '阿里云百炼',
  'planEstimateChannels': '订阅通道',
  'planEstimateAllChannels': '全部',
  'planEstimateNoChannels': '暂无订阅用量',
  'planEstimateCompareToday': '今日四口径对比',
  'planNoPlanTodayHint': '所选通道今日暂无已识别的订阅用量；若套餐调用没被算进来，可在插件配置 subscriptionProviders 中确认路由名',
  'planEstimateFallbackHint': '未收录回退官网价：{models}',
  'planQuotaBadge': '含套餐折算',
  'planCardParen': '（折算 {plan}）',
  'planEquivParen': '（套餐折算 {plan}）',
  'planEquivShort': '套餐折算 {plan}',
  'planPeakOffShort': '峰 {peak} · 谷 {offPeak}',
  'planPopHeader': '折算 · {benchmark}',
  'planPopCashLine': '实付 {cash} · 折算 {plan}',
  'planBenchmarkFlatRate': '全天统一基准',
  'planBenchmarkUnavailable': '基准价暂不可用',
  'planBenchmarkUnavailableHint': '暂无该平台 models.dev 实时价；可点「费率 → 立即同步」或切官网价',
  'planBenchmarkSourceNote': '三方价取 models.dev（USD × 实时汇率），百炼通义用目录 CNY；无 cache_read 按输入 10% 估',
  'planCacheHitEstimatedHint': '含未声明 cache_read 模型（按输入 10% 估）',
  'planPrecisionSessionRatio': '含会话占比近似',
  'planPrecisionApprox': '含工作日占比近似',
  'planOfficialWindowNote': 'DeepSeek 峰谷',
  'planTrendLegend': '套餐折算（{benchmark}）',
  'planRoundLegend': '虚顶 = 套餐折算（{benchmark}，不进实付/异常）',
  'planShareTitle': '套餐折算峰谷（{benchmark}）',
  'planShareSavings': '这些峰时用量若挪到低谷，按官网价折算约少 {amount}',
  'floatNoTargets': '未指定订阅通道，请在设置中勾选要展示的订阅。',
  'floatNoTargetsHint': '暂无可选的订阅通道。',
  'subscriptionsStale': '订阅额度刷新失败，以下为缓存数据',
  'balanceStaleNotice': '余额未刷新，显示上次查询结果',
  'staleLedgerNotice': '{count} 个会话出自旧版算法存档（日志已删，费用按目录价重估），模型归属可能有误差',
  'staleSnapshotNotice': '当前显示上次统计结果，会话标题可能有延迟。点击刷新用量。',
  'updatingUsage': '更新中',
  'vsYesterday': '较昨日',
  'vsPreviousWeek': '较前 7 天',
  'yesterdayCost': '昨日费用',
  'sparkWeek': '小图为近 7 天',
  'noComparison': '暂无可比数据',
  'points': ' 个百分点',
  'tryAgain': '重试',
  'usageUnavailable': '暂时无法读取用量',
  'readingData': '正在读取数据…',
  'cachedData': '部分数据为缓存或暂不可用',
  'lastSuccess': '上次成功',
  'balanceUnavailable': '余额暂不可用',
  'subsUnavailable': '订阅额度暂不可用',
  'relayStale': '中转站额度刷新失败，显示上次结果',
  'relayUnavailable': '中转站额度暂不可用',
  'referenceRate': '参考汇率',
  'priceReadFailed': '无法更新费率，请检查连接后重试。已有费率会保留。',
  'syncBuiltin': '当前使用内置目录，未获取到实时费率',
  'syncDone': '费率已同步',
  'catalogUnavailable': '未能读取单价表，请点击上方「立即同步」',
  'noRateMatches': '没有匹配的模型，请调整搜索词',
  'scrollPrices': '横向滚动查看全部单价和时段',
  'displayOptions': '显示选项',
  'sessionSample': '只统计费用前 {count} 个会话，委派关系可能不完整',
  'costTop': '费用前 {count} 个',
  'sessionBasis': '会话明细和会话导出采用目录价，不含自定义单价重估',
  'allTimeTokens': '累计用量',
  'staleShort': '缓存',
  'tokenScope': '每日明细按所选日期，模型和总量为累计',
  'statsPartial': '部分会话未能读取',
  'statsLoadFailed': '统计数据读取失败，下方数字可能不完整',
  'unreadableNotice': '{count} 个会话的用量未完整计入（原始日志未动，不会丢失）',
  'unreadableNoLedgerNotice': '其中 {count} 个无历史存档，用量完全未计入',
  'unreadableFormatNotice': '其中 {count} 个因会话格式不受当前宿主支持：过新格式升级宿主后自动恢复，过旧格式（如 v0/v3）需先迁移',
  'tokenCacheWrite': '写入',
  'toolRank': '工具排行',
  'toolName': '工具',
  'userPrices': '自定义单价',
  'userPricesHint': '为未收录或变价模型填入实付单价：总览、日趋势、每轮费用与输入框旁的即时代费条（本轮 / 会话）按此重估，会话明细列表仍按内置目录价；模型可用下拉候选（目录键或模型 id）；来源留空=该模型默认价，填入中转站域名=仅该来源的同名模型用此价（协议可省）；低谷价三栏填后按峰/谷混合估算，留空=平档',
  'userPriceSave': '保存', 'priceSaved': '已保存',
  'userPriceEditIdentity': '编辑模型和来源',
  'priceFromConfig': '已配置', 'priceNotConfigured': '未配置', 'priceConfigUnknown': '配置状态待确认', 'priceFromHistory': '有调用记录',
  'priceSearchCount': 'DeepSeek 联网搜索 {searches}/{calls} 次',
  'priceSearchHint': 'DSH 的联网搜索也会记入模型历史。搜索日志没有 Token 用量，费用按请求次数估算。',
  'priceSearchRate': '当前设置为每次 ¥{rate}，历史估算按当时的设置。',
  'priceOptionsHint': '带通道或站点的选项按该来源判断配置状态。目录中的模型默认价按任一来源判断。来源留空时，单价适用于该模型没有单独设价的来源。',
  'priceCatalogToggle': '包含价格目录模型', 'pricePickerUsed': '选择已配置或已用模型', 'pricePickerEmpty': '暂无可选模型，可手动添加',
  'pricePicker': '选择已配置、已用或目录模型', 'priceModelsPartial': '部分模型配置读取失败，将自动重试。', 'priceModelsPending': '正在读取模型配置…',
  'priceMissingScopeHint': '这条历史记录没有站点地址，无法单独补价。模型通用价会影响其他来源。', 'priceEditModelWide': '编辑此模型的通用价',
  'priceSourceNoSite': '无站点地址',
  'priceModelDefault': '模型默认价', 'priceIncomplete': '此行未保存。请填写模型和非负单价（免费填 0，低谷价可整组留空），并检查模型与来源是否重复。', 'priceUnpriced': '目录无价',
  'userPriceModel': '模型',
  'userPriceSource': '来源（中转站域名）',
  'userPriceSourceHint': '留空=默认价，或 https://api.中转站.com',
  'userPriceOffPeak': '低谷价',
  'userPriceNormal': '标准价',
  'userPriceCurrency': '币种',
  'userPriceAdd': '新增',
  'userPriceRemoveSelected': '删除所选',
  'userPriceSelect': '选择此行',
  'sessionStaleBadge': '旧版统计',
  'sessionUntitled': '未命名会话',
  'sessionSubCost': '含子智能体 {cost}',
  'sessionSubCalls': '含子智能体 {calls} 次调用',
  'sessionSubRow': '子智能体',
  'heatmapLess': '少',
  'heatmapMore': '多',
  'currency': '币种',
  'currencyCny': '人民币',
  'currencyUsd': '美元',
  'currencyEur': '欧元',
  'language': '界面语言',
  'heatmap': '用量热力图',
  'rounds': '每轮费用',
  'roundsHint': '最近 {count} 轮 · 柱顶为金额 · 底色为峰谷时段',
  'anomaly': '成本突增',
  'model': '模型',
  'thModel': '模型名称',
  'thInputMiss': '输入缓存未命中',
  'thInputHit': '输入缓存命中',
  'costAbbr': '费用',
  'tabOverview': '概览',
  'tabTrends': '趋势',
  'tabProviders': '账单',
  'tabPricing': '费率',
  'tabSettings': '设置',
  'budgetHint': '设置月度上限，用于本月预计与超支分段提醒',
  'peakAlertHint': '在切档前弹窗提醒，可选同步系统通知',
  'peakAlertDescPeak': '即将进入高峰时段，价格将上调，请提前安排长任务',
  'peakAlertDescOff': '即将进入平价时段，价格减半，适合运行大批量任务',
  'peakAlertDescPeakZhipu': '即将进入高峰时段（工作日 14:00–18:00），Coding Plan 额度将按基础积分全额抵扣',
  'peakAlertDescOffZhipu': '即将进入非高峰时段，Coding Plan 额度按基础积分 5 折抵扣',
  'peakAlertQueuePeak': '{count} 个排队任务将等待下一低谷；已开始任务继续执行',
  'peakAlertQueueOff': '{count} 个排队任务将按顺序启动',
  'export': '导出',
  'exportCsvDay': '按日 CSV',
  'exportCsvSession': '按会话 CSV',
  'exportJson': '全量 JSON',
  'peakShare': '峰谷时段占比',
  'peakSharePerCall': '按调用时刻精确判档',
  'offPeakSavings': '挪谷可省约 {amount}',
  'perfMax': '最大 TTFT',
  'weekCost': '本周消耗金额',
  'roleCost': '费用构成',
  'roleUser': '用户输入',
  'roleAssistant': '助手输出',
  'roleTool': '工具结果',
  'roleHint': '估算：输出按实测计价，输入按消息长度摊分',
  'tierPeak': '峰时',
  'tierOff': '平价',
  'tierToPeak': '后转峰时',
  'tierToOff': '后转平价',
  'tierAlertEnterPeak': '{minutes} 分钟后进入峰时（DeepSeek 高峰价 ×2），不急的调用可稍等',
  'tierAlertEnterOff': '{minutes} 分钟后进入平价（价格减半）',
  'tierAlertEnterPeakZhipu': '{minutes} 分钟后进入智谱高峰时段，Coding Plan 额度将全额抵扣',
  'tierAlertEnterOffZhipu': '{minutes} 分钟后进入智谱非高峰时段，额度按基础积分 5 折抵扣',
  'peakAlertTitlePeak': '即将进入高峰价',
  'peakAlertTitleOff': '即将进入平价',
  'peakAlert': '峰谷切换提醒',
  'peakAlertLeadMin': '提前量（分钟）',
  'peakAlertPos': '位置',
  'peakAlertMode': '提醒模式',
  'peakAlertPosCorner': '右下角',
  'peakAlertPosCenter': '屏幕居中',
  'peakAlertModePeak': '仅进入峰时',
  'peakAlertModeOff': '仅进入平价',
  'peakAlertModeBoth': '峰与谷都提醒',
  'peakAlertWebNotify': '同时发系统通知',
  'peakAlertPreview': '预览提醒',
  'balanceAlert': '余额不足提醒',
  'balanceAlertHint': '任一通道余额低于阈值时发系统通知，每天最多一次（跨过零点后当天再提醒一次）。这里只管系统通知：关掉后，各通道的余额与可用天数照常显示在「账单」里',
  'balanceAlertOnDesc': '已开启：余额低于阈值时每天提醒一次。',
  'balanceAlertOffDesc': '已关闭系统通知。余额与可用天数照常显示在「账单」里；重新打开后，若当天还没提醒过且余额仍不足，会立即提醒一次。',
  'balanceAlertThreshold': '当前阈值 {amount}（由插件配置 lowBalanceThreshold 设定）',
  'sessionCleanupSetting': '会话清理',
  'sessionCleanupSettingHint': '在「账单 → 会话明细」里移除的会话会记入清理名单。默认只隐藏明细行，总览、日趋势与模型用量照常计入；打开开关后，被清理会话的费用和 token 会从这些总额里扣除，数字可能与官方账单不一致（官方计费不受影响）。',
  'sessionCleanupDeductToggle': '清理的会话从总额扣除',
  'sessionCleanupDeductOn': '已开启：被清理会话的费用和 token 不再计入总览、日趋势与模型用量，数字可能与官方账单不一致。',
  'sessionCleanupDeductOff': '已关闭：清理只隐藏「会话明细」里的行，总览与日趋势照常计入（与官方账单一致）。',
  'sessionCleanupRestore': '恢复已清理',
  'sessionCleanupCount': '已清理 {count} 个会话',
  'sessionRemove': '移除',
  'sessionRemoveHint': '从会话明细中移除（可在 设置 → 高级 → 会话清理 恢复）',
  'sessionClearList': '清空列表',
  'sessionClearListHint': '移除当前全部会话明细行（可在 设置 → 高级 → 会话清理 恢复）',
  'sessionCleanupFailed': '会话清理失败，请重试',
  'sessionCleanupLoadFailed': '读取清理状态失败：会话清理接口不可用，移除按钮可能无法使用。',
  'planTypeCode': '订阅制',
  'planTypeToken': '按量',
  'subscriptionFeePerMonth': '{amount}/月',
  'triggerToday': '今日消耗金额',
  'triggerMonth': '当月消耗金额',
  'triggerMonthTokens': '当月消耗 Token',
  'triggerTodayTokens': '今日消耗 Token',
  'triggerWeekTokens': '本周消耗 Token',
  'subscriptionTag': '订阅',
  'cellEstimateHint': '本行无按量扣费记录（订阅通道不逐次计费），金额按目录价估算',
  'free': '免费',
  'perfSamples': '样本',
  'perfTtft': '首字延时',
  'perfP50': 'P50',
  'perfP90': 'P90',
  'perfTps': '生成速度',
  'perfLatency': '总延迟',
  'perfEstimated': '估算样本',
  'perfEmpty': '暂无性能数据',
  'perfTpsUnit': 'tok/s',
  'perfTitle': '性能',
  'perfHint': '按模型与按小时聚合；估算样本为工具续写步骤',
  'perfAll': '全选',
  'perfChartEmpty': '未选择模型或该指标暂无数据',
  'heatmapYear': '年',
  'heatmapHalf': '半年',
  'heatmapMonth': '月',
  'metricCost': '费用',
  'metricTokens': 'Token',
  'heatmapTotal': '累计',
  'activeDays': '活跃天数',
  'streakDays': '连续使用',
  'subscriptionAutoDetect': '自动识别',
  'pluginAuthor': '作者',
  'pluginRepository': '仓库',
  'pluginNpm': 'npm',
  'pluginLicense': '许可证',
  'tabToken': '用量',
  'tokenExport': '导出 Token',
  'tokenExportCsv': '按日 Token CSV',
  'tokenReasoningShare': '思考占比',
  'tokenReasoningShort': '思考',
  'tokenIo': '输入/输出比',
  'tokenPeak': '峰值日',
  'tokenDaily': '每日 Token',
  'tokenByModel': '模型 Token',
  'tokenMiss': '输入（缓存未命中）',
  'tokenHit': '输入（缓存命中）',
  'tokenOutput': '输出',
  'densityLabel': '显示密度',
  'densityHint': '紧凑减小行高与留白，舒适加大；切换即时生效',
  'densityCompact': '紧凑',
  'densityDefault': '默认',
  'densityComfortable': '舒适',
  'motionLabel': '动效强度',
  'motionHint': '关闭后所有入场与数据更新动画静止，保留基础交互反馈',
  'motionOff': '关闭',
  'motionSubtle': '克制',
  'motionRich': '丰富',
  'settingsNavDisplayPref': '偏好',
  'settingsNavBudget': '预算',
  'settingsNavAlert': '提醒',
  'settingsNavDisplay': '显示',
  'settingsNavAdvanced': '高级',
  'settingsNavAbout': '关于',
  'settingsSearchPlaceholder': '搜索设置…（如：预算、峰谷、单价）',
  'settingsSearchEmpty': '没有匹配「{query}」的设置项',
  'sessionsViewAll': '查看全部 {count} 个会话',
  'sessionsViewTop': '查看花费前 {count} 个会话',
  'sessionViewerSearch': '搜索会话…（标题 / 项目 / id）',
  'modelBudgetTitle': '按模型预算',
  'modelBudgetHint': '为单个模型设本月上限（人民币元）；跨 80% / 100% 各提醒一次，留空 = 不限。',
  'modelBudgetBody': '「{model}」本月已 {cost}（预算 {budget} 的 {pct}%）',
  'modelBudgetPlaceholder': '上限',
  'moreWorksTitle': '更多作品',
  'adEngramName': 'DSH Engram · 记忆宫殿',
  'adEngramDesc': '跨会话长期记忆：记忆图谱 · 混合检索 · 知识飞轮',
  'adRainbowName': 'RainbowSpeak · 虹语',
  'adRainbowDesc': '聊天输入框的彩虹流光边框，持续流动的渐变光环',
  'kpiDescCacheHit': '缓存命中 token ÷ 总输入 token。命中率越高，输入费用越低（缓存读单价约为未命中的 1/10）。',
  'kpiDescTokens': '总处理 token = 输入 + 输出。缓存读/写已含在输入内，不重复计数（issue #85 口径）。',
  'kpiDescAvgCost': '统计范围内总费用 ÷ 总调用次数，单次调用的平均开销。',
  'kpiDescCalls': '统计范围内的 LLM 调用次数（联网搜索估算不含在内）。',
  'kpiDescReasoning': '思考（reasoning）token ÷ 输出 token。推理模型的思考部分已计费、含在输出内。',
  'kpiDescIo': '输入 token ÷ 输出 token。比值高通常意味着长上下文 / 多轮复用。',
  'kpiDescPeak': '统计范围内单日处理 token（输入+输出）最多的一天。',
  'healthDotLive': '厂商在线',
  'healthDotFailed': '厂商探活失败',
  'healthDotUnknown': '厂商状态未知',
  'settingsSectionDisplay': '显示偏好',
  'emptyHint': '运行第一次对话后，这里会自动出现按厂商的用量与费用明细',
  'tokenViewStructure': '按结构',
  'tokenViewModel': '按模型',
  'tokenHitShort': '命中',
  'tokenMissShort': '未命中',
  'tokenTotal': '总 Token',
  'tokenShare': '占比',
  'usageStatsTool': '注入用量查询',
  'usageStatsToolHint': '让模型可在对话中查询用量/费用；会占用模型每次请求的上下文，coding 场景建议关闭（切换即时生效）',
  'balanceGranted': '赠金余额',
  'balanceTopped': '充值余额',
  'balanceDaily': '日均消耗',
  'balanceDaysLong': '约可撑',
  'balanceDaysUnit': '天',
  'popTodayModel': '主力消耗模型余额',
  'popTitle': '用量速览',
  'popNoConsumption': '暂无消耗',
  'popBalanceUnavailable': '余额不可确认',
  'popQuotaUnavailable': '额度不可确认',
  'popMultipleSources': '多个通道',
  'popSourceUnknown': '来源不可确认',
  'popPartialSource': '部分用量来源不明',
  'popUnknownUnit': '单位未提供',
  'popDirectLead': '按量',
  'popSubLead': '订阅',
  'sourceEstimate': '部分用量按唯一来源价估算（实际来源未知）',
  'unpricedHint': '{count} 个模型仍有未定价用量，未覆盖部分沿用原账单费用：{models}',
  'channelVisibility': '通道可见性',
  'channelVisibilityHint': '隐藏的通道不参与统计口径：账单分组、概览数字、趋势与用量随之联动。会话 / 工具 / 角色等没有通道维度的指标仍为全量。',
  'channelVisibilityShowAll': '全部显示',
  'channelVisibilityHidden': '已隐藏 {count} 个通道，统计口径已排除其用量',
  'channelVisibilityEmpty': '暂无通道数据',
  'unpricedMore': '等 {count} 个',
  'unpricedFix': '去补价',
  'searchEstimateHint': '含 {count} 次联网搜索请求的估算费用（每次约 {each}；日志无用量事件，按次估算，可在配置 searchCallEstimateCny 调整或关闭）',
  'siteListDisplay': '中转站列表',
  'siteListDisplayHint': '隐藏「未识别」占位条目与「未知路由」分组，净化列表',
  'liveCostBar': '平价消耗胶囊',
  'liveCostBarHint': '输入框旁的即时代费条，悬浮可看详情',
  'liveCostBarPosition': '位置',
  'liveCostBarPosBelow': '输入框下方',
  'liveCostBarPosAbove': '输入框上方',
  'liveCostBarPosToolbar': '输入框内部',
  'exportCsvSite': '按站点 CSV',
  'panelRelayQuota': '中转站额度',
  'relayBalance': '余额',
  'relayNoQuota': '未读出额度',
  'relayWindowUsed': '已用',
  'relayKindNewApi': 'New API',
  'relayKindSub2Api': 'Sub2API',
  'relayKindUnknown': '未识别',
  'relayExclusionsTitle': '不探测余额的站点',
  'relayExclusionsHint': '只读清单。排除项写在插件配置 relayQuotaExclusions 里（路由名或 origin，精确匹配，不支持通配与前缀）。这里列出每条命中的路由数；命中的路由不发起额度探测，也不在账单里占位。',
  'relayExclusionMatches': '匹配 {count} 条路由',
  'relayExclusionNoMatch': '未命中任何路由',
  'relayExclusionRedacted': '（无法识别或不安全的条目）',
  'relayExclusionUnmatchedHint': '{count} 条排除项没有命中任何路由。请核对路由名，或填协议 + 主机 + 端口形式的 origin。',
  'expandAll': '全部展开',
  'collapseAll': '全部收起',
  'todayOnly': '仅看今日',
  'todayNoConsumption': '今日暂无消耗',
  'commandUsageLabel': '打开计费仪表盘',
  'commandUsageDescription': '查看今日/本月费用、用量明细与费率',
  'sessionOpen': '打开会话',
  'sessionOpenFailed': '无法打开该会话（可能已被删除或不在当前会话列表）',
  'sessionOpenUnavailable': '当前宿主不支持会话跳转',
  'tabAgents': '智能体',
  'agentsSummary': '智能体网络',
  'agentsCount': '智能体',
  'agentsDelegations': '委派',
  'agentsRoots': '对话',
  'agentsMostExpensive': '最贵的一支',
  'agentsChainTotal': '链合计',
  'agentsNoData': '暂无子智能体委派记录',
  'agentsEmptyHint': '对话委派任务后，这里会显示委派关系、调用次数和整条委派链的费用。',
  'agentsSubagent': '子智能体',
  'agentsRoot': '对话',
  'tabQueue': '队列',
  'queueSubtitle': '非紧急任务只在所选通道的低谷启动，按入队顺序串行执行',
  'queueUntilPeak': '距高峰',
  'queueUntilOffPeak': '距低谷',
  'queueSavingCash': '低谷省现金',
  'queueSavingQuota': '低谷省额度',
  'queueSavingSchedule': '按你配置的时段排程',
  'queueUnsupportedTitle': '当前宿主不支持任务队列',
  'queueUnsupportedBody': '任务队列需要新版宿主的会话创建、Prompt 提交与结果订阅能力。当前宿主会保持只读降级；用量、费用和峰谷提醒不受影响，也不会创建只排队却无法执行的任务。',
  'queueSafety': '安全边界：任务开始后即使进入高峰也会继续，不会强行暂停；失败或结果无法确认时不自动重试。',
  'queueSafetyIsolated': '当前模式：每个任务在独立会话执行，并按宿主现有权限使用工具。',
  'queueSafetyReuse': '当前模式：任务优先在入队时的来源会话内继续（保留上下文与工作区分组），来源会话不可用时改为新建会话；按宿主现有权限使用工具。',
  'queueReusePlanned': '计划在会话 {session} 继续（来源会话不可用时改为新建）',
  'queueReuseDone': '在会话 {session} 继续',
  'queueFallbackReason': '已改为新建会话：{reason}',
  'queueReuseModelNote': '沿用来源会话当前模型',
  'queueWorkspace': '工作区',
  'queueModel': '峰谷模型',
  'queueNoOptions': '队列当前无法配置：请确认宿主已登记工作区，并已提供带峰谷价的模型。',
  'queueNoWorkspace': '未发现宿主登记的工作区：低谷队列要在工作区下创建会话。请在宿主里打开一个项目目录，让它进入工作区列表。',
  'queueWorkspaceUnresolved': '宿主已经登记了工作区，但插件读不到它们的目录：这个宿主版本给工作区目录的方式可能尚未适配。请先把插件更新到最新版本；已是最新仍这样，请到插件仓库提交 issue，并附上宿主版本与插件版本。',
  'queueNoOfficialRoute': '未检测到可用的峰谷通道：既没有宿主内置的 DeepSeek 官方按量通道（deepseek-official），也没有带峰谷倍率的订阅通道。请在宿主「模型设置」里配置 DeepSeek 官方 API Key 通道，或配置一个带峰谷倍率的订阅通道后重试；中转站不提供峰谷价，不适用低谷队列。',
  'queueNoOfficialModel': '宿主已提供 DeepSeek 官方通道，但其中没有带官方峰谷价的模型，低谷队列因此没有候选。请在宿主模型设置里确认该通道暴露了哪些模型。',
  'queueNoScheduledModel': '检测到订阅通道，但其中的模型都没有峰谷价（订阅通道的低谷需要模型目录里有分时倍率），因此没有候选。请在该通道的模型清单里确认暴露了哪些模型。',
  'queuePromptLabel': '任务 Prompt',
  'queuePromptPlaceholder': '描述一个非紧急、可无人值守完成的任务。入队即授权宿主在下一低谷执行。',
  'queuePrivacy': '队列文件仅当前用户可读；执行后 Prompt 也会进入宿主会话日志（复用来源会话时进入那个会话）。请勿填入密码或密钥。',
  'queueEnqueue': '加入低谷队列',
  'queueImport': '导入 JSON',
  'queueImportHint': 'JSON 数组项可为 Prompt 字符串或 { prompt, cwd?, provider?, model? }；缺省沿用当前工作区与模型，整批校验后一次入队。',
  'queueImported': '已导入 {count} 个任务',
  'queueImportFormat': '导入文件须为非空 JSON 数组，每项是 Prompt 字符串或任务对象',
  'queueImportTooLarge': '导入文件超过 10 MiB，未读取或写入任何任务',
  'queueActive': '任务与历史',
  'queueClearFinished': '清除已结束',
  'queueEmpty': '队列是空的。加入一个非紧急任务，下一低谷自动开始。',
  'queueLoading': '正在读取队列…',
  'queueOpenSession': '查看会话',
  'queueRemoveQueued': '移出队列',
  'queueRemoveHistory': '删除记录',
  'queueStatusQueued': '等待低谷',
  'queueStatusStarting': '正在启动',
  'queueStatusRunning': '执行中',
  'queueStatusCompleted': '已完成',
  'queueStatusFailed': '需核对',
  'quickQueueToggle': '低谷队列',
  'quickQueueEntry': '低谷队列入口',
  'quickQueueEntryHint': '在输入框旁显示低谷队列按钮与入队控件',
  'quickQueueReuseEntry': '任务在来源会话继续',
  'quickQueueReuseEntryHint': '开启后，从会话入队的任务到点时优先在该会话内继续（保留上下文与工作区分组）；来源会话已删除、正在使用或已归档时改为新建会话，并在卡片上注明原因。默认关闭。',
  'quickQueueEnqueue': '入队',
  'quickQueueEnqueueing': '入队中…',
  'quickQueueWaiting': '{count} 个等待任务',
  // 快捷入队这组提示一律说「输入框 / 输入内容」，不说「草稿 / 清稿」（issue #154）：
  // 输入框里是随时可点发送的正文，用户不会把它当草稿；「清稿」也不是输入框场景的说法。
  // 英文保留 draft——那是英语里输入框内容的标准叫法。
  'quickQueueClear': '入队后清空输入框',
  'quickQueueEnqueued': '已加入低谷队列，将按队列规则调度',
  'quickQueueEmpty': '输入框为空，请先输入任务',
  'quickQueueBusy': '输入框内容正在提交，请稍后再入队',
  'quickQueueAttachments': '输入内容含附件或引用，暂不支持入队，请改用纯文本',
  'quickQueueContext': '无法读取当前工作区或模型，请在新版宿主中重试',
  'quickQueueModelNotEligible': '当前会话模型 {model} 不是峰谷模型（中转通道没有峰谷价；订阅通道需要模型目录里有分时倍率），无法入队。请切换到候选模型后再入队：{candidates}',
  'quickQueueWorkspaceUnknown': '当前会话目录不在宿主的工作区列表里，低谷队列无法在这里创建任务。请在宿主里打开该目录对应的项目，或换一个已登记的工作区。',
  'quickQueueDraftChanged': '已入队；输入内容已变化，未清空',
  'quickQueueUnsupported': '当前宿主不支持从输入框入队，请升级宿主',
  'quickQueueFailed': '入队失败：{message}',
}

export const en: Record<UsageBillingKey, string> = {
  ...peakEn,
  'title': 'Usage',
  'cost': 'Cost',
  'todayCost': 'Today',
  'monthCost': 'This month',
  'yearCost': 'This year',
  'monthProjected': 'Projected',
  'monthProjectedHint': 'Month-to-date + last-7-day pace × days left',
  'liveTurn': 'Turn',
  'liveSession': 'Session',
  'liveSessionSub': 'incl. sub {cost}',
  'calls': 'Calls',
  'cacheHitRate': 'Cache Hit',
  'tokens': 'Tokens',
  'inputTokens': 'Input',
  'outputTokens': 'Output',
  'avgCost': 'Avg cost',
  'weekSpend': '7-day cost',
  'kpiOverview': 'Usage summary',
  'kpiRange': 'Range',
  'avgRangeToday': 'Today',
  'avgRange7d': '7d',
  'avgRangeWeek': 'Week',
  'avgRangeMonth': 'Month',
  'avgRangeAll': 'All',
  'avgRangeCustom': 'Custom',
  'customRangeStart': 'Start date',
  'customRangeEnd': 'End date',
  'trend': 'Daily cost & calls',
  'trend7d': '7D',
  'trend30d': '30D',
  'trendMetric': 'Trend metric',
  'trendMetricCost': 'Cost',
  'trendMetricTokens': 'Tokens',
  'pricingSearch': 'Search model or vendor',
  'bandPinHint': 'click to pin to the composer',
  'trendEmpty': 'No trend data yet',
  'trendTotal': 'Total',
  'roundsUnit': 'turns',
  'healthModelsLive': '{n} models live',
  'healthVendorsDown': '{n} vendors down',
  'healthVendorsUnavailable': '{n} vendors unavailable',
  'budget': 'Monthly budget',
  'budgetRemain': 'Remaining',
  'budgetAmount': 'Budget amount',
  'budgetSummary': 'Used {used} / {total} this month; warn at 80%, pulse red at 100%',
  'sessions': 'Sessions',
  'sessionTitle': 'Title',
  'lastActive': 'Last active',
  'sessionOverflow': 'Top {limit} of {total} sessions by cost',
  'budgetTierBody': 'This month {cost} reached {pct}% of the budget {budget}',
  'models': 'Models',
  'allTimeModels': 'All-time models',
  'providerBilling': 'Provider billing & subscriptions',
  'channelUnknown': 'Unknown routes',
  'directTag': 'Direct',
  'relayTag': 'Relay',
  'unknownTag': 'Unknown',
  'costUnavailable': 'Cost unavailable',
  'costPartial': 'Some costs unavailable',
  'brokenChannelTag': 'Invalid channel endpoint',
  'brokenChannelHint': 'Check the channel baseURL for an http:// or https:// scheme and host. Historical usage and recorded costs are retained. Wallet ownership is unconfirmed.',
  'missingChannelHint': 'This historical channel is absent from the current configuration. Its recorded costs are retained. Check your provider settings to verify the source.',
  'unverifiedChannelHint': 'The channel inventory could not be verified. Recorded costs are retained. Refresh once the provider service is available.',
  'snapshotSourceIncompleteNotice': 'Some channel details in this snapshot are damaged. Totals are retained. Refresh to retry.',
  'retryChannelDetails': 'Retry loading channel details',
  'retryUsageStats': 'Retry loading usage statistics',
  'missingChannelTag': 'Channel absent from current configuration',
  'unverifiedChannelTag': 'Channel registry unavailable',
  'channelUsageTooltip': '{name} · {calls} calls · {tokens} tokens · {cost}',
  'unknownChannelHint': 'The payer cannot be verified. Recorded charges are retained and usage without pricing evidence is marked.',
  'planCountUnit': 'plan(s)',
  'actual': 'Actual',
  'pricing': 'Model pricing',
  'input': 'Input',
  'output': 'Output',
  'cacheHit': 'Cache hit',
  'peak': 'Peak',
  'offPeak': 'Off-peak',
  'flat': 'Flat',
  'band': 'Band',
  'close': 'Close',
  'footer': 'Polls every 30s · local dsh sessions only',
  'footerCredit': 'dsh-ui-usage-billing {version} · MIT',
  'lastUpdated': 'Updated',
  'noData': 'No billing data yet',
  'todayRate': 'Today rate',
  'rateLive': 'Live',
  'rateBuiltin': 'Built-in',
  'pricingSyncedAt': 'Synced',
  'pricingSyncNow': 'Sync now',
  'pricingSyncing': 'Syncing…',
  'promoBadge': 'Promo',
  'promoUntil': 'Promo price until {date}, then list price resumes automatically',
  'promoOpenEnded': 'End date not announced; billed at the discounted rate until further notice, then list price resumes',
  'pricingTip': 'DeepSeek list rates: V4.1 Flash off-peak ¥1 miss / ¥0.02 cache-hit / ¥4 output; V4 Pro off-peak ¥4.5 miss / ¥0.15 cache-hit / ¥13.5 output; peak = 2× off-peak. Weekday 9-12 / 14-18 bills at peak, all other times (weekends included) at off-peak; billed at call time.',
  'pricingUnit': 'Unit: CNY / per 1M tokens',
  'pricingNotes': 'Pricing notes',
  'ubPeak': 'Peak',
  'ubOff': 'Off',
  'ubStd': 'Std',
  'peakBand': 'Peak/off-peak band',
  'pricingSource': 'Data source',
  'noteCache': 'Cache hits are billed at the cache rate, cutting cost.',
  'noteBand': 'Peak and off-peak prices differ; off-peak is roughly half price.',
  'noteSource': 'Prices come from the live rate + model catalog; unlisted models count as 0 and are flagged.',
  'balance': 'Balance',
  'recharge': 'Top up',
  'rechargeHint': 'Open the vendor\'s official top-up page',
  'balanceUnconfigured': 'Not set',
  'balanceUnauthorized': 'Bad key',
  'walletLogin': 'Sign-in wallet',
  'walletPlatform': 'API key wallet',
  'walletInvalid': 'Invalid balance response',
  'walletNoService': 'Account service unavailable',
  'walletNoMetadata': 'Client metadata unavailable',
  'walletSignedOut': 'Signed out',
  'balanceUnreachable': 'Unavailable',
  'uncatalogued': 'Not catalogued',
  'estimatedPricing': 'Estimated',
  'balanceDays': '~{days} days left',
  'balanceLowBody': '{name} balance {balance}, ~{days} days left, please top up',
  'reconcileDrift': 'Detected {provider} official balance moved {spent}, this panel recorded {today}; the gap usually comes from other tools or APIs consuming too',
  'reconcileDismiss': 'Got it',
  'subscriptionNotConfigured': 'Key not set',
  'subscriptionUnauthorized': 'Bad key',
  'subscriptionUnavailable': 'Unavailable',
  'subscriptionInvalid': 'Bad response',
  'subscriptionRateLimited': 'Rate limited',
  'subscriptionSession': 'Current',
  'subscriptionDaily': 'Today',
  'subscriptionWeekly': 'Weekly',
  'subscriptionMonthly': 'Monthly',
  'subscriptionBilling': 'Billing',
  'subscriptionRemaining': '{pct}% left',
  'subscriptionExhausted': 'Exhausted',
  'subscriptionReset': 'Resets {date}',
  'subscriptionNoApi': 'Provider does not offer a usage API',
  'floatWindow': 'Model usage popover',
  'floatModeCombined': 'Combined',
  'floatModeSubscription': 'Subscription card',
  'floatMode': 'Display mode',
  'floatTargets': 'Targets',
  'floatWindowHint': 'Combined shows the highest-cost metered model and the most-used subscription model for the selected period. Subscription cards show one selected plan’s quota at a time.',
  'floatPrimaryToday': 'Today',
  'floatPrimaryWeek': 'Week',
  'floatPrimaryMonth': 'Month',

  'cardDisplay': 'Billing card',
  'cardDisplayHint': 'Choose how much space the sidebar entry uses, then set its metric and range. Restore a hidden entry from native Settings or /usage. Tracking and alerts stay active.',
  'displayPlacement': 'Display location',
  'displayPlacementFooter': 'Bottom sidebar',
  'displayPlacementLeft': 'Left sidebar',
  'displayPlacementBoth': 'Show in both',
  'displayPlacementHint': 'The left entry opens the host main panel; the bottom entry opens the standalone modal. Location is independent of full card, compact icon, and hidden modes.',
  'displayPlacementFallback': 'This host lacks the slots required by the left main panel, so the bottom sidebar entry remains available. Left-side options are enabled on supported hosts.',
  'cardTone': 'Card color',
  'cardNeutral': 'Neutral',
  'cardBlue': 'Blue',
  'cardMode': 'Sidebar entry',
  'cardModeAuto': 'Auto (fit to space)',
  'cardModeAutoHint': 'Picks the form by seat capacity: shows the full card when it fits, and collapses to an icon button when other occupants share the slot or the seat is too narrow; click still opens the complete dashboard.',
  'cardModeFull': 'Full card (forced)',
  'cardModeFullHint': 'Always shows the full card with no space check; it will squeeze the other occupants of the same slot (the trigger tooltip says how many). Switch back to Auto at any time.',
  'cardModeFullSqueezeHint': 'Forced full card: squeezing {count} occupant(s) in the same slot — switch to Auto.',
  'cardModeCompact': 'Compact icon',
  'cardModeHidden': 'Hidden',
  'cardModeHiddenHint': 'Restore: open native Settings → Usage & billing → Full card, or open the dashboard with /usage or the Open usage billing dashboard shortcut and return to Settings.',
  'cardModeFallback': 'This host has neither native Settings nor /usage, so Hidden falls back to the compact icon to keep the dashboard reachable.',
  'nativeSettingsNav': 'Usage & billing',
  'nativeSettingsIntro': 'Choose how the sidebar billing entry appears. Changes apply immediately and stay in sync with the dashboard settings.',
  'nativeSettingsHiddenHint': 'The sidebar entry is hidden. Choose Full card or Compact icon to restore it; while hidden you can still open the dashboard with the Open usage billing dashboard shortcut (rebind it in native Settings → Shortcuts). Tracking and alerts remain active.',
  'shortcutOpenDashboard': 'Open usage billing dashboard',
  'cardMetric': 'Main metric',
  'cardMetricMoney': 'Cost',
  'cardMetricTokens': 'Tokens',
  'cardSpan': 'Range',
  'cardSpanDay': 'Day',
  'cardSpanWeek': 'Week',
  'cardSpanMonth': 'Month',
  'cardDeltaBadge': 'Day-over-day badge',
  'cardDeltaShow': 'Show',
  'cardDeltaHide': 'Hide',
  'planEstimateTitle': 'Subscription benchmark',
  'planEstimateHint': 'Parallel PAYG benchmark for plan calls; real spend, Bills, deltas and spikes unchanged',
  'planEstimateEnable': 'Show benchmark',
  'planEstimateOn': 'On',
  'planEstimateOff': 'Off',
  'planEstimateBenchmark': 'Benchmark',
  'planBenchmarkOfficial': 'Official API (default)',
  'planBenchmarkOfficialShort': 'Official',
  'planBenchmarkOpencodeGo': 'OpenCode Go',
  'planBenchmarkOpencode': 'OpenCode PAYG',
  'planBenchmarkOpencodeGoFull': 'OpenCode Go (plan rates)',
  'planBenchmarkOpencodeFull': 'OpenCode PAYG (API rates)',
  'planBenchmarkOpencodeGoDesc': 'Price usage at the Go plan’s own per-token rates — pick this if you use the Go plan',
  'planBenchmarkOpencodeDesc': 'Price usage at the OpenCode pay-as-you-go API rates — a different price list from the Go plan',
  'planBenchmarkAlibabaCn': 'Alibaba Bailian',
  'planEstimateChannels': 'Plan channels',
  'planEstimateAllChannels': 'All',
  'planEstimateNoChannels': 'No plan usage yet',
  'planEstimateCompareToday': 'Today 4-way benchmark',
  'planNoPlanTodayHint': 'No recognized subscription usage today on the selected channels; if your plan calls are missing, check the route names in the plugin config subscriptionProviders',
  'planEstimateFallbackHint': 'Unlisted fallback to Official: {models}',
  'planQuotaBadge': 'Incl. plan est.',
  'planCardParen': ' (est. {plan})',
  'planEquivParen': ' (plan est. {plan})',
  'planEquivShort': 'Plan est. {plan}',
  'planPeakOffShort': 'Peak {peak} · Off {offPeak}',
  'planPopHeader': 'Plan · {benchmark}',
  'planPopCashLine': 'Billed {cash} · Est. {plan}',
  'planBenchmarkFlatRate': 'Flat daily rate',
  'planBenchmarkUnavailable': 'Rates unavailable',
  'planBenchmarkUnavailableHint': 'Live models.dev rates unavailable; sync in Rates or use Official',
  'planBenchmarkSourceNote': '3P rates: models.dev (USD × live FX); Bailian Qwen: catalog CNY; missing cache_read = 10% input',
  'planCacheHitEstimatedHint': 'Includes models estimating cache_read at 10% of input',
  'planPrecisionSessionRatio': 'Est. by session ratio',
  'planPrecisionApprox': 'Est. by weekday share',
  'planOfficialWindowNote': 'DeepSeek window',
  'planTrendLegend': 'Plan est. ({benchmark})',
  'planRoundLegend': 'Dashed = Plan est. ({benchmark})',
  'planShareTitle': 'Plan peak/off ({benchmark})',
  'planShareSavings': 'Shifting peak calls off-peak saves ~{amount} at official rates',
  'floatNoTargets': 'No subscription selected — pick some in Settings.',
  'floatNoTargetsHint': 'No subscription channel available.',
  'subscriptionsStale': 'Subscription refresh failed — showing cached data',
  'balanceStaleNotice': 'Balance refresh incomplete. Showing cached balances.',
  'staleLedgerNotice': '{count} sessions use legacy-algorithm archives (logs deleted; costs re-estimated at catalog prices); attribution may be off',
  'staleSnapshotNotice': 'Showing the last usage totals. Session titles may be out of date. Click to refresh.',
  'updatingUsage': 'Updating',
  'vsYesterday': 'vs yesterday',
  'vsPreviousWeek': 'vs prior 7 days',
  'yesterdayCost': 'Yesterday',
  'sparkWeek': 'Charts show 7 days',
  'noComparison': 'No baseline',
  'points': ' pp',
  'tryAgain': 'Retry',
  'usageUnavailable': 'Usage unavailable',
  'readingData': 'Loading…',
  'cachedData': 'Some data is cached or unavailable',
  'lastSuccess': 'Last success',
  'balanceUnavailable': 'Balance unavailable',
  'subsUnavailable': 'Subscription quotas unavailable',
  'relayStale': 'Showing cached relay quotas',
  'relayUnavailable': 'Relay quotas unavailable',
  'referenceRate': 'Reference rate',
  'priceReadFailed': 'Could not update prices. Existing rates were kept. Check your connection and retry.',
  'syncBuiltin': 'Using built-in prices. Live rates unavailable.',
  'syncDone': 'Prices updated',
  'catalogUnavailable': 'Price list unavailable. Try syncing above.',
  'noRateMatches': 'No matches. Try another search.',
  'scrollPrices': 'Scroll sideways for all rates and time bands',
  'displayOptions': 'Display options',
  'sessionSample': 'Based on the top {count} sessions by cost. Some links may be missing.',
  'costTop': 'Top {count} by cost',
  'sessionBasis': 'Sessions and session exports use catalog rates, excluding custom prices.',
  'allTimeTokens': 'All-time usage',
  'staleShort': 'Cached',
  'tokenScope': 'Daily rows follow the date range. Models and totals are all-time.',
  'statsPartial': 'Some sessions could not be read',
  'statsLoadFailed': 'Failed to read usage data; the figures below may be incomplete',
  'unreadableNotice': 'Usage from {count} sessions is not fully counted (raw logs untouched; no data lost)',
  'unreadableNoLedgerNotice': '{count} of them have no archived history and are not counted at all',
  'unreadableFormatNotice': '{count} of them use a session format this host cannot read: newer formats recover after a host upgrade; legacy formats (e.g. v0/v3) need a one-time migration',
  'tokenCacheWrite': 'written',
  'toolRank': 'Tool calls',
  'toolName': 'Tool',
  'userPrices': 'Custom prices',
  'userPricesHint': 'Enter actual per-1M-token prices for uncatalogued or re-priced models. Overview, daily trend, per-turn cost and the live cost bar beside the input box (turn / session) are re-costed; the session list keeps catalog prices. Pick a model key from the dropdown candidates. Leave source empty for the model default, or enter a relay origin (protocol optional) to price only that source. Fill all three off-peak fields for peak/off-peak estimation; leave them empty for flat pricing.',
  'userPriceSave': 'Save', 'priceSaved': 'Saved',
  'userPriceEditIdentity': 'Edit model and source',
  'priceFromConfig': 'Configured', 'priceNotConfigured': 'Not configured', 'priceConfigUnknown': 'Configuration status unknown', 'priceFromHistory': 'Previously called',
  'priceSearchCount': 'DeepSeek web search on {searches}/{calls} calls',
  'priceSearchHint': 'DSH web searches appear in model history. Search requests have no recorded token usage and their cost is estimated per call.',
  'priceSearchRate': 'The current estimate is ¥{rate} per call. History uses the rate recorded at the time.',
  'priceOptionsHint': 'A channel or site shows configuration for that source. A catalog model default shows whether any source has that model. A price saved without a source applies wherever the model has no source-specific rate.',
  'priceCatalogToggle': 'Include price catalog models', 'pricePickerUsed': 'Choose a configured or used model', 'pricePickerEmpty': 'No models available. Add one manually.',
  'pricePicker': 'Choose a configured, used or catalog model', 'priceModelsPartial': 'Some configured models could not be loaded. Retrying automatically.', 'priceModelsPending': 'Loading configured models…',
  'priceMissingScopeHint': 'No site was recorded for this channel. A model-wide price will apply to other sources.', 'priceEditModelWide': 'Edit model-wide price',
  'priceSourceNoSite': 'No recorded site',
  'priceModelDefault': 'Model default', 'priceIncomplete': 'Row not saved. Enter a model and nonnegative rates (0 for free), complete or clear the off-peak band, and check for a duplicate model and source.', 'priceUnpriced': 'No catalog price',
  'userPriceModel': 'Model',
  'userPriceSource': 'Source (relay origin)',
  'userPriceSourceHint': 'Empty = default; e.g. https://api.relay.com',
  'userPriceOffPeak': 'Off-peak price',
  'userPriceNormal': 'Standard price',
  'userPriceCurrency': 'Currency',
  'userPriceAdd': 'Add',
  'userPriceRemoveSelected': 'Remove selected',
  'userPriceSelect': 'Select this row',
  'sessionStaleBadge': 'legacy',
  'sessionUntitled': 'Untitled session',
  'sessionSubCost': 'incl. subagents {cost}',
  'sessionSubCalls': 'incl. subagents, {calls} calls',
  'sessionSubRow': 'Subagent',
  'heatmapLess': 'Less',
  'heatmapMore': 'More',
  'currency': 'Currency',
  'currencyCny': 'CNY',
  'currencyUsd': 'USD',
  'currencyEur': 'EUR',
  'language': 'Interface language',
  'heatmap': 'Usage heatmap',
  'rounds': 'Cost per turn',
  'roundsHint': 'Last {count} rounds · bar tops show amount · fill = peak/off-peak',
  'anomaly': 'Cost spike',
  'model': 'Model',
  'thModel': 'Model name',
  'thInputMiss': 'Input (cache miss)',
  'thInputHit': 'Input (cache hit)',
  'costAbbr': 'cost',
  'tabOverview': 'Overview',
  'tabTrends': 'Trends',
  'tabProviders': 'Bills',
  'tabPricing': 'Rates',
  'tabSettings': 'Settings',
  'budgetHint': 'Set a monthly cap for projections and tier alerts',
  'peakAlertHint': 'Alert before a tier switch, optionally via system notification',
  'peakAlertDescPeak': 'About to enter peak hours — prices rise, plan long tasks ahead',
  'peakAlertDescOff': 'About to enter off-peak hours — price halves, ideal for large batches',
  'peakAlertDescPeakZhipu': 'Peak hours soon (weekdays 14:00–18:00) — Coding Plan credits will be deducted at full rate',
  'peakAlertDescOffZhipu': 'Off-peak soon — Coding Plan credits will be deducted at 50% of base credits',
  'peakAlertQueuePeak': '{count} queued tasks will wait for the next off-peak window; admitted tasks keep running',
  'peakAlertQueueOff': '{count} queued tasks will start in order',
  'export': 'Export',
  'exportCsvDay': 'Daily CSV',
  'exportCsvSession': 'Sessions CSV',
  'exportJson': 'Full JSON',
  'peakShare': 'Peak vs off-peak',
  'peakSharePerCall': 'per-call attribution, full history',
  'offPeakSavings': 'Shift peak to off-peak: save ~{amount}',
  'perfMax': 'Max TTFT',
  'weekCost': "This week's spend",
  'roleCost': 'Cost breakdown',
  'roleUser': 'User input',
  'roleAssistant': 'Assistant output',
  'roleTool': 'Tool results',
  'roleHint': 'Estimated: output priced exactly, input split by message size',
  'tierPeak': 'Peak',
  'tierOff': 'Off-peak',
  'tierToPeak': 'until peak',
  'tierToOff': 'until off-peak',
  'tierAlertEnterPeak': 'Peak pricing (2x) starts in {minutes} min — non-urgent calls can wait',
  'tierAlertEnterOff': 'Off-peak pricing (50% off) starts in {minutes} min',
  'tierAlertEnterPeakZhipu': 'Zhipu peak hours in {minutes} min — Coding Plan credits burn at full rate',
  'tierAlertEnterOffZhipu': 'Zhipu off-peak in {minutes} min — credit burn drops to 50%',
  'peakAlertTitlePeak': 'Peak pricing incoming',
  'peakAlertTitleOff': 'Off-peak incoming',
  'peakAlert': 'Peak/off-peak alert',
  'peakAlertLeadMin': 'Lead time (min)',
  'peakAlertPos': 'Position',
  'peakAlertMode': 'Remind mode',
  'peakAlertPosCorner': 'Bottom-right',
  'peakAlertPosCenter': 'Center',
  'peakAlertModePeak': 'Entering peak only',
  'peakAlertModeOff': 'Entering off-peak only',
  'peakAlertModeBoth': 'Both',
  'peakAlertWebNotify': 'Also send system notification',
  'peakAlertPreview': 'Preview alert',
  'balanceAlert': 'Low-balance alert',
  'balanceAlertHint': 'Sends a system notification while any channel balance is below the threshold, at most once a day (once more after midnight). This switch only governs the notification: when off, each channel\'s balance and days left still show under Bills',
  'balanceAlertOnDesc': 'On: notifies once a day while a balance is below the threshold.',
  'balanceAlertOffDesc': 'System notification off. Balances and days left still show under Bills; turning this back on notifies right away if none was sent today and a balance is still low.',
  'balanceAlertThreshold': 'Current threshold {amount} (set by the plugin config lowBalanceThreshold)',
  'sessionCleanupSetting': 'Session cleanup',
  'sessionCleanupSettingHint': 'Sessions removed from Bills → Sessions are kept in a cleanup list. By default only the session rows are hidden and totals stay untouched; turning this on deducts their cost and tokens from Overview, Trends and model usage, which may no longer match official billing (official billing itself is unaffected).',
  'sessionCleanupDeductToggle': 'Deduct cleaned sessions from totals',
  'sessionCleanupDeductOn': 'On: cleaned sessions no longer count toward Overview, Trends or model usage; numbers may differ from official billing.',
  'sessionCleanupDeductOff': 'Off: cleanup only hides rows in the session list; Overview and Trends stay unchanged (matching official billing).',
  'sessionCleanupRestore': 'Restore cleaned',
  'sessionCleanupCount': '{count} sessions cleaned',
  'sessionRemove': 'Remove',
  'sessionRemoveHint': 'Remove from the session list (restore under Settings → Advanced → Session cleanup)',
  'sessionClearList': 'Clear list',
  'sessionClearListHint': 'Remove every session row in the list (restore under Settings → Advanced → Session cleanup)',
  'sessionCleanupFailed': 'Session cleanup failed; try again',
  'sessionCleanupLoadFailed': 'Could not read cleanup status: the session cleanup endpoint is unavailable; removing sessions may not work.',
  'planTypeCode': 'Subscription',
  'planTypeToken': 'Usage',
  'subscriptionFeePerMonth': '{amount}/mo',
  'triggerToday': "Today's spend",
  'triggerMonth': "This month's spend",
  'triggerMonthTokens': "This month's tokens",
  'triggerTodayTokens': "Today's tokens",
  'triggerWeekTokens': "This week's tokens",
  'subscriptionTag': 'Plan',
  'cellEstimateHint': 'No pay-as-you-go charge recorded for this row (subscription routes are not billed per call); amount is a catalog-price estimate',
  'free': 'Free',
  'perfSamples': 'Samples',
  'perfTtft': 'TTFT',
  'perfP50': 'P50',
  'perfP90': 'P90',
  'perfTps': 'Speed',
  'perfLatency': 'Total latency',
  'perfEstimated': 'Estimated',
  'perfEmpty': 'No performance data yet',
  'perfTpsUnit': 'tok/s',
  'perfTitle': 'Performance',
  'perfHint': 'Per model & per hour; estimated samples are tool-continuation steps',
  'perfAll': 'All',
  'perfChartEmpty': 'No model selected or no data for this metric',
  'heatmapYear': 'Year',
  'heatmapHalf': 'Half',
  'heatmapMonth': 'Month',
  'metricCost': 'Cost',
  'metricTokens': 'Tokens',
  'heatmapTotal': 'All time',
  'activeDays': 'Active days',
  'streakDays': 'Streak',
  'subscriptionAutoDetect': 'Auto',
  'pluginAuthor': 'Author',
  'pluginRepository': 'Repository',
  'pluginNpm': 'npm',
  'pluginLicense': 'License',
  'tabToken': 'Usage',
  'tokenExport': 'Export tokens',
  'tokenExportCsv': 'Daily token CSV',
  'tokenReasoningShare': 'Reasoning share',
  'tokenReasoningShort': 'reasoning',
  'tokenIo': 'In/out ratio',
  'tokenPeak': 'Peak day',
  'tokenDaily': 'Daily tokens',
  'tokenByModel': 'Tokens by model',
  'tokenMiss': 'Input (cache miss)',
  'densityLabel': 'Display density',
  'densityHint': 'Compact shrinks row height and padding, comfortable adds room; applies instantly',
  'densityCompact': 'Compact',
  'densityDefault': 'Default',
  'densityComfortable': 'Comfortable',
  'motionLabel': 'Motion strength',
  'motionHint': 'Off freezes all entrance and data-update animations; basic interaction feedback remains',
  'motionOff': 'Off',
  'motionSubtle': 'Subtle',
  'motionRich': 'Rich',
  'settingsNavDisplayPref': 'Preferences',
  'settingsNavBudget': 'Budget',
  'settingsNavAlert': 'Alerts',
  'settingsNavDisplay': 'Display',
  'settingsNavAdvanced': 'Advanced',
  'settingsNavAbout': 'About',
  'settingsSearchPlaceholder': 'Search settings… (e.g. budget, peak, price)',
  'settingsSearchEmpty': 'No settings match "{query}"',
  'sessionsViewAll': 'View all {count} sessions',
  'sessionsViewTop': 'View top {count} sessions by cost',
  'sessionViewerSearch': 'Search sessions… (title / project / id)',
  'modelBudgetTitle': 'Per-model budget',
  'modelBudgetHint': 'Set a monthly cap per model (CNY); alerts fire once each at 80% / 100%. Empty = unlimited.',
  'modelBudgetBody': '"{model}" has spent {cost} this month ({pct}% of {budget})',
  'modelBudgetPlaceholder': 'Cap',
  'moreWorksTitle': 'More plugins',
  'adEngramName': 'DSH Engram · Memory Palace',
  'adEngramDesc': 'Cross-session long-term memory: graph · hybrid retrieval · flywheel',
  'adRainbowName': 'RainbowSpeak',
  'adRainbowDesc': 'A flowing rainbow marquee border for the chat composer',
  'kpiDescCacheHit': 'Cache-hit tokens ÷ total input tokens. Higher hit rate means lower input cost (cache reads are ~1/10 the miss price).',
  'kpiDescTokens': 'Total tokens = input + output. Cache reads/writes are already part of input and are not double-counted (issue #85).',
  'kpiDescAvgCost': 'Total cost ÷ total calls within the selected range — the average cost per call.',
  'kpiDescCalls': 'LLM calls within the selected range (web-search estimates excluded).',
  'kpiDescReasoning': 'Reasoning tokens ÷ output tokens. A reasoning model\'s thinking is billed and included in output.',
  'kpiDescIo': 'Input tokens ÷ output tokens. A high ratio usually means long context / multi-turn reuse.',
  'kpiDescPeak': 'The day with the most processed tokens (input + output) in the range.',
  'healthDotLive': 'Vendor online',
  'healthDotFailed': 'Vendor probe failed',
  'healthDotUnknown': 'Vendor status unknown',
  'settingsSectionDisplay': 'Display preferences',
  'emptyHint': 'Run your first conversation and per-provider usage and cost breakdown will appear here automatically',
  'tokenHit': 'Input (cache hit)',
  'tokenOutput': 'Output',
  'tokenViewStructure': 'Structure',
  'tokenViewModel': 'By model',
  'tokenHitShort': 'Hit',
  'tokenMissShort': 'Miss',
  'tokenTotal': 'Total tokens',
  'tokenShare': 'Share',
  'usageStatsTool': 'Inject usage-stats tool',
  'usageStatsToolHint': 'Lets the model query usage/cost inside a conversation; it consumes context per request, so keep it off for coding (takes effect immediately)',
  'balanceGranted': 'Granted',
  'balanceTopped': 'Topped up',
  'balanceDaily': 'Daily burn',
  'balanceDaysLong': '~days left',
  'balanceDaysUnit': 'days',
  'popTodayModel': 'Main model balance',
  'popTitle': 'Usage overview',
  'popNoConsumption': 'No usage yet',
  'popBalanceUnavailable': 'Balance unavailable',
  'popQuotaUnavailable': 'Quota unavailable',
  'popMultipleSources': 'Multiple channels',
  'popSourceUnknown': 'Source unconfirmed',
  'popPartialSource': 'Some usage has no known source',
  'popUnknownUnit': 'unit unspecified',
  'popDirectLead': 'Metered',
  'popSubLead': 'Subscription',
  'sourceEstimate': 'Some usage is estimated at the sole source price (actual source unknown)',
  'unpricedHint': '{count} models have unpriced usage. Uncovered usage retains its recorded cost: {models}',
  'channelVisibility': 'Channel visibility',
  'channelVisibilityHint': 'Hidden channels are excluded from the statistics scope: billing groups, overview numbers, trends and usage follow along. Session / tool / role metrics have no channel dimension and stay global.',
  'channelVisibilityShowAll': 'Show all',
  'channelVisibilityHidden': '{count} channel(s) hidden — their usage is excluded from the statistics scope',
  'channelVisibilityEmpty': 'No channel data yet',
  'unpricedMore': '+{count} more',
  'unpricedFix': 'Set price',
  'searchEstimateHint': 'Includes estimated cost of {count} web-search requests (~{each} each; no usage events logged, per-call estimate; tune via searchCallEstimateCny)',
  'siteListDisplay': 'Relay lists',
  'siteListDisplayHint': 'Hide "unidentified" placeholder rows in the relay quota list',
  'liveCostBar': 'Live cost capsule',
  'liveCostBarHint': 'Live cost bar beside the composer; hover for details',
  'liveCostBarPosition': 'Position',
  'liveCostBarPosBelow': 'Below composer',
  'liveCostBarPosAbove': 'Above composer',
  'liveCostBarPosToolbar': 'Inside composer',
  'exportCsvSite': 'By site CSV',
  'panelRelayQuota': 'Relay quotas',
  'relayBalance': 'Balance',
  'relayNoQuota': 'No quota',
  'relayWindowUsed': 'used',
  'relayKindNewApi': 'New API',
  'relayKindSub2Api': 'Sub2API',
  'relayKindUnknown': 'Unknown',
  'relayExclusionsTitle': 'Sites excluded from balance probes',
  'relayExclusionsHint': 'Read-only. Exclusions live in the plugin config relayQuotaExclusions (route name or origin; exact match, no wildcards or prefixes). Each row shows how many routes it matches. Matched routes are never probed and take no slot in Bills.',
  'relayExclusionMatches': 'Matches {count} route(s)',
  'relayExclusionNoMatch': 'No matching route',
  'relayExclusionRedacted': '(unrecognized or unsafe entry)',
  'relayExclusionUnmatchedHint': '{count} exclusion(s) match no route. Check the route name, or enter the origin as protocol + host + port.',
  'expandAll': 'Expand all',
  'collapseAll': 'Collapse all',
  'todayOnly': 'Today only',
  'todayNoConsumption': 'No usage today',
  'commandUsageLabel': 'Open the billing dashboard',
  'commandUsageDescription': 'See today/month spend, usage breakdown and rates',
  'sessionOpen': 'Open session',
  'sessionOpenFailed': 'Could not open this session (it may be deleted or absent from the current list)',
  'sessionOpenUnavailable': 'This host does not support session navigation',
  'tabAgents': 'Agents',
  'agentsSummary': 'Agent network',
  'agentsCount': 'agents',
  'agentsDelegations': 'delegations',
  'agentsRoots': 'conversations',
  'agentsMostExpensive': 'costliest chain',
  'agentsChainTotal': 'chain total',
  'agentsNoData': 'No sub-agent delegation records yet',
  'agentsEmptyHint': 'After a conversation delegates a task, you’ll see the agent tree, call counts and total cost for each chain here.',
  'agentsSubagent': 'sub-agent',
  'agentsRoot': 'conversation',
  'tabQueue': 'Queue',
  'queueSubtitle': 'Non-urgent tasks start only during the selected channel’s off-peak hours, one at a time',
  'queueUntilPeak': 'Peak in',
  'queueUntilOffPeak': 'Off-peak in',
  'queueSavingCash': 'Off-peak saves cash',
  'queueSavingQuota': 'Off-peak saves quota',
  'queueSavingSchedule': 'Scheduled by your configured windows',
  'queueUnsupportedTitle': 'This host does not support the task queue',
  'queueUnsupportedBody': 'The queue requires Session creation, Prompt admission and result streaming from a newer host. This host stays in read-only fallback: usage, billing and band alerts keep working, and no non-executing placeholder tasks are created.',
  'queueSafety': 'Safety: an admitted task continues if peak pricing begins; it is never forcibly paused. Failures and unknown outcomes never auto-retry.',
  'queueSafetyIsolated': 'Current mode: each task runs in its own Session with the host’s existing tool permissions.',
  'queueSafetyReuse': 'Current mode: tasks continue inside the Session they were queued from (keeping its context and workspace grouping) and fall back to a new Session when the source is unavailable, using the host’s existing tool permissions.',
  'queueReusePlanned': 'Will continue in Session {session} (a new Session is used if the source is unavailable)',
  'queueReuseDone': 'Continued in Session {session}',
  'queueFallbackReason': 'Switched to a new Session: {reason}',
  'queueReuseModelNote': 'Uses the source Session’s current model',
  'queueWorkspace': 'Workspace',
  'queueModel': 'Time-of-day model',
  'queueNoOptions': 'The queue cannot be configured right now: check that the host registered a workspace and exposes a model with time-of-day pricing.',
  'queueNoWorkspace': 'No host workspace is registered: the off-peak queue creates its Sessions inside a workspace. Open a project directory in the host so it enters the workspace list.',
  'queueWorkspaceUnresolved': 'The host has registered workspaces, but the plugin cannot read their directories: this host version may expose workspace directories in a way the plugin does not support yet. Update the plugin to the latest version first; if it is already up to date, open an issue in the plugin repository with the host version and the plugin version.',
  'queueNoOfficialRoute': 'No eligible time-of-day channel is available: neither a built-in DeepSeek official metered route (deepseek-official) nor a subscription route with a peak multiplier was detected. Configure a DeepSeek official API key route, or a subscription route that carries a peak multiplier, in the host’s model settings and retry; relay routes carry no off-peak pricing and are not eligible.',
  'queueNoOfficialModel': 'The host provides a DeepSeek official route, but none of its models carry official time-of-day pricing, so the queue has no candidates. Check which models that route exposes in the host’s model settings.',
  'queueNoScheduledModel': 'A subscription route was detected, but none of its models carry time-of-day pricing (subscription off-peak needs a peak multiplier in the model catalog), so there are no candidates. Check which models that route exposes.',
  'queuePromptLabel': 'Task Prompt',
  'queuePromptPlaceholder': 'Describe a non-urgent task that can run unattended. Enqueuing authorizes the host to run it at the next off-peak window.',
  'queuePrivacy': 'The queue file is owner-only; executed Prompts also enter host Session logs (the source Session when it is reused). Do not enter passwords or secrets.',
  'queueEnqueue': 'Enqueue for off-peak',
  'queueImport': 'Import JSON',
  'queueImportHint': 'A JSON array of Prompt strings or { prompt, cwd?, provider?, model? } objects; omitted fields use the current selection. The whole batch is validated before one atomic enqueue.',
  'queueImported': 'Imported {count} tasks',
  'queueImportFormat': 'The import must be a non-empty JSON array of Prompt strings or task objects',
  'queueImportTooLarge': 'The import exceeds 10 MiB; no tasks were read or enqueued',
  'queueActive': 'Tasks & history',
  'queueClearFinished': 'Clear finished',
  'queueEmpty': 'The queue is empty. Add a non-urgent task to start it at the next off-peak window.',
  'queueLoading': 'Loading queue…',
  'queueOpenSession': 'Open Session',
  'queueRemoveQueued': 'Remove',
  'queueRemoveHistory': 'Delete record',
  'queueStatusQueued': 'Waiting',
  'queueStatusStarting': 'Starting',
  'queueStatusRunning': 'Running',
  'queueStatusCompleted': 'Completed',
  'queueStatusFailed': 'Needs review',
  'quickQueueToggle': 'Off-peak queue',
  'quickQueueEntry': 'Off-peak queue entry',
  'quickQueueEntryHint': 'Show the off-peak queue button and enqueue controls beside the composer',
  'quickQueueReuseEntry': 'Continue tasks in the source Session',
  'quickQueueReuseEntryHint': 'When on, a task queued from a Session continues inside that Session at the next off-peak window (keeping its context and workspace grouping). A deleted, busy or archived source falls back to a new Session, with the reason shown on the card. Off by default.',
  'quickQueueEnqueue': 'Enqueue',
  'quickQueueEnqueueing': 'Enqueuing…',
  'quickQueueWaiting': '{count} waiting tasks',
  'quickQueueClear': 'Clear after enqueue',
  'quickQueueEnqueued': 'Added to the off-peak queue; scheduling follows the queue rules',
  'quickQueueEmpty': 'The draft is empty; enter a task first',
  'quickQueueBusy': 'This draft is being submitted; try enqueueing later',
  'quickQueueAttachments': 'Drafts with attachments or references cannot be queued; use plain text',
  'quickQueueContext': 'Cannot read the current workspace or model; retry on a newer host',
  'quickQueueModelNotEligible': 'The current Session model {model} is not a time-of-day model (relay routes carry no off-peak pricing; subscription routes need a peak multiplier in the model catalog), so it cannot be queued. Switch to a candidate model and enqueue again: {candidates}',
  'quickQueueWorkspaceUnknown': 'The current Session directory is not in the host’s workspace list, so the off-peak queue cannot create a task there. Open that directory as a project in the host, or pick a registered workspace.',
  'quickQueueDraftChanged': 'Enqueued; the draft changed, so it was not cleared',
  'quickQueueUnsupported': 'This host does not support draft enqueueing; upgrade the host',
  'quickQueueFailed': 'Enqueue failed: {message}',
}
