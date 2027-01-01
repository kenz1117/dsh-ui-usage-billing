import { createRequire } from "node:module";
import { lstat, mkdir, readFile, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { withFileLock, writeFileAtomic } from "@deepseek-ai/dsh-atomic-write";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { resolveDshHome } from "@deepseek-ai/dsh-home-paths";
import z from "@deepseek-ai/schemastery";
import { createHash, createHmac, randomUUID } from "node:crypto";
import * as sessionTypes from "@deepseek-ai/dsh-session/types";
import { mkdirSync, readFileSync } from "node:fs";
//#region lib/types/search-cost.js
function hasTokenUsage(cell) {
	return cell.input > 0 || cell.output > 0 || cell.cacheHit > 0 || cell.cacheMiss > 0;
}
/** A rate is evidence only when recovered from this ledger row's fingerprint.
* Aggregated snapshots can instead prove a mixed cell's fee by its stored subtotal. */
function storedNonTokenCost(cell, rowRate) {
	if (!hasTokenUsage(cell)) return cell.cost;
	if (cell.searchCostCny === null) return null;
	const searches = cell.searchCalls ?? 0;
	if (searches === 0 && cell.searchCostCny === void 0) return 0;
	if (!Number.isSafeInteger(searches) || searches < 0 || searches > cell.calls) return null;
	if (cell.cost === 0) return 0;
	const fee = cell.searchCostCny ?? (rowRate === void 0 ? NaN : searches * rowRate);
	if (!Number.isFinite(fee) || fee < 0 || fee > cell.cost + 1e-9) return null;
	return Math.min(fee, cell.cost);
}
//#endregion
//#region lib/types/peak-schedule.js
const emptySchedule = () => ({
	version: 2,
	models: {}
});
const scheduleKey = (source, model) => JSON.stringify([source, model]);
const accountRoute = (id) => id.trim().toLowerCase() === "deepseek-account";
function validSource(source) {
	if (source.startsWith("direct:")) return /^[a-z\d_.-]+$/i.test(source.slice(7)) && !accountRoute(source.slice(7));
	if (!source.startsWith("site:")) return false;
	try {
		const url = new URL(source.slice(5));
		return /^https?:$/.test(url.protocol) && url.origin === source.slice(5);
	} catch {
		return false;
	}
}
function record(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function int(value, min, max) {
	return typeof value === "number" && Number.isInteger(value) && min <= value && value <= max;
}
function parseRule(value) {
	if (!record(value) || Object.keys(value).some((k) => ![
		"windows",
		"holidays",
		"weekendOffPeak",
		"utcOffsetMinutes"
	].includes(k))) throw Error("Invalid rule fields");
	const rule = {};
	if ("windows" in value) {
		const w = value.windows;
		if (!Array.isArray(w) || w.length > 48 || w.length % 2 || !w.every((x) => int(x, 0, 1440))) throw Error("Invalid peak windows");
		const pairs = [];
		for (let i = 0; i < w.length; i += 2) pairs.push([w[i], w[i + 1]]);
		pairs.sort((a, b) => a[0] - b[0]);
		if (pairs.some(([a, b], i) => a >= b || i > 0 && pairs[i - 1][1] > a)) throw Error("Overlapping or empty windows");
		rule.windows = pairs.flat();
	}
	if ("holidays" in value) {
		const days = value.holidays;
		if (!Array.isArray(days) || days.length > 366 || !days.every((d) => {
			if (typeof d !== "string" || !/^\d{8}$/.test(d)) return false;
			const iso = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;
			const t = Date.parse(iso + "T00:00:00Z");
			return Number.isFinite(t) && new Date(t).toISOString().startsWith(iso);
		})) throw Error("Invalid off-peak dates");
		rule.holidays = [...new Set(days)].sort();
	}
	if ("weekendOffPeak" in value) {
		if (typeof value.weekendOffPeak !== "boolean") throw Error("Invalid weekend setting");
		rule.weekendOffPeak = value.weekendOffPeak;
	}
	if ("utcOffsetMinutes" in value) {
		if (!int(value.utcOffsetMinutes, -720, 840)) throw Error("Invalid UTC offset");
		rule.utcOffsetMinutes = value.utcOffsetMinutes;
	}
	return rule;
}
function modelFromScheduleKey(key) {
	const pair = JSON.parse(key);
	if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || !validSource(pair[0]) || typeof pair[1] !== "string" || !pair[1] || key !== scheduleKey(pair[0], pair[1])) throw Error("Invalid source/model key");
	return pair[1];
}
function partitionScheduleEdit(value, allowed) {
	if (!record(value) || value.version !== 3 || !record(value.changes) || Object.keys(value).some((key) => key !== "version" && key !== "changes")) throw Error("Expected source-scoped schedule edits");
	const changes = {};
	const results = Object.create(null);
	for (const key of Object.keys(value.changes).sort()) try {
		const model = modelFromScheduleKey(key);
		const rule = value.changes[key] === null ? null : parseRule(value.changes[key]);
		if (rule !== null && !allowed(key, model)) results[key] = "unavailableModel";
		else {
			changes[key] = rule;
			results[key] = "accepted";
		}
	} catch {
		results[key] = "invalidRule";
	}
	return {
		edit: {
			version: 3,
			changes
		},
		results
	};
}
function parseScheduleEdit(value) {
	const { edit, results } = partitionScheduleEdit(value, () => true);
	if (Object.values(results).some((result) => result !== "accepted")) throw Error("Invalid schedule change");
	return edit;
}
function readScheduleHistory(value) {
	const history = {
		version: 3,
		revisions: []
	};
	const notices = [];
	if (record(value) && (value.version === 1 || value.version === 2)) return {
		history,
		notices: [{ code: "legacySchedule" }]
	};
	if (!record(value) || value.version !== 3 || !Array.isArray(value.revisions)) return {
		history,
		notices: [{ code: "malformedSchedule" }]
	};
	let previous = -1;
	for (const [index, row] of value.revisions.entries()) {
		if (!record(row) || !int(row.effectiveFromMs, 0, 864e13) || row.effectiveFromMs <= previous || !record(row.changes)) {
			notices.push({
				code: "malformedRevision",
				detail: String(index + 1)
			});
			continue;
		}
		const changes = {};
		for (const key of Object.keys(row.changes).sort()) try {
			modelFromScheduleKey(key);
			changes[key] = row.changes[key] === null ? null : parseRule(row.changes[key]);
		} catch {
			notices.push({
				code: "malformedRule",
				detail: key.slice(0, 240)
			});
		}
		if (Object.keys(changes).length) {
			previous = row.effectiveFromMs;
			const audit = record(row.audit) && row.audit.source === "local-api" && row.audit.actor === "unidentified" ? {
				source: "local-api",
				actor: "unidentified"
			} : void 0;
			history.revisions.push({
				effectiveFromMs: previous,
				changes,
				...audit && { audit }
			});
		}
	}
	return {
		history,
		notices
	};
}
const TIER_BOUNDARY_MINUTES = [
	540,
	720,
	840,
	1080
];
const officialHolidays = [
	"20260925 20260926 20260927 20261001 20261002 20261003 20261004 20261005 20261006 20261007",
	"20270101 20270102 20270103",
	"20270205 20270206 20270207 20270208 20270209 20270210 20270211 20270212 20270213",
	"20270403 20270404 20270405",
	"20270501 20270502 20270503 20270504 20270505",
	"20270609",
	"20270915",
	"20271001 20271002 20271003 20271004 20271005 20271006 20271007"
].flatMap((group) => group.split(" "));
function effectiveRule(source, rule) {
	const official = source === "site:https://api.deepseek.com" || /^direct:deepseek(?:-|$)/i.test(source);
	return {
		windows: [...TIER_BOUNDARY_MINUTES],
		holidays: official ? [...officialHolidays] : [],
		weekendOffPeak: true,
		utcOffsetMinutes: 480,
		...rule
	};
}
function customTier(time, rule) {
	const local = new Date(time + rule.utcOffsetMinutes * 6e4);
	const weekday = local.getUTCDay();
	if (rule.weekendOffPeak && (weekday === 0 || weekday === 6)) return "offPeak";
	if (rule.holidays.length && rule.holidays.includes(local.toISOString().slice(0, 10).replaceAll("-", ""))) return "offPeak";
	const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
	return rule.windows.some((start, i, w) => i % 2 === 0 && start <= minute && minute < w[i + 1]) ? "peak" : "offPeak";
}
//#endregion
//#region lib/types/peak-schedule-history.js
function lastAt(rows, time) {
	let lo = 0;
	let hi = rows.length;
	while (lo < hi) {
		const mid = lo + hi >>> 1;
		if (rows[mid].effectiveFromMs <= time) lo = mid + 1;
		else hi = mid;
	}
	return rows[lo - 1];
}
/** A future revision does not change the fingerprint of any earlier fold. */
function indexPeakHistory(history) {
	if (!history?.revisions.length) return void 0;
	const timelines = /* @__PURE__ */ new Map();
	const hash = createHash("sha256");
	const prefixes = history.revisions.map((revision) => {
		for (const [key, rule] of Object.entries(revision.changes)) {
			const [source] = JSON.parse(key);
			const timeline = timelines.get(key) ?? [];
			timeline.push({
				effectiveFromMs: revision.effectiveFromMs,
				rule: rule === null ? void 0 : effectiveRule(source, rule)
			});
			timelines.set(key, timeline);
		}
		hash.update(JSON.stringify({
			effectiveFromMs: revision.effectiveFromMs,
			changes: revision.changes
		}));
		return {
			effectiveFromMs: revision.effectiveFromMs,
			digest: hash.copy().digest("hex")
		};
	});
	return {
		rule(source, model, time) {
			const timeline = timelines.get(scheduleKey(source, model));
			return timeline && lastAt(timeline, time)?.rule;
		},
		fingerprint: (time) => lastAt(prefixes, time)?.digest
	};
}
//#endregion
//#region lib/types/client/plan-knowledge.js
/**
* Plan-knowledge reference (adapted from dsh-spend's `knowledge.js`, MIT):
* billing-plan shape (code = subscription, token = usage) for known providers,
* plus official token rates as a pricing fallback for providers whose models
* are not covered by the built-in catalog or models.dev.
*
* The cost model follows dsh-spend's dual-basis:
* - `code` plan (OpenCode Go, Coding/Token plans, etc.): the monthly cost is
*   the subscription fee, counted into the projected month total.
* - `token` plan (pay-as-you-go API providers): cost = tokens × unit price.
*
* We keep our own live-pricing path (models.dev + OpenRouter) for token plans;
* this table only fills the subscription amount, the plan type, and a fallback
* rate for the few models those live sources may miss.
*/
/**
* 订阅/计划 provider id → plan 知识（引用 dsh-spend 的 code/token 双口径）。
* 覆盖我们实际会识别到的订阅通道；其余按量 API 不计入此表（默认 token）。
*/
const PLAN_KNOWLEDGE = {
	"opencode-go": {
		type: "code",
		subscription: {
			amount: 10,
			currency: "USD",
			period: "month"
		},
		tier: {
			amount: 10,
			currency: "USD",
			periodDays: 7,
			label: "周额度 $30"
		}
	},
	opencode: {
		type: "code",
		subscription: {
			amount: 10,
			currency: "USD",
			period: "month"
		},
		tier: {
			amount: 10,
			currency: "USD",
			periodDays: 7,
			label: "周额度 $30"
		}
	},
	"kimi-coding": { type: "code" },
	"zai-coding-cn": { type: "code" },
	"zai-coding": { type: "code" },
	"commandcode": { type: "code" },
	"qwen-token-plan": { type: "code" },
	"qwen-token-plan-cn": { type: "code" },
	"xiaomi-token-plan-ams": { type: "code" },
	"xiaomi-token-plan-cn": { type: "code" },
	"xiaomi-token-plan-sgp": { type: "code" },
	"volcengine-token-plan": { type: "code" },
	"ark-token-plan": { type: "code" },
	"doubao-token-plan": { type: "code" },
	"minimax": { type: "code" },
	"minimax-cn": { type: "code" },
	"minimax-token-plan": { type: "code" },
	"minimax-token-plan-cn": { type: "code" },
	"hunyuan-token-plan": { type: "code" },
	"tencent-token-plan": { type: "code" },
	"hy-token-plan": { type: "code" },
	"xinghuo-token-plan": { type: "code" },
	"xfyun-coding": { type: "code" },
	"spark-coding": { type: "code" },
	"huawei-token-plan": { type: "code" },
	"pangu-token-plan": { type: "code" },
	"huawei-maas-token-plan": { type: "code" },
	"volcengine-agent-plan": { type: "code" },
	"ark-agent-plan": { type: "code" },
	"arkcli-agent-plan": { type: "code" },
	"baidu-token-plan": { type: "code" },
	"ernie-token-plan": { type: "code" },
	"wenxin-token-plan": { type: "code" }
};
/**
* 订阅/plan provider id 变体 → PLAN_KNOWLEDGE 规范键（引用 dsh-spend 的别名归一化）。
* 部署配置的订阅 provider id 写法不一（glm/zhipu/bigmodel、ark/volcengine、
* kimi/moonshot、xiaomi…），先归一化再匹配，提升"自动识别"覆盖率。
* 注意：裸 qwen/dashscope/tongyi 等是按量 API（token 计费）而非订阅，不归一到
* 订阅键——只有显式 token-plan 后缀才由 SUBSCRIPTION_ID_RE 判定为订阅。
*/
const PLAN_PROVIDER_ALIASES = {
	"glm": "zai-coding-cn",
	"bigmodel": "zai-coding-cn",
	"zhipu": "zai-coding-cn",
	"zhipuai": "zai-coding-cn",
	"zai": "zai-coding",
	"ark": "volcengine-token-plan",
	"volcengine": "volcengine-token-plan",
	"doubao": "doubao-token-plan",
	"moonshot": "kimi-coding",
	"kimi": "kimi-coding",
	"xiaomi": "xiaomi-token-plan-cn",
	"opencode": "opencode-go",
	"dsh-opencode-go": "opencode-go"
};
/** 归一化订阅 provider id：别名命中则映射到规范键，否则原样返回。 */
function normalizePlanProvider(providerId) {
	if (providerId === "") return providerId;
	return PLAN_PROVIDER_ALIASES[providerId] ?? providerId;
}
/** provider id（llm-pi-ai 设置键）→ plan 知识；未命中默认 token。 */
function planTypeOf(providerId) {
	return PLAN_KNOWLEDGE[normalizePlanProvider(providerId)]?.type ?? "token";
}
/**
* 订阅月费折算为人民币：原生币 × 实时汇率（USD→CNY）。汇率缺失时返回 0，
* 避免用假设汇率造成失真（跨币种保护：金额统一折成 CNY 再相加）。
*/
function subscriptionFeeCnyOf(providerId, rate) {
	const mount = PLAN_KNOWLEDGE[normalizePlanProvider(providerId)]?.subscription;
	if (mount === void 0) return 0;
	if (mount.currency === "CNY") return mount.amount;
	return rate !== void 0 && rate > 0 ? mount.amount * rate : 0;
}
const FALLBACK_RATES = [
	{
		key: "deepseek-v4-flash",
		input: .14,
		cacheHit: .0028,
		output: .28
	},
	{
		key: "deepseek-v4-pro",
		input: .435,
		cacheHit: .003625,
		output: .87
	},
	{
		key: "gpt-5.6-sol",
		input: 5,
		cacheHit: .5,
		output: 30
	},
	{
		key: "gpt-5.6-terra",
		input: 2,
		cacheHit: .2,
		output: 12
	},
	{
		key: "gpt-5.6-luna",
		input: .2,
		cacheHit: .02,
		output: 1.2
	},
	{
		key: "glm-5.2",
		input: 1.4,
		cacheHit: .26,
		output: 4.4
	},
	{
		key: "qwen3.8-max",
		input: 2,
		cacheHit: .21,
		output: 6
	},
	{
		key: "kimi-k3",
		input: 2.82,
		cacheHit: .28,
		output: 14.08
	},
	{
		key: "grok-4.6",
		input: 2,
		cacheHit: .5,
		output: 6
	},
	{
		key: "gemini-2.5-pro",
		input: 1.25,
		cacheHit: .125,
		output: 10
	}
];
/** 运行时实时覆盖：undefined = 用内置目录与内置汇率（默认值降级）。 */
let liveRate;
let livePrices;
let liveExtraModels;
/**
* 用户自定义模型别名（插件配置 `modelKeyAliases`，聚合启动时注入）：真实日志
* model id → 计费目录键。优先级高于内置别名表——目录外的新模型无需等发版，
* 配置一条别名即完成识别与计价（键必须是内置目录的既有 key）。
*/
let userModelAliases;
/**
* 注入用户自定义模型别名（node 半区在插件启动时调用一次）。纯内存状态：
* 聚合折叠与客户端渲染共用同一份（两侧一致性由同一注入点保证）。
* @param aliases - `model id → 目录键` 映射；undefined/空 = 清除，回退内置表。
*/
function applyUserModelAliases(aliases) {
	userModelAliases = aliases !== void 0 && Object.keys(aliases).length > 0 ? aliases : void 0;
}
/**
* Apply the node half's live pricing snapshot. Absent fields keep the
* built-in catalog and rate; callers never fabricate values.
* @param pricing - the `/api/billing/pricing` response.
*/
function applyLivePricing(pricing) {
	liveRate = typeof pricing.rate === "number" && Number.isFinite(pricing.rate) && pricing.rate > 0 ? pricing.rate : void 0;
	typeof pricing.rateEur === "number" && Number.isFinite(pricing.rateEur) && pricing.rateEur > 0 && pricing.rateEur;
	livePrices = pricing.prices;
	liveExtraModels = pricing.extraModels;
	pricing.benchmarkPrices;
}
/** 当前汇率：实时覆盖优先，缺省回退内置固定值。 */
function currentRate() {
	return liveRate ?? 6.79;
}
/** Default share of traffic assumed to fall in the peak band (0..1). */
const DEFAULT_PEAK_SHARE = .5;
/**
* 峰谷计价时代分界（UTC 2026-08-16T16:00:00Z，即北京时间 2026-08-17 00:00）：
* DeepSeek V4 自此起按峰/谷两档计价。此前官方只有基础价一档——历史事件若
* 套现行峰/谷档价会把成本高估约 50%（谷价 = 基础价 × 1.5）。半开区间：该
* 时刻及之后按峰谷档计。
*/
const PEAK_ERA_START_MS = Date.parse("2026-08-16T16:00:00Z");
/**
* 周末全谷规则分界（UTC 2026-08-22T16:00:00Z，即北京时间 2026-08-23 00:00）：
* 官方自此刻起周六/周日全天不区分峰谷（高峰时段收窄为工作日）；生效前的
* 周末仍按 v1 峰谷规则（周六日 9-12 / 14-18 同样是高峰时段）。历史事件的
* 档位判定按事件所在时段适用各自的规则，不得统一套现行规则重算历史。
*/
const WEEKEND_OFFPEAK_START_MS = Date.parse("2026-08-22T16:00:00Z");
/**
* flash 系调价分界（UTC 2026-09-10T04:00:00Z，即北京时间 2026-09-10 12:00）：
* 官方自此刻起 V4 Flash / V4 Flash Vision (Exp) 调价——谷档 1.5/0.05/4.5 →
* 1/0.02/4（峰 = 谷 × 2）。目录条目写现行（新）价；分界前的历史事件由
* {@link computeCostAt} 按 {@link FLASH_REPRICED_OFFPEAK} 回算旧价，与
* {@link PEAK_ERA_START_MS} 同一「按事件时刻分段适用规则」口径。
* V4 Pro 不在本分界内：官方取消了 09-14 的路由计划，pro 长期按刊例计费。
*/
const FLASH_REPRICE_MS = Date.parse("2026-09-10T04:00:00Z");
/**
* flash 系调价前的官方谷档价（CNY / 1M tokens）：{@link FLASH_REPRICE_MS}
* 之前的 flash / flash-vision-exp 事件按此回算（峰档 = 谷档 × 2）。
* 用户价 = 实付价，与 legacy 口径相同地跳过本表。
*/
const FLASH_PRE_REPRICE_BAND = {
	input: 1.5,
	cacheHit: .05,
	output: 4.5
};
const FLASH_REPRICED_OFFPEAK = {
	flash: FLASH_PRE_REPRICE_BAND,
	"flash-vision-exp": FLASH_PRE_REPRICE_BAND
};
/**
* DeepSeek V4 峰谷时代之前的官方基础价（CNY / 1M tokens）：官方中文定价页
* 峰谷改版前的基础价档（缓存写沿用历史规则按命中价计）。键为内置目录键，
* flash-vision-exp 与 flash 同价。仅当事件时刻早于 {@link PEAK_ERA_START_MS}
* 且条目未被用户价覆盖（用户价是实付价，优先于一切内置口径）时启用；
* 币种固定 CNY——内置 DeepSeek 目录即人民币刊例，不随 live 覆盖漂移。
*/
const LEGACY_DEEPSEEK_BANDS = {
	flash: {
		input: 1,
		cacheHit: .02,
		output: 2
	},
	"flash-vision-exp": {
		input: 1,
		cacheHit: .02,
		output: 2
	},
	pro: {
		input: 3,
		cacheHit: .025,
		output: 6
	}
};
/**
* 工作日高峰时段判定（北京时间，UTC+8，无夏令时）：09:00–12:00、14:00–18:00。
* 周末（周六/周日）北京全天为低谷，不调用本函数判定峰/平。
* @param beijingHour - 北京时间的小时数（0–23）。
*/
function isPeakHour(beijingHour) {
	return beijingHour >= 9 && beijingHour < 12 || beijingHour >= 14 && beijingHour < 18;
}
/**
* 由时刻（epoch 毫秒）推断计费时段；时刻未知/非法时按高峰计（保守：未知
* 时刻不低估成本，与社区 dsh-usage-chart 的 tierAt 语义一致）。
* 周末（北京时间周六/周日）与中国法定节假日全天不区分峰谷，统一按低谷价
* （官方 2026-09-19 口径：调休上班的周末、法定节假日全天均按空闲时段计费；
* 调休上班日全部落在周末，故由周末分支覆盖，无需单列）。
* @param timeMs - Unix epoch 毫秒；null/undefined/NaN 视为未知。
*/
function tierAt(timeMs) {
	if (timeMs === null || timeMs === void 0 || !Number.isFinite(timeMs)) return "peak";
	return tierAtWithBounds(timeMs, TIER_BOUNDARY_MINUTES, true);
}
/**
* 按给定峰段边界判档：低谷日全天低谷；工作日分钟数落在任一 [b(i), b(i+1)) 峰段即为高峰。
* @param holidays - 是否把中国法定节假日并入低谷日。该官方口径只适用于 DeepSeek 按量分时；
*   智谱 Coding Plan 的积分口径未见节假日说明，故默认不启用，由调用点显式传入。
*/
function tierAtWithBounds(timeMs, bounds, holidays = false) {
	if (isBeijingWeekend(timeMs) || holidays && isBeijingHoliday(timeMs)) return "offPeak";
	const minute = Math.floor(beijingMillisOfDay(timeMs) / 6e4);
	for (let i = 0; i + 1 < bounds.length; i += 2) {
		const start = bounds[i] ?? 0;
		const end = bounds[i + 1] ?? 0;
		if (minute >= start && minute < end) return "peak";
	}
	return "offPeak";
}
/** 时刻是否落在北京时间周末（周六/周日）。 */
function isBeijingWeekend(timeMs) {
	const day = new Date(timeMs + 288e5).getUTCDay();
	return day === 0 || day === 6;
}
const CHINA_HOLIDAYS = new Set(officialHolidays);
/** 北京日期键 YYYYMMDD（与宿主时区无关）。 */
function beijingDateKey(timeMs) {
	return new Date(timeMs + 288e5).toISOString().slice(0, 10).replace(/-/g, "");
}
/** 时刻是否落在北京时间法定节假日（仅覆盖 {@link CHINA_HOLIDAYS} 内已收录的年份）。 */
function isBeijingHoliday(timeMs) {
	return CHINA_HOLIDAYS.has(beijingDateKey(timeMs));
}
/**
* 智谱 Coding Plan 的高峰边界（北京时间当日分钟）：工作日 14:00–18:00 为高峰，
* 额度按基础积分全额抵扣；其余时段（含周末全天）按基础积分 5 折抵扣。
*/
const ZHIPU_CODING_PLAN_BOUNDARY_MINUTES = [840, 1080];
/** 北京时间的当日毫秒数（0–86,400,000）。 */
function beijingMillisOfDay(timeMs) {
	return ((timeMs + 288e5) % 864e5 + 864e5) % 864e5;
}
/**
* 按给定峰段边界计算当前档位与距下一切换的时长（扫描结构与 tierCountdown 相同）。
* @param holidays - 是否把法定节假日并入低谷日（见 {@link tierAtWithBounds}）。
*/
function tierCountdownWithBounds(nowMs, bounds, holidays = false) {
	const tier = tierAtWithBounds(nowMs, bounds, holidays);
	const dayMs = beijingMillisOfDay(nowMs);
	const weeks = 1 + (holidays ? Math.floor(CHINA_HOLIDAYS.size / 5) : 0);
	for (let dayOffset = 0; dayOffset <= 7 * weeks; dayOffset++) {
		const dayStart = dayOffset * 864e5 - dayMs;
		for (const boundary of bounds) {
			const inMs = dayStart + boundary * 6e4;
			if (inMs <= 0) continue;
			if (tierAtWithBounds(nowMs + inMs, bounds, holidays) !== tier) return {
				tier,
				nextSwitchInMs: inMs
			};
		}
	}
	return {
		tier,
		nextSwitchInMs: Infinity
	};
}
/**
* 由会话当前模型与订阅状态推断峰谷窗口。DeepSeek 目录模型恒为按量分时；
* 智谱模型仅在持有 Z.ai Coding Plan（status ok）时适用积分分时——智谱按量价
* 全天统一，不涉及峰谷。其余模型（含未收录）返回 none：不显示档位、不提醒，
* 峰谷提示严格跟随当前对话实际使用的模型而非全局规则。
* @param modelKey - 当前会话最近一轮的计费目录键（归因模型 key）；无轮次时 undefined。
* @param hasZhipuPlan - 是否存在状态正常的 Z.ai Coding Plan 订阅。
* @returns 命中的峰谷窗口种类。
*/
function rateChannelOf(modelKey, hasZhipuPlan) {
	if (modelKey === void 0 || modelKey === "") return "none";
	const resolved = resolveCatalogKey(modelKey);
	const provider = modelCatalog().find((entry) => entry.key === resolved)?.provider;
	if (provider === "DeepSeek") return "deepseek-metered";
	if (hasZhipuPlan && provider === "智谱 AI") return "zhipu-coding-plan";
	return "none";
}
/** 按计费通道的峰谷倒计时：none 返回 null（调用方据此隐藏档位 UI 与切换预告）。 */
function channelCountdown(nowMs, channel) {
	switch (channel) {
		case "deepseek-metered": return tierCountdownWithBounds(nowMs, TIER_BOUNDARY_MINUTES, true);
		case "zhipu-coding-plan": return tierCountdownWithBounds(nowMs, ZHIPU_CODING_PLAN_BOUNDARY_MINUTES);
		case "none": return null;
	}
}
/**
* 内置目录与别名表的运行时注入态：数据本体在 src/builtin-catalog.ts（仅随 node
* 半构建发布）。宿主半区在插件 activate 时同步注入；客户端在 /api/billing/pricing
* 首次响应时注入。未注入时目录为空——计价消费方走 UNSEEDED_OTHER 兜底（不产生
* 费用），费率表渲染加载态，不视为错误。
*/
let builtinCatalog = [];
let builtinAliases = {};
/**
* 注入内置目录与别名表（两侧各调用一次：宿主 activate、客户端首个 pricing 响应）。
* 重复注入整体替换并重建归一化索引。
* @param catalog - 内置目录条目（BUILTIN_MODEL_CATALOG 全量）。
* @param aliases - 内置别名表（BUILTIN_MODEL_KEY_ALIASES 全量）。
*/
function applyBuiltinCatalog(catalog, aliases) {
	builtinCatalog = catalog;
	builtinAliases = aliases;
	canonIndexCache = void 0;
}
/** 内置目录当前快照：未注入为空数组（client 首帧前渲染加载态）。 */
function modelCatalog() {
	return builtinCatalog;
}
/** 内置别名表当前快照：未注入为空对象。 */
function modelKeyAliases() {
	return builtinAliases;
}
/** 未注入时的目录兜底条目：与内置 other 条目同价（零价，不计费）。 */
const UNSEEDED_OTHER = {
	key: "other",
	name: "其他模型",
	provider: "Custom",
	colorVar: "dsw-static-neutral-bluish-500",
	price: {
		currency: "CNY",
		input: 0,
		cacheHit: 0,
		cacheMiss: 0,
		output: 0
	}
};
/**
* 模型 id 归一化：小写、去括号附注（如 `gpt5.6 luna(go)` 只看主体）、再去所有
* 非字母数字分隔符（空格 / 横杠 / 点 / 下划线）。用于日志里的模型 id 与计费
* 目录键做宽松匹配，提升「大小写/分隔符差异导致未收录」的识别率。
* @param id - 原始模型 id（日志或目录键）。
* @returns 归一化键（字母数字小写串）。
*/
function canonModelId(id) {
	return String(id).toLowerCase().replace(/\([^)]*\)/g, "").replace(/[^a-z0-9]+/g, "");
}
/**
* 目录常量键的归一化索引：归一化键 → 真实计费键。只索引静态来源（内置目录、
* 别名表、dsh-spend 兜底键）；models.dev 补充条目是运行时注入，单独实时匹配。
* 惰性构建：注入前目录为空，构建无意义；每次 applyBuiltinCatalog 后重建。
*/
let canonIndexCache;
function canonIndex() {
	if (canonIndexCache !== void 0) return canonIndexCache;
	const map = /* @__PURE__ */ new Map();
	const add = (candidate, target) => {
		const canon = canonModelId(candidate);
		if (canon !== "" && !map.has(canon)) map.set(canon, target);
	};
	for (const entry of builtinCatalog) add(entry.key, entry.key);
	for (const [alias, key] of Object.entries(builtinAliases)) add(alias, key);
	for (const rate of FALLBACK_RATES) add(rate.key, rate.key);
	canonIndexCache = map;
	return map;
}
/**
* models.dev 补充条目的索引（归一化键 / 精确键各一份）：补充列表可达数千条，
* 聚合折叠每条事件都查一次（此前是逐元素跑正则归一化的线性扫描），索引把
* 单次查询降到 O(1)。惰性构建，`applyLivePricing` 替换数组后按引用失效重建。
*/
let extraIndexSource;
let extraCanonCache;
let extraKeyCache;
function buildExtraIndex() {
	if (extraIndexSource === liveExtraModels) return;
	const byCanon = /* @__PURE__ */ new Map();
	const byKey = /* @__PURE__ */ new Map();
	for (const item of liveExtraModels ?? []) {
		if (!byKey.has(item.key)) byKey.set(item.key, item);
		const canon = canonModelId(item.key);
		if (canon !== "" && !byCanon.has(canon)) byCanon.set(canon, item);
	}
	extraIndexSource = liveExtraModels;
	extraCanonCache = byCanon;
	extraKeyCache = byKey;
}
/** 补充条目的归一化键索引（宽松匹配日志模型 id）。 */
function extraModelByCanon() {
	buildExtraIndex();
	return extraCanonCache ?? /* @__PURE__ */ new Map();
}
/** 补充条目的精确键索引（目录键直查）。 */
function extraModelByKey() {
	buildExtraIndex();
	return extraKeyCache ?? /* @__PURE__ */ new Map();
}
/**
* 解析真实日志模型 id → 计费目录键。先精确别名映射（既有行为）；未命中时做
* 归一化匹配（忽略大小写/分隔符/括号附注），命中内置目录 / 别名目标 / 兜底键 /
* models.dev 补充键即返回其真实键；完全未知时保持原样（回退 other，不计费）。
* 供聚合层折叠与客户端渲染共用，两侧一致。
* @param id - 真实模型 id（日志里出现的形式）。
* @returns 计费目录键。
*/
/**
* 由一个未知模型 id 派生候选 id（仅当直接查全部未命中时才尝试）：
* - 剥离组织前缀（`deepseek/deepseek-v4-flash` → `deepseek-v4-flash`）；
* - 剥离尾部纯数字段（`deepseek-v4-flash-202605` / `-0731` → `deepseek-v4-flash`，
*   覆盖 TokenHub / 官方按日期滚动的快照 id）；
* - 剥离冒号分段：中转站路由前缀（`cn:deepseek-v4.1-flash` → `deepseek-v4.1-flash`）与
*   变体后缀（`deepseek-v4.1-flash:fast` → `deepseek-v4.1-flash`）——中转站
*   常按线路给模型加前缀（cn:/us:），网关常加变体后缀（:free / :1017），
*   这些形态此前一律落「未收录」记 0（issue #125）；
* - 两者组合派生。目录键本身（如 `mistral-large-2512`、`command-a-03-2025`）
*   在直接查就已命中，永不进入派生分支，不受剥段影响。
*
* 口径纪律：候选必须**原样**命中目录键（精确别名或归一化索引）才算数——剥段
* 只是找同一模型的另一种写法，不做「相近即认」的模糊猜测；剥完仍未命中就
* 保持原 id（回退 other，不计费）。
*/
function derivedKeyCandidates(id) {
	const out = [];
	const push = (value) => {
		if (value !== "" && !out.includes(value)) out.push(value);
	};
	const stripTrailingDigits = (value) => {
		let base = value;
		for (;;) {
			const next = base.replace(/[-_]\d{3,}$/u, "");
			if (next === base || next === "") return;
			base = next;
			push(base);
		}
	};
	const slash = id.lastIndexOf("/");
	if (slash > 0 && slash < id.length - 1) {
		const bare = id.slice(slash + 1);
		push(bare);
		stripTrailingDigits(bare);
	}
	const segments = id.split(/[:：]/u);
	if (segments.length > 1) {
		for (let i = 1; i < segments.length; i += 1) {
			const tail = segments.slice(i).join(":");
			push(tail);
			stripTrailingDigits(tail);
		}
		for (let i = 0; i < segments.length - 1; i += 1) {
			const head = segments.slice(i, segments.length - 1).join(":");
			push(head);
			stripTrailingDigits(head);
		}
	}
	stripTrailingDigits(id);
	return out;
}
function ownEntry(entries, key) {
	return entries && Object.hasOwn(entries, key) ? entries[key] : void 0;
}
/** 查一个候选 id（用户别名 → 内置别名 → 目录归一化 → models.dev 补充）；未命中返回 undefined。 */
function lookupCandidate(candidate) {
	const alias = ownEntry(userModelAliases, candidate) ?? ownEntry(modelKeyAliases(), candidate);
	if (alias !== void 0) return alias;
	const canon = canonModelId(candidate);
	if (canon === "") return void 0;
	const hit = canonIndex().get(canon);
	if (hit !== void 0) return hit;
	return extraModelByCanon().get(canon)?.key;
}
function resolveCatalogKey(id) {
	const exact = ownEntry(userModelAliases, id) ?? ownEntry(modelKeyAliases(), id) ?? id;
	if (exact === id) {
		const canon = canonModelId(id);
		if (canon !== "") {
			const hit = canonIndex().get(canon);
			if (hit !== void 0) return hit;
			const extraHit = extraModelByCanon().get(canon);
			if (extraHit !== void 0) return extraHit.key;
		}
		for (const candidate of derivedKeyCandidates(id)) {
			const hit = lookupCandidate(candidate);
			if (hit !== void 0) return hit;
		}
	}
	return exact;
}
/** 取一个计费键的实时单价（实时覆盖 > dsh-spend 官方价兜底）。 */
function livePriceOf(key) {
	const resolved = resolveCatalogKey(key);
	const live = ownEntry(livePrices, resolved);
	if (live !== void 0) return live;
	const fallback = FALLBACK_RATES.find((rate) => rate.key.toLowerCase() === resolved.toLowerCase());
	if (fallback === void 0) return void 0;
	return {
		input: fallback.input,
		cacheHit: fallback.cacheHit,
		output: fallback.output
	};
}
/** Lookup a model by its stats key; falls back to the generic `other` entry. */
function modelOf(key, { includeUserPrice = true } = {}) {
	const resolved = resolveCatalogKey(key);
	const found = modelCatalog().find((entry) => entry.key === resolved);
	const extra = extraModelByKey().get(resolved);
	const base = found ?? (extra !== void 0 ? extraEntryOf(extra) : modelCatalog().find((entry) => entry.key === "other") ?? UNSEEDED_OTHER);
	const user = includeUserPrice ? void 0 : void 0;
	if (user !== void 0) return {
		...base,
		userPriced: true,
		price: {
			currency: user.currency ?? "CNY",
			input: user.input,
			cacheHit: user.cacheHit,
			output: user.output,
			...user.offPeak !== void 0 ? { offPeak: user.offPeak } : {}
		}
	};
	const live = livePriceOf(resolved);
	if (live === void 0) return base;
	if (base.price.offPeak !== void 0) return base;
	const cacheWrite = base.price.cacheWrite !== void 0 && base.price.input > 0 ? live.input * (base.price.cacheWrite / base.price.input) : void 0;
	return {
		...base,
		price: {
			currency: "USD",
			input: live.input,
			cacheHit: live.cacheHit,
			output: live.output,
			...cacheWrite !== void 0 ? { cacheWrite } : {}
		}
	};
}
/** models.dev 补充条目转为目录条目：USD 直价（走汇率换算），无峰谷分档。 */
function extraEntryOf(extra) {
	return {
		key: extra.key,
		name: extra.name,
		provider: extra.provider,
		colorVar: "dsw-static-neutral-400",
		price: {
			currency: "USD",
			input: extra.price.input,
			cacheHit: extra.price.cacheHit,
			output: extra.price.output,
			...extra.price.cacheWrite !== void 0 ? { cacheWrite: extra.price.cacheWrite } : {}
		}
	};
}
/**
* 模型是否可计价：内置目录、models.dev 补充、或 dsh-spend 官方价兜底命中。
* 聚合层的计价闸门（目录外模型不产生费用，避免兜底档误估）。
*/
function isPriced(key) {
	const resolved = resolveCatalogKey(key);
	if (modelCatalog().some((entry) => entry.key === resolved)) return true;
	if (extraModelByKey().has(resolved)) return true;
	return FALLBACK_RATES.some((rate) => rate.key.toLowerCase() === resolved.toLowerCase());
}
/**
* 促销在 nowMs 是否生效：factor 必须落在 [0,1) 区间（0 = 活动期免费，issue #86），
* 截止时刻及之后视为过期；endsAtMs 缺省表示长期活动，在 factor 合法期间持续生效；
* startsAtMs 给出时，该时刻之前尚未开始（按刊例价计，不套折扣）。
* 导出供测试：纯函数。
* @param promo - 待判定的促销窗口。
* @param nowMs - 判定时刻（epoch ms）。
*/
function isPromoActive(promo, nowMs) {
	const expired = promo.endsAtMs !== void 0 && nowMs >= promo.endsAtMs;
	const notStarted = promo.startsAtMs !== void 0 && nowMs < promo.startsAtMs;
	return Number.isFinite(nowMs) && !expired && !notStarted && promo.factor >= 0 && promo.factor < 1;
}
/**
* 把限时促销折入条目单价：生效期内返回 price 主档与 offPeak 逐档乘折扣系数的
* 副本（某档在 promo.factors 有合法覆盖时用覆盖值，否则用 promo.factor），
* 其余字段原样保留；不在促销期（过期/未开始/factor 非法）原样返回。
* 幂等由调用方保证——计价与费率表显示各自只折一次，勿对已折价副本重复应用。
* @param entry - 目录条目（price 保持刊例价口径）。
* @param nowMs - 判定时刻（epoch ms）。
*/
function applyPromo(entry, nowMs) {
	const { promo } = entry;
	if (promo === void 0 || !isPromoActive(promo, nowMs)) return entry;
	const factorOf = (field) => {
		const perBand = promo.factors?.[field];
		return perBand !== void 0 && perBand >= 0 && perBand < 1 ? perBand : promo.factor;
	};
	const scaled = (band) => ({
		input: band.input * factorOf("input"),
		cacheHit: band.cacheHit * factorOf("cacheHit"),
		...band.cacheMiss !== void 0 ? { cacheMiss: band.cacheMiss * factorOf("cacheMiss") } : {},
		...band.cacheWrite !== void 0 ? { cacheWrite: band.cacheWrite * factorOf("cacheWrite") } : {},
		output: band.output * factorOf("output")
	});
	return {
		...entry,
		price: {
			...scaled(entry.price),
			currency: entry.price.currency,
			...entry.price.offPeak !== void 0 ? { offPeak: scaled(entry.price.offPeak) } : {}
		}
	};
}
/**
* Price one band's token usage in CNY. The stats `input` field is the TOTAL
* prompt tokens (cacheHit + cacheMiss), so billing splits it: the cache-hit
* share prices at the hit rate and the remaining share at the miss rate.
* Providers that report only disjoint buckets carry `cacheMiss` explicitly;
* otherwise the miss share is derived as `input - cacheHit`. Only USD-priced
* bands go through the exchange rate.
*
* 缓存写入单列（issue #123）：`cacheWrite` 是 `cacheMiss` 的子集，厂商对它
* 单独计价（`band.cacheWrite`，缺省按输入价）。拆分后普通未命中按
* `band.cacheMiss ?? band.input`、缓存写入按 `band.cacheWrite ?? band.input`
* ——`cacheWrite` 缺省时两者同价，与旧口径逐字一致。
*/
function priceBandCost(band, buckets, currency) {
	const missTotal = buckets.cacheMiss > 0 ? buckets.cacheMiss : Math.max(0, buckets.input - buckets.cacheHit);
	const write = Math.min(buckets.cacheWrite ?? 0, missTotal);
	const miss = missTotal - write;
	const hit = Math.min(buckets.cacheHit, buckets.input);
	const raw = (miss * (band.cacheMiss ?? band.input) + write * (band.cacheWrite ?? band.input) + hit * band.cacheHit + buckets.output * band.output) / 1e6;
	return currency === "USD" ? raw * currentRate() : raw;
}
/**
* Estimate the CNY cost of one model's token usage, mixing the peak and
* off-peak bands by the given peak share (flat-priced models cost the same in
* both bands).
*
* 计费维度是「缓存命中价 × 时段价」的交叉：每个时段档内部分别按缓存命中
* 价（cacheHit）与未命中价（input/cacheMiss）计价，两个时段档再按
* peakShare 混合。时段定义以北京时间为准（如 DeepSeek V4 高峰
* 09:00-12:00 / 14:00-18:00）。因聚合只有按日 token 量、没有请求级时间戳，
* 时段只能按比例估算，而非逐请求判定。
* @param entry - the catalog entry whose prices apply.
* @param buckets - token usage counts.
* @param peakShare - share of traffic in the peak band (0..1); defaults to {@link DEFAULT_PEAK_SHARE}.
* @returns the estimated cost in CNY.
*/
function computeCost(entry, buckets, peakShare = DEFAULT_PEAK_SHARE, nowMs = Date.now()) {
	const priced = applyPromo(entry, nowMs);
	const peak = priceBandCost(priced.price, buckets, priced.price.currency);
	const off = priced.price.offPeak === void 0 ? peak : priceBandCost(priced.price.offPeak, buckets, priced.price.currency);
	return peak * peakShare + off * (1 - peakShare);
}
/**
* v1 峰谷档判定（峰谷开闸起、周末全谷分界止）：不豁免周末——该时段官方
* 高峰时段为每天 9-12 / 14-18（周六日同样计峰）。仅用于历史事件计费；
* 「当前时刻」的档位（提醒/时段条/费率展示）一律走 {@link tierAt} 现行规则。
*/
function tariffV1At(timeMs) {
	return isPeakHour((new Date(timeMs).getUTCHours() + 8) % 24) ? "peak" : "offPeak";
}
/** 按事件时刻生效的峰谷档位判定（v1 规则切换分界与现行周末全谷口径一致）。 */
function effectiveTierAt(timeMs) {
	return timeMs < WEEKEND_OFFPEAK_START_MS ? tariffV1At(timeMs) : tierAt(timeMs);
}
/**
* 按调用时刻精确判定高峰/空闲档并计价（P0-1：替代固定比例混合）。时刻未知
* （null/NaN，理论不发生在真实事件流）时回退 {@link DEFAULT_PEAK_SHARE} 混合，
* 保持旧语义不低估。平档模型（无 offPeak）两个时段同价。限时促销与峰谷档
* 同口径：按事件时刻判定该笔流量当时享受的单价。
*
* 历史正确性（按变更节点分段适用规则，不统一套现行价重算历史）：
* - 早于 {@link PEAK_ERA_START_MS} 的事件按当时官方基础价
*   （{@link LEGACY_DEEPSEEK_BANDS}）计费；
* - 峰谷开闸至 {@link WEEKEND_OFFPEAK_START_MS} 之间按 v1 规则（周末不豁免，
*   周六日 9-12 / 14-18 计峰）；
* - 周末全谷分界起按现行规则（{@link tierAt}，周六日全天低谷）。
* @param entry - the catalog entry whose prices apply.
* @param buckets - token usage counts.
* @param timeMs - the call's wall-clock time (epoch ms); null falls back to the peak-share mix.
* @param peakShare - fallback mix used only when `timeMs` is missing.
* @returns the estimated cost in CNY（USD 计价模型已按当前汇率折算）。
*/
function computeCostAt(entry, buckets, timeMs, peakShare = DEFAULT_PEAK_SHARE, tierOverride) {
	if (timeMs === null || timeMs === void 0 || !Number.isFinite(timeMs)) return computeCost(entry, buckets, peakShare);
	const priced = applyPromo(entry, timeMs);
	const legacy = timeMs < PEAK_ERA_START_MS && entry.userPriced !== true ? LEGACY_DEEPSEEK_BANDS[entry.key] : void 0;
	if (legacy !== void 0) return priceBandCost(legacy, buckets, "CNY");
	const repriced = timeMs < FLASH_REPRICE_MS && entry.userPriced !== true ? FLASH_REPRICED_OFFPEAK[entry.key] : void 0;
	if (repriced !== void 0) return priceBandCost((tierOverride ?? effectiveTierAt(timeMs)) === "peak" ? {
		input: repriced.input * 2,
		cacheHit: repriced.cacheHit * 2,
		output: repriced.output * 2
	} : repriced, buckets, "CNY");
	if (priced.price.offPeak === void 0) return priceBandCost(priced.price, buckets, priced.price.currency);
	if (entry.tierSemantics === "latency") {
		const peak = priceBandCost(priced.price, buckets, priced.price.currency);
		const off = priceBandCost(priced.price.offPeak, buckets, priced.price.currency);
		return peak * peakShare + off * (1 - peakShare);
	}
	return priceBandCost((tierOverride ?? effectiveTierAt(timeMs)) === "peak" ? priced.price : priced.price.offPeak, buckets, priced.price.currency);
}
/**
* Format an amount with adaptive precision and the given currency symbol.
* @param amount - the amount (CNY by default; pass `usd` for dollar display).
* @param currency - display currency; default `cny`.
*/
function formatMoney(amount, currency = "cny") {
	const value = Number(amount);
	const symbol = currency === "usd" ? "$" : currency === "eur" ? "€" : "¥";
	if (!Number.isFinite(value)) return `${symbol}0`;
	if (value <= 0) return `${symbol}0`;
	if (value >= 1e3) return `${symbol}${value.toFixed(0)}`;
	if (value >= 10) return `${symbol}${value.toFixed(1)}`;
	if (value >= .1) return `${symbol}${value.toFixed(2)}`;
	return `${symbol}${value.toFixed(3)}`;
}
/** 本机时区里日期键 `day` 的 00:00（毫秒；无效日期返回 NaN）。只用于日键本就属于本机时区的场合——服务端进程就是宿主。 */
function localDayStartMs(day) {
	return (/* @__PURE__ */ new Date(`${day}T00:00:00`)).getTime();
}
/**
* 取某个日键内北京时间 `beijingHour`:00 的毫秒时间戳（起点无效返回 NaN）。
* `dayStartMs` 是这个日键在**它所属的时区**里的 00:00：宿主的日键在浏览器里用
* `period.ts` 的 `billingDayStartMs(zone, day)`，本机时区的日键用 {@link localDayStartMs}。
* 起点不要在这里按浏览器本地时区现取——不带偏移的日期时间串按浏览器本地时区解析，
* 远程访问时探针会落到别的日子。
*/
function dayProbeMs(dayStartMs, beijingHour) {
	if (!Number.isFinite(dayStartMs)) return NaN;
	const period = 864e5;
	const phase = (beijingHour - 8) * 36e5;
	return phase + Math.ceil((dayStartMs - phase) / period) * period;
}
/** Format a large token count with B/M/K suffix. */
function formatTokens(value) {
	if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
	if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
	if (value >= 1e3) return `${(value / 1e3).toFixed(0)}K`;
	return String(value);
}
//#endregion
//#region lib/types/peak-ledger.js
function scheduleTier(schedule, source, entry, model, time) {
	if (!schedule || !source || entry.key !== model || entry.provider !== "DeepSeek" || !entry.price.offPeak || entry.tierSemantics === "latency") return void 0;
	const rule = schedule.rule(source, model, time);
	return rule && customTier(time, rule);
}
/** Old site buckets lack raw provider ids. Only trust the historical routing fingerprint
* when its (unescaped) alias/origin fields can be decoded without ambiguity. */
function legacyScheduleSource(fingerprint) {
	const parts = fingerprint?.split("|");
	if (parts?.length !== 7) return () => false;
	const accountIds = /* @__PURE__ */ new Set(["deepseek-account"]);
	const recordedSites = /* @__PURE__ */ new Set();
	const protectedSites = /* @__PURE__ */ new Set();
	for (const pair of parts[2].split(",").filter(Boolean)) {
		const match = /^([\w.-]+)=([\w.-]+)$/.exec(pair);
		if (!match) return () => false;
		if (accountRoute(match[1])) accountIds.add(match[2].toLowerCase());
	}
	for (const pair of parts[6].split(",").filter(Boolean)) {
		const match = /^([\w.-]+)=(https?:\/\/[^,|]+)$/i.exec(pair);
		if (!match) return () => false;
		try {
			const origin = new URL(match[2]).origin;
			recordedSites.add(`site:${origin}`);
			if (accountIds.has(match[1].toLowerCase())) protectedSites.add(`site:${origin}`);
		} catch {
			return () => false;
		}
	}
	return (site) => validSource(site) && (site.startsWith("direct:") ? !accountIds.has(site.slice(7).toLowerCase()) : recordedSites.has(site) && !protectedSites.has(site));
}
const tokenFields = [
	"input",
	"output",
	"cacheHit",
	"cacheMiss",
	"cacheWrite"
];
const emptyTokens = () => ({
	input: 0,
	output: 0,
	cacheHit: 0,
	cacheMiss: 0,
	cacheWrite: 0
});
function addTokens(target, cell, sign = 1) {
	for (const field of tokenFields) target[field] += sign * (cell[field] ?? 0);
}
const emptyPrice = () => ({
	cost: 0,
	inputCost: 0,
	outputCost: 0,
	peakCost: 0,
	offCost: 0
});
function addPrice(target, price) {
	target.cost += price.cost;
	target.inputCost += price.inputCost;
	target.outputCost += price.outputCost;
	target.peakCost += price.peakCost;
	target.offCost += price.offCost;
}
function priceLedgerTokens(entry, cell, day, schedule, source) {
	const result = emptyPrice();
	for (const [hour, share] of [[10, DEFAULT_PEAK_SHARE], [20, .5]]) {
		const time = dayProbeMs(localDayStartMs(day), hour);
		const override = Number.isFinite(time) ? scheduleTier(schedule, source, entry, entry.key, time) : void 0;
		const cost = computeCostAt(entry, cell, time, void 0, override) * share;
		const output = computeCostAt(entry, {
			...emptyTokens(),
			output: cell.output
		}, time, void 0, override) * share;
		result.cost += cost;
		result.outputCost += output;
		result.inputCost += cost - output;
		if (entry.tierSemantics !== "latency") {
			if ((override ?? tierAt(time)) === "peak") result.peakCost += cost;
			else result.offCost += cost;
		}
	}
	return result;
}
//#endregion
//#region lib/types/builtin-catalog.js
/**
* Built-in catalog of mainstream models, priced from official price pages
* and first-party listings on models.dev. Domestic providers are OpenAI-API
* compatible and publish RMB prices directly; overseas providers publish USD
* and convert through the exchange rate at estimate time. Retired models
* (GPT-4o family, GLM-4.x-lite, older Qwen) are deliberately absent. DeepSeek
* keys match the harness stats file so real usage prices from the catalog;
* unknown keys fall back to `other`.
*
* 2026-10-23 扩容：补录一手厂商当前在售模型 129 条（OpenAI GPT-5.x / 4.1 /
* o 系列 / Daybreak、Anthropic 4.5 代、Google Gemini 2.5-4 代、xAI Grok 4.20、
* Meta Muse、Mistral 全系、Cohere Command 变体、智谱 4.5/4.5V/4.6V/4.7-FlashX、
* 阿里 Qwen3.x、月之暗面 Kimi K2 代、MiniMax M2 代、小米 MiMo 2.5 UltraSpeed、
* 字节豆包 1.8/1.6 系、阶跃 Step 5）。补录条目的价取 models.dev 实时目录
* （2026-10-23 快照）：海外厂商取原生 USD；国内厂商优先取官方 CN 价
* （models.dev 的 -cn 目录），该目录缺项时按 USD 价 × 汇率折算。既有条目一律
* 不动——存量价格的更正走独立的调价节点，不与扩容混在一起。
*
* 2026-11-04 扩容：补录腾讯混元 TokenHub 官方在售的 6 条新条目——Hy4 正式版
* （2026-11-03 上线，刊例价 ¥6/¥0.3/¥18，与 Preview 同价；官方同期公布「按
* 目录价格 5 折结算至 2026-12-31 23:59:59（北京时间）」的限时折扣，按 promo
* 建模：刊例价留在 price 表，折扣只在计价/显示出口折算）与混元 MT2-Pro/Plus/
* Lite、Role-Latest/Role 两个系列（翻译与角色扮演专用模型，无缓存命中档）。
* 价源 = 腾讯云 TokenHub「模型价格」页（2026-11-04 更新）的官方 CN 价。
* Hy4 preview 条目与其价格一律不动——同 id 不同模型的收录不构成调价。
*
* 2026-11-16 扩容：补录腾讯混元 TokenHub 新上架的 **Hy4 flash**（官方 id
* `hy4-flash`，刊例价 ¥0.5 / ¥0.02（缓存命中）/ ¥2 每百万 token；官方价目页
* 2026-11-16 更新）。价源 = 腾讯云 TokenHub「模型价格」页的官方 CN 价
* （models.dev 实时目录尚无该模型条目，国内厂商按官方 CN 价优先的价源口径取
* 官方价，不做 USD 折算）。官方同期挂出限时折扣：**自该说明发布之日起至
* 2026-11-30 12:00:00（北京时间）按目录价格的 50% 结算** —— 刊例价留在 price
* 表，折扣按 promo 建模（只在计价/显示出口折算）。折扣起点取官方价目页
* 「最近更新时间」2026-11-16 12:15:30（北京时间）——这是本仓能取证的该说明上线
* 时刻，官方未给出更早的明确日期，故不向前追溯（promo 起点规则同 Hy4）。
* 本批只加新条目：既有 Hy4 / Hy4 preview 条目的价格与折扣窗口一律不动
* （本次官方价目页上 Hy4 仍是 ¥6/¥0.3/¥18，与目录现状逐字一致，不构成调价）。
*
* Time-of-day billing (peak/off-peak) is now real: DeepSeek V4 officially
* splits peak (09:00-12:00 / 14:00-18:00 Beijing) at 2x the off-peak rate
* from 2026-08-17, and Gemini's Flex tier discounts spare-capacity traffic.
*/
/** DeepSeek 官方高峰时段说明（峰谷分时计费目录条目共用）。 */
const DEEPSEEK_PEAK_HOURS = "09:00-12:00 / 14:00-18:00";
const GEMINI_PEAK_HOURS = "Standard / Flex";
/**
* 厂商「缓存写入」加价系数（issue #123）：厂商对「把内容写入缓存」按输入价的
* 倍数单独计费，models.dev 原生字段 `cache_write` 即该倍率。
* 2026-11-14 核对 models.dev 实时目录：OpenAI 11/11 恒为 125%、Anthropic 18/18
* 恒为 125%、百炼（阿里通义）约 125%（`qwen3.8-flash` 例外 156%）。
* 未列的厂商不落数值 → 缓存写入按输入价计（DeepSeek、月之暗面等本就不单列
* 缓存写入费，与旧口径逐字一致；MiniMax 高速档倍率不恒定，故不给规则）。
*/
const CACHE_WRITE_FACTORS = {
	"OpenAI": 1.25,
	"Anthropic": 1.25,
	"阿里通义": 1.25
};
/** 条目内官方「显式缓存创建」价（extraRows 行标签）——厂商公布的缓存写入单价。 */
const CACHE_WRITE_ROW_LABEL = "显式缓存创建";
/** 单价取整到 6 位小数：消除浮点乘法的尾数噪声（0.3 × 1.25 = 0.375 而非 0.37499…）。 */
function roundUnitPrice(value) {
	return Number(value.toFixed(6));
}
/**
* 给目录条目补出缓存写入单价（issue #123）：条目自带官方「显式缓存创建」价时
* 以官方值为准（百炼各档比例不恒定），否则按厂商加价系数从输入价派生；
* 两者皆无 → 不落该字段，计价回退按输入价（与旧口径一致）。
* 只动主档：分时计价（offPeak）目前只有 DeepSeek，其缓存写入本就按输入价。
*/
function withCacheWritePrice(entry) {
	if (entry.price.cacheWrite !== void 0) return entry;
	const official = entry.extraRows?.find((row) => row.label === CACHE_WRITE_ROW_LABEL)?.input;
	if (official !== void 0 && official > 0) return {
		...entry,
		price: {
			...entry.price,
			cacheWrite: official
		}
	};
	const factor = CACHE_WRITE_FACTORS[entry.provider];
	if (factor === void 0 || !(entry.price.input > 0)) return entry;
	return {
		...entry,
		price: {
			...entry.price,
			cacheWrite: roundUnitPrice(entry.price.input * factor)
		}
	};
}
/**
* 内置计费目录（导出态）：在原始条目上派生缓存写入单价（issue #123），
* 使「缓存写入」成为独立计价维度——厂商对写入缓存单独计价时（OpenAI/
* Anthropic/百炼），缓存写入 token 不再按普通输入价估算。
*/
const BUILTIN_MODEL_CATALOG = [
	{
		key: "flash",
		name: "DeepSeek V4.1 Flash",
		provider: "DeepSeek",
		colorVar: "ds-blue",
		price: {
			currency: "CNY",
			input: 2,
			cacheHit: .04,
			output: 8,
			offPeak: {
				input: 1,
				cacheHit: .02,
				output: 4
			}
		},
		peakHours: DEEPSEEK_PEAK_HOURS
	},
	{
		key: "flash-vision-exp",
		name: "DeepSeek V4 Flash Vision (Exp)",
		provider: "DeepSeek",
		colorVar: "ds-blue",
		retired: true,
		price: {
			currency: "CNY",
			input: 2,
			cacheHit: .04,
			output: 8,
			offPeak: {
				input: 1,
				cacheHit: .02,
				output: 4
			}
		},
		peakHours: DEEPSEEK_PEAK_HOURS
	},
	{
		key: "pro",
		name: "DeepSeek V4 Pro",
		provider: "DeepSeek",
		colorVar: "dsw-static-deepseek-500",
		price: {
			currency: "CNY",
			input: 9,
			cacheHit: .3,
			output: 27,
			offPeak: {
				input: 4.5,
				cacheHit: .15,
				output: 13.5
			}
		},
		peakHours: DEEPSEEK_PEAK_HOURS
	},
	{
		key: "glm",
		name: "GLM-5.2",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "CNY",
			input: 8,
			cacheHit: 2,
			output: 28
		}
	},
	{
		key: "glm-5.3",
		name: "GLM-5.3",
		provider: "智谱 AI",
		colorVar: "ds-blue",
		price: {
			currency: "CNY",
			input: 8,
			cacheHit: 2,
			output: 28
		}
	},
	{
		key: "glm-5.3-flash",
		name: "GLM-5.3-Flash",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-300",
		price: {
			currency: "CNY",
			input: .8,
			cacheHit: .23,
			output: 2.8
		},
		promo: {
			factor: .5,
			endsAtMs: Date.UTC(2026, 8, 8, 16, 0, 0),
			note: "限时 5 折"
		}
	},
	{
		key: "glm-5.3-flashx",
		name: "GLM-5.3-FlashX",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-300",
		price: {
			currency: "CNY",
			input: 2,
			cacheHit: .57,
			output: 7
		}
	},
	{
		key: "glm-5.3-flashx-legal",
		name: "GLM-5.3-FlashX-Legal",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-300",
		price: {
			currency: "CNY",
			input: 2,
			cacheHit: .57,
			output: 7
		}
	},
	{
		key: "glm-4.6",
		name: "GLM-4.6",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-400",
		price: {
			currency: "CNY",
			input: 4,
			cacheHit: .8,
			output: 16
		}
	},
	{
		key: "glm-4.5-air",
		name: "GLM-4.5-Air",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-300",
		price: {
			currency: "CNY",
			input: .8,
			cacheHit: .16,
			output: 2
		}
	},
	{
		key: "glm-4.7",
		name: "GLM-4.7",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-400",
		price: {
			currency: "CNY",
			input: 4,
			cacheHit: 1,
			output: 16
		},
		estimated: true
	},
	{
		key: "glm-5-turbo",
		name: "GLM-5-Turbo",
		provider: "智谱 AI",
		colorVar: "ds-blue",
		price: {
			currency: "CNY",
			input: 5,
			cacheHit: 1.2,
			output: 22
		}
	},
	{
		key: "glm-5.1",
		name: "GLM-5.1",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "CNY",
			input: 6,
			cacheHit: 1.3,
			output: 24
		}
	},
	{
		key: "glm-5v-turbo",
		name: "GLM-5V-Turbo",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-300",
		price: {
			currency: "CNY",
			input: 5,
			cacheHit: 1.2,
			output: 22
		}
	},
	{
		key: "qwen4-max",
		name: "Qwen4 Max",
		provider: "阿里通义",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "CNY",
			input: 10,
			cacheHit: .5,
			output: 30
		}
	},
	{
		key: "qwen-3.8-max",
		name: "Qwen3.8 Max",
		provider: "阿里通义",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "CNY",
			input: 12,
			cacheHit: 1.5,
			output: 36
		},
		extraRows: [
			{
				label: "显式缓存创建",
				input: 15
			},
			{
				label: "显式缓存命中",
				input: 1
			},
			{
				label: "Batch File",
				input: 6,
				output: 18,
				note: "长期半价"
			},
			{
				label: "Batch Chat",
				input: 12,
				output: 36,
				note: "与标准价一致"
			}
		]
	},
	{
		key: "qwen-3.8-flash",
		name: "Qwen3.8 Flash",
		provider: "阿里通义",
		colorVar: "dsw-static-blue-400",
		price: {
			currency: "CNY",
			input: .8,
			cacheHit: .1,
			output: 2.7
		},
		extraRows: [{
			label: "显式缓存创建",
			input: 1.25
		}, {
			label: "显式缓存命中",
			input: .1
		}]
	},
	{
		key: "qwen-3.8-27b",
		name: "Qwen3.8 27B",
		provider: "阿里通义",
		colorVar: "dsw-static-blue-300",
		price: {
			currency: "CNY",
			input: 3,
			cacheHit: .6,
			output: 12
		}
	},
	{
		key: "qwen-max",
		name: "Qwen3.7-Max",
		provider: "阿里通义",
		colorVar: "dsw-static-blue-300",
		price: {
			currency: "CNY",
			input: 12,
			cacheHit: 1.2,
			output: 36
		},
		promo: {
			factor: .5,
			note: "限时 5 折"
		},
		extraRows: [
			{
				label: "显式缓存创建",
				input: 15
			},
			{
				label: "显式缓存命中",
				input: 1.2
			},
			{
				label: "Batch File",
				input: 6,
				output: 18,
				note: "长期半价"
			},
			{
				label: "Batch Chat",
				input: 12,
				output: 36,
				note: "与标准价一致"
			}
		]
	},
	{
		key: "qwen-plus",
		name: "Qwen3.5-Plus",
		provider: "阿里通义",
		colorVar: "ds-blue",
		price: {
			currency: "CNY",
			input: .8,
			cacheHit: .08,
			output: 4.8
		},
		extraRows: [
			{
				label: "显式缓存创建",
				input: 1
			},
			{
				label: "显式缓存命中",
				input: .08
			},
			{
				label: "Batch File",
				input: .4,
				output: 2.4,
				note: "长期半价"
			},
			{
				label: "Batch Chat",
				input: .8,
				output: 4.8,
				note: "与标准价一致"
			}
		]
	},
	{
		key: "qwen-flash",
		name: "Qwen3.5-Flash",
		provider: "阿里通义",
		colorVar: "dsw-static-blue-400",
		price: {
			currency: "CNY",
			input: .2,
			cacheHit: .02,
			output: 2
		},
		extraRows: [{
			label: "显式缓存创建",
			input: .25
		}, {
			label: "显式缓存命中",
			input: .02
		}]
	},
	{
		key: "doubao",
		name: "Doubao Seed-2.0 Pro",
		provider: "字节豆包",
		colorVar: "ds-red",
		price: {
			currency: "CNY",
			input: 3.2,
			cacheHit: .64,
			output: 16
		}
	},
	{
		key: "doubao-mini",
		name: "Doubao Seed-2.0 Mini",
		provider: "字节豆包",
		colorVar: "dsw-static-red-300",
		price: {
			currency: "CNY",
			input: .2,
			cacheHit: .04,
			output: 2
		}
	},
	{
		key: "doubao-1.6",
		name: "Doubao Seed-1.6",
		provider: "字节豆包",
		colorVar: "dsw-static-red-400",
		price: {
			currency: "CNY",
			input: .8,
			cacheHit: 0,
			output: 8
		}
	},
	{
		key: "doubao-seed-evolving",
		name: "Doubao-Seed-Evolving",
		provider: "字节豆包",
		colorVar: "ds-red",
		price: {
			currency: "CNY",
			input: 6,
			cacheHit: 1.2,
			output: 30
		}
	},
	{
		key: "doubao-seed-2.1-pro",
		name: "Doubao Seed-2.1 Pro",
		provider: "字节豆包",
		colorVar: "dsw-static-red-400",
		price: {
			currency: "CNY",
			input: 6,
			cacheHit: 1.2,
			output: 30
		}
	},
	{
		key: "doubao-seed-2.1-turbo",
		name: "Doubao Seed-2.1 Turbo",
		provider: "字节豆包",
		colorVar: "dsw-static-red-300",
		price: {
			currency: "CNY",
			input: 3,
			cacheHit: .6,
			output: 15
		}
	},
	{
		key: "doubao-seed-2.1-lite",
		name: "Doubao Seed-2.1 Lite",
		provider: "字节豆包",
		colorVar: "dsw-static-red-300",
		price: {
			currency: "CNY",
			input: .8,
			cacheHit: .16,
			output: 2.7
		}
	},
	{
		key: "kimi",
		name: "Kimi K2.7 Code",
		provider: "月之暗面",
		colorVar: "dsw-static-neutral-bluish-700",
		price: {
			currency: "CNY",
			input: 6.5,
			cacheHit: 1.3,
			output: 27
		}
	},
	{
		key: "kimi-k2.7-hs",
		name: "Kimi K2.7 Code HighSpeed",
		provider: "月之暗面",
		colorVar: "dsw-static-neutral-bluish-600",
		price: {
			currency: "CNY",
			input: 13,
			cacheHit: 2.6,
			output: 54
		}
	},
	{
		key: "kimi-k2.6",
		name: "Kimi K2.6",
		provider: "月之暗面",
		colorVar: "dsw-static-neutral-bluish-500",
		price: {
			currency: "CNY",
			input: 6.5,
			cacheHit: 1.1,
			output: 27
		}
	},
	{
		key: "kimi-k3",
		name: "Kimi K3",
		provider: "月之暗面",
		colorVar: "dsw-static-neutral-bluish-500",
		price: {
			currency: "CNY",
			input: 20,
			cacheHit: 2,
			output: 100
		}
	},
	{
		key: "kimi-k3.1-pro",
		name: "Kimi K3.1 Pro",
		provider: "月之暗面",
		colorVar: "dsw-static-neutral-bluish-700",
		price: {
			currency: "CNY",
			input: 13,
			cacheHit: 1.3,
			output: 68
		}
	},
	{
		key: "kimi-k3.1-pro-highspeed",
		name: "Kimi K3.1 Pro Highspeed",
		provider: "月之暗面",
		colorVar: "dsw-static-neutral-bluish-600",
		price: {
			currency: "CNY",
			input: 26,
			cacheHit: 1.3,
			output: 136
		}
	},
	{
		key: "mimo-v2.6-pro",
		name: "MiMo V2.6 Pro",
		provider: "小米",
		colorVar: "dsw-static-green-400",
		price: {
			currency: "CNY",
			input: 3,
			cacheHit: .025,
			output: 6
		}
	},
	{
		key: "mimo-v2.6-flash",
		name: "MiMo V2.6 Flash",
		provider: "小米",
		colorVar: "dsw-static-green-400",
		price: {
			currency: "CNY",
			input: 1,
			cacheHit: .02,
			output: 2
		}
	},
	{
		key: "mimo-v2.6-pro-ultraspeed",
		name: "MiMo V2.6 Pro UltraSpeed",
		provider: "小米",
		colorVar: "dsw-static-green-400",
		price: {
			currency: "CNY",
			input: 30,
			cacheHit: .25,
			output: 60
		}
	},
	{
		key: "mimo-v2.5",
		name: "MiMo V2.5",
		provider: "小米",
		colorVar: "dsw-static-green-400",
		price: {
			currency: "CNY",
			input: 1,
			cacheHit: .02,
			output: 2
		}
	},
	{
		key: "mimo-v2.5-pro",
		name: "MiMo V2.5 Pro",
		provider: "小米",
		colorVar: "dsw-static-green-400",
		price: {
			currency: "CNY",
			input: 3,
			cacheHit: .025,
			output: 6
		}
	},
	{
		key: "mimo-v2.5-pro-ultraspeed",
		name: "MiMo V2.5 Pro UltraSpeed",
		provider: "小米",
		colorVar: "dsw-static-green-400",
		price: {
			currency: "CNY",
			input: 8.86,
			cacheHit: .073,
			output: 17.72
		}
	},
	{
		key: "minimax",
		name: "MiniMax-M3",
		provider: "MiniMax",
		colorVar: "ds-amber",
		price: {
			currency: "CNY",
			input: 2.1,
			cacheHit: .42,
			output: 8.4
		}
	},
	{
		key: "minimax-m2.7",
		name: "MiniMax-M2.7",
		provider: "MiniMax",
		colorVar: "dsw-static-amber-400",
		price: {
			currency: "CNY",
			input: 2.1,
			cacheHit: .42,
			output: 8.4
		}
	},
	{
		key: "minimax-m2.7-highspeed",
		name: "MiniMax-M2.7-highspeed",
		provider: "MiniMax",
		colorVar: "ds-amber",
		price: {
			currency: "CNY",
			input: 4.2,
			cacheHit: .42,
			output: 16.8
		}
	},
	{
		key: "minimax-m3.1-flash",
		name: "MiniMax-M3.1-Flash",
		provider: "MiniMax",
		colorVar: "ds-amber",
		price: {
			currency: "CNY",
			input: 1,
			cacheHit: .1,
			output: 4
		}
	},
	{
		key: "minimax-m3.1-flash-preview",
		name: "MiniMax M3.1 Flash Preview",
		provider: "MiniMax",
		colorVar: "ds-amber",
		price: {
			currency: "CNY",
			input: 2.1,
			cacheHit: .42,
			output: 8.4
		}
	},
	{
		key: "minimax-m2.1",
		name: "MiniMax-M2.1",
		provider: "MiniMax",
		colorVar: "ds-amber",
		price: {
			currency: "CNY",
			input: 2.13,
			cacheHit: .21,
			output: 8.52
		}
	},
	{
		key: "minimax-m2.5",
		name: "MiniMax-M2.5",
		provider: "MiniMax",
		colorVar: "ds-amber",
		price: {
			currency: "CNY",
			input: 2.13,
			cacheHit: .21,
			output: 8.52
		}
	},
	{
		key: "minimax-m2.5-highspeed",
		name: "MiniMax-M2.5-highspeed",
		provider: "MiniMax",
		colorVar: "ds-amber",
		price: {
			currency: "CNY",
			input: 4.26,
			cacheHit: .21,
			output: 17.04
		}
	},
	{
		key: "u2-flash",
		name: "U2 Flash",
		provider: "云知声",
		colorVar: "dsw-static-violet-400",
		price: {
			currency: "CNY",
			input: 1,
			cacheHit: .2,
			output: 2
		},
		promo: {
			factor: 0,
			endsAtMs: Date.UTC(2026, 9, 31, 16, 0, 0),
			note: "限时免费至 2026-10-31"
		}
	},
	{
		key: "u2",
		name: "Unisound U2",
		provider: "云知声",
		colorVar: "dsw-static-violet-400",
		price: {
			currency: "CNY",
			input: 1,
			cacheHit: .2,
			output: 2
		}
	},
	{
		key: "u2-med",
		name: "U2-Med",
		provider: "云知声",
		colorVar: "dsw-static-violet-400",
		price: {
			currency: "CNY",
			input: 8,
			cacheHit: 2,
			output: 28
		}
	},
	{
		key: "ernie",
		name: "ERNIE-5.1",
		provider: "百度文心",
		colorVar: "dsw-static-blue-300",
		price: {
			currency: "CNY",
			input: 4,
			cacheHit: .4,
			output: 18
		}
	},
	{
		key: "hunyuan",
		name: "混元 Hy3",
		provider: "腾讯混元",
		colorVar: "dsw-static-amber-400",
		price: {
			currency: "CNY",
			input: 1,
			cacheHit: .25,
			output: 4
		}
	},
	{
		key: "hunyuan-hy4-preview",
		name: "混元 Hy4 Preview",
		provider: "腾讯混元",
		colorVar: "dsw-static-amber-400",
		price: {
			currency: "CNY",
			input: 6,
			cacheHit: .3,
			output: 18
		}
	},
	{
		key: "hunyuan-hy4",
		name: "混元 Hy4",
		provider: "腾讯混元",
		colorVar: "dsw-static-amber-400",
		price: {
			currency: "CNY",
			input: 6,
			cacheHit: .3,
			output: 18
		},
		promo: {
			factor: .5,
			startsAtMs: Date.UTC(2026, 10, 2, 16, 0, 0),
			endsAtMs: Date.UTC(2026, 11, 31, 15, 59, 59),
			note: "限时 5 折至 2026-12-31"
		}
	},
	{
		key: "hunyuan-hy4-flash",
		name: "混元 Hy4 flash",
		provider: "腾讯混元",
		colorVar: "dsw-static-amber-400",
		price: {
			currency: "CNY",
			input: .5,
			cacheHit: .02,
			output: 2
		},
		promo: {
			factor: .5,
			startsAtMs: Date.UTC(2026, 10, 16, 4, 15, 30),
			endsAtMs: Date.UTC(2026, 10, 30, 4, 0, 0),
			note: "限时 5 折至 2026-11-30 12:00"
		}
	},
	{
		key: "hy-mt2-pro",
		name: "混元 MT2-Pro",
		provider: "腾讯混元",
		colorVar: "dsw-static-amber-300",
		price: {
			currency: "CNY",
			input: .5,
			cacheHit: 0,
			output: 2
		}
	},
	{
		key: "hy-mt2-plus",
		name: "混元 MT2-Plus",
		provider: "腾讯混元",
		colorVar: "dsw-static-amber-300",
		price: {
			currency: "CNY",
			input: .5,
			cacheHit: 0,
			output: 2
		}
	},
	{
		key: "hy-mt2-lite",
		name: "混元 MT2-Lite",
		provider: "腾讯混元",
		colorVar: "dsw-static-amber-300",
		price: {
			currency: "CNY",
			input: .3,
			cacheHit: 0,
			output: 1.2
		}
	},
	{
		key: "hunyuan-role-latest",
		name: "混元 Role-Latest",
		provider: "腾讯混元",
		colorVar: "dsw-static-amber-300",
		price: {
			currency: "CNY",
			input: 2.4,
			cacheHit: 0,
			output: 9.6
		}
	},
	{
		key: "hy-role",
		name: "混元 Role",
		provider: "腾讯混元",
		colorVar: "dsw-static-amber-300",
		price: {
			currency: "CNY",
			input: 2.4,
			cacheHit: 0,
			output: 9.6
		}
	},
	{
		key: "hunyuan-t1",
		name: "混元 T1",
		provider: "腾讯混元",
		colorVar: "dsw-static-amber-300",
		price: {
			currency: "CNY",
			input: 1,
			cacheHit: .1,
			output: 4
		}
	},
	{
		key: "yi",
		name: "Yi-Lightning",
		provider: "零一万物",
		colorVar: "ds-green",
		price: {
			currency: "CNY",
			input: .99,
			cacheHit: .1,
			output: .99
		}
	},
	{
		key: "step",
		name: "Step 3.7 Flash",
		provider: "阶跃星辰",
		colorVar: "dsw-static-neutral-bluish-400",
		price: {
			currency: "CNY",
			input: 1.35,
			cacheHit: .27,
			output: 8.1
		}
	},
	{
		key: "step-5-preview",
		name: "Step 5 Preview",
		provider: "阶跃星辰",
		colorVar: "dsw-static-neutral-bluish-400",
		price: {
			currency: "CNY",
			input: 6.79,
			cacheHit: .68,
			output: 18.33
		}
	},
	{
		key: "step-3.5-flash",
		name: "Step 3.5 Flash",
		provider: "阶跃星辰",
		colorVar: "dsw-static-neutral-bluish-400",
		price: {
			currency: "CNY",
			input: .68,
			cacheHit: .14,
			output: 2.04
		}
	},
	{
		key: "spark",
		name: "Spark 4.0 Ultra",
		provider: "科大讯飞",
		colorVar: "dsw-static-green-400",
		price: {
			currency: "CNY",
			input: 5,
			cacheHit: .5,
			output: 10
		},
		estimated: true
	},
	{
		key: "sensenova",
		name: "SenseNova 6.5",
		provider: "商汤",
		colorVar: "dsw-static-red-400",
		price: {
			currency: "CNY",
			input: 4.5,
			cacheHit: .45,
			output: 9
		},
		estimated: true
	},
	{
		key: "baichuan",
		name: "Baichuan M3-Plus",
		provider: "百川智能",
		colorVar: "dsw-static-neutral-bluish-500",
		price: {
			currency: "CNY",
			input: 5,
			cacheHit: .5,
			output: 9
		}
	},
	{
		key: "gpt-6-astra",
		name: "GPT-6 Astra",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 10,
			cacheHit: 1,
			output: 50
		}
	},
	{
		key: "gpt-6-sol",
		name: "GPT-6 Sol",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .2,
			output: 10
		}
	},
	{
		key: "gpt-6-luna",
		name: "GPT-6 Luna",
		provider: "OpenAI",
		colorVar: "dsw-static-green-400",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .01,
			output: .5
		}
	},
	{
		key: "gpt-6.2-sol",
		name: "GPT-6.2 Sol",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .1,
			output: 10
		}
	},
	{
		key: "gpt-6.2-astra",
		name: "GPT-6.2 Astra",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 8,
			cacheHit: .4,
			output: 40
		}
	},
	{
		key: "gpt-6.2-astra-healthcare",
		name: "GPT-6.2 Astra Healthcare",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 8,
			cacheHit: .4,
			output: 40
		}
	},
	{
		key: "gpt-6-astra-healthcare",
		name: "GPT-6 Astra Healthcare",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 10,
			cacheHit: 1,
			output: 50
		}
	},
	{
		key: "gpt-6.2-sol-healthcare",
		name: "GPT-6.2 Sol Healthcare",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .1,
			output: 10
		}
	},
	{
		key: "gpt-6.1-sol-healthcare",
		name: "GPT-6.1 Sol Healthcare",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .1,
			output: 10
		}
	},
	{
		key: "gpt-5.6-sol",
		name: "GPT-5.6 Sol",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 5,
			cacheHit: .5,
			output: 30
		},
		promo: {
			factor: .8,
			factors: { output: 2 / 3 },
			endsAtMs: Date.UTC(2026, 10, 21, 16, 0, 0),
			note: "限时促销至 2026-11-21"
		}
	},
	{
		key: "gpt-5.6-terra",
		name: "GPT-5.6 Terra",
		provider: "OpenAI",
		colorVar: "dsw-static-green-400",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .2,
			output: 12
		}
	},
	{
		key: "gpt-5.6-luna",
		name: "GPT-5.6 Luna",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: .2,
			cacheHit: .02,
			output: 1.2
		}
	},
	{
		key: "gpt-5.5",
		name: "GPT-5.5",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 5,
			cacheHit: .5,
			output: 30
		}
	},
	{
		key: "gpt-6.1-sol",
		name: "GPT-6.1 Sol",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .1,
			output: 10
		}
	},
	{
		key: "gpt-6.1-terra",
		name: "GPT-6.1 Terra",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 1,
			cacheHit: .05,
			output: 5
		}
	},
	{
		key: "gpt-5",
		name: "GPT-5",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 1.25,
			cacheHit: .125,
			output: 10
		}
	},
	{
		key: "gpt-5-mini",
		name: "GPT-5 Mini",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: .25,
			cacheHit: .025,
			output: 2
		}
	},
	{
		key: "gpt-5-nano",
		name: "GPT-5 Nano",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: .05,
			cacheHit: .005,
			output: .4
		}
	},
	{
		key: "gpt-5-pro",
		name: "GPT-5 Pro",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 15,
			cacheHit: 0,
			output: 120
		}
	},
	{
		key: "gpt-5.1",
		name: "GPT-5.1",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 1.25,
			cacheHit: .125,
			output: 10
		}
	},
	{
		key: "gpt-5.2",
		name: "GPT-5.2",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 1.75,
			cacheHit: .175,
			output: 14
		}
	},
	{
		key: "gpt-5.2-pro",
		name: "GPT-5.2 Pro",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 21,
			cacheHit: 0,
			output: 168
		}
	},
	{
		key: "gpt-5.3-codex",
		name: "GPT-5.3 Codex",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 1.75,
			cacheHit: .175,
			output: 14
		}
	},
	{
		key: "gpt-5.3-codex-spark",
		name: "GPT-5.3 Codex Spark",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 1.75,
			cacheHit: .175,
			output: 14
		}
	},
	{
		key: "gpt-5.4",
		name: "GPT-5.4",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 2.5,
			cacheHit: .25,
			output: 15
		}
	},
	{
		key: "gpt-5.4-mini",
		name: "GPT-5.4 mini",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: .75,
			cacheHit: .075,
			output: 4.5
		}
	},
	{
		key: "gpt-5.4-nano",
		name: "GPT-5.4 nano",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: .2,
			cacheHit: .02,
			output: 1.25
		}
	},
	{
		key: "gpt-5.4-pro",
		name: "GPT-5.4 Pro",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 30,
			cacheHit: 0,
			output: 180
		}
	},
	{
		key: "gpt-5.5-pro",
		name: "GPT-5.5 Pro",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 30,
			cacheHit: 0,
			output: 180
		}
	},
	{
		key: "gpt-5.6",
		name: "GPT-5.6",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 4,
			cacheHit: .4,
			output: 20
		}
	},
	{
		key: "gpt-daybreak-blue-latest",
		name: "Daybreak Blue",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 4,
			cacheHit: .4,
			output: 20
		}
	},
	{
		key: "gpt-daybreak-red-latest",
		name: "Daybreak Red",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 12.5,
			cacheHit: 1.25,
			output: 75
		}
	},
	{
		key: "gpt-4.1",
		name: "GPT-4.1",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .5,
			output: 8
		}
	},
	{
		key: "gpt-4.1-mini",
		name: "GPT-4.1 mini",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: .4,
			cacheHit: .1,
			output: 1.6
		}
	},
	{
		key: "gpt-4.1-nano",
		name: "GPT-4.1 nano",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .025,
			output: .4
		}
	},
	{
		key: "o3",
		name: "o3",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .5,
			output: 8
		}
	},
	{
		key: "o3-mini",
		name: "o3-mini",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 1.1,
			cacheHit: .55,
			output: 4.4
		}
	},
	{
		key: "o3-pro",
		name: "o3-pro",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 20,
			cacheHit: 0,
			output: 80
		}
	},
	{
		key: "o4-mini",
		name: "o4-mini",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 1.1,
			cacheHit: .275,
			output: 4.4
		}
	},
	{
		key: "gpt-realtime-2.1",
		name: "GPT-Realtime-2.1",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 4,
			cacheHit: .4,
			output: 24
		}
	},
	{
		key: "gpt-5-chat-latest",
		name: "GPT-5 Chat Latest",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 1.25,
			cacheHit: 0,
			output: 10
		}
	},
	{
		key: "gpt-5.2-chat-latest",
		name: "GPT-5.2 Chat Latest",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 1.75,
			cacheHit: 0,
			output: 14
		}
	},
	{
		key: "gpt-5.3-chat-latest",
		name: "GPT-5.3 Chat Latest",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 1.75,
			cacheHit: 0,
			output: 14
		}
	},
	{
		key: "gpt-image-2",
		name: "GPT Image 2",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "CNY",
			input: 14,
			cacheHit: 5.6,
			output: 84
		}
	},
	{
		key: "gpt-image-2.5-sunburst",
		name: "GPT Image 2.5 Sunburst",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "CNY",
			input: 14,
			cacheHit: 5.6,
			output: 84
		}
	},
	{
		key: "gemini-pro",
		name: "Gemini 3.1 Pro",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .2,
			output: 12,
			offPeak: {
				input: 1,
				cacheHit: .1,
				output: 6
			}
		},
		peakHours: GEMINI_PEAK_HOURS,
		tierSemantics: "latency"
	},
	{
		key: "gemini-3.8-flash",
		name: "Gemini 3.8 Flash",
		provider: "Google",
		colorVar: "ds-blue",
		price: {
			currency: "USD",
			input: 1.5,
			cacheHit: .15,
			output: 7.5,
			offPeak: {
				input: .75,
				cacheHit: .075,
				output: 3.75
			}
		},
		promo: {
			factor: .5,
			endsAtMs: Date.UTC(2026, 11, 31, 16, 0, 0),
			note: "introductory 促销至 2026-12-31"
		},
		peakHours: GEMINI_PEAK_HOURS,
		tierSemantics: "latency"
	},
	{
		key: "gemini-3.7-flash",
		name: "Gemini 3.7 Flash",
		provider: "Google",
		colorVar: "dsw-static-blue-300",
		price: {
			currency: "USD",
			input: 1.5,
			cacheHit: .15,
			output: 7.5,
			offPeak: {
				input: .75,
				cacheHit: .075,
				output: 3.75
			}
		},
		promo: {
			factor: .5,
			endsAtMs: Date.UTC(2026, 11, 31, 16, 0, 0),
			note: "introductory 促销至 2026-12-31"
		},
		peakHours: GEMINI_PEAK_HOURS,
		tierSemantics: "latency"
	},
	{
		key: "gemini-flash",
		name: "Gemini 3.6 Flash",
		provider: "Google",
		colorVar: "dsw-static-blue-400",
		price: {
			currency: "USD",
			input: 1.5,
			cacheHit: .15,
			output: 7.5,
			offPeak: {
				input: .75,
				cacheHit: .075,
				output: 3.75
			}
		},
		promo: {
			factor: .5,
			endsAtMs: Date.UTC(2026, 11, 31, 16, 0, 0),
			note: "introductory 促销至 2026-12-31"
		},
		peakHours: GEMINI_PEAK_HOURS,
		tierSemantics: "latency"
	},
	{
		key: "gemini-2.5-pro",
		name: "Gemini 2.5 Pro",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 1.25,
			cacheHit: .125,
			output: 10
		}
	},
	{
		key: "gemini-2.5-flash",
		name: "Gemini 2.5 Flash",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: .3,
			cacheHit: .03,
			output: 2.5
		}
	},
	{
		key: "gemini-2.5-flash-lite",
		name: "Gemini 2.5 Flash-Lite",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .01,
			output: .4
		}
	},
	{
		key: "gemini-3-flash-preview",
		name: "Gemini 3 Flash Preview",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: .5,
			cacheHit: .05,
			output: 3
		}
	},
	{
		key: "gemini-3.1-pro-preview",
		name: "Gemini 3.1 Pro Preview",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .2,
			output: 12
		}
	},
	{
		key: "gemini-3.1-pro-preview-customtools",
		name: "Gemini 3.1 Pro Preview (Custom Tools)",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .2,
			output: 12
		}
	},
	{
		key: "gemini-3.1-flash-lite",
		name: "Gemini 3.1 Flash Lite",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: .25,
			cacheHit: .025,
			output: 1.5
		}
	},
	{
		key: "gemini-3.1-flash-lite-preview",
		name: "Gemini 3.1 Flash Lite Preview",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: .25,
			cacheHit: .025,
			output: 1.5
		}
	},
	{
		key: "gemini-3.5-flash",
		name: "Gemini 3.5 Flash",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 1.5,
			cacheHit: .15,
			output: 9
		}
	},
	{
		key: "gemini-3.5-flash-lite",
		name: "Gemini 3.5 Flash Lite",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: .3,
			cacheHit: .03,
			output: 2.5
		}
	},
	{
		key: "gemini-4-argon",
		name: "Gemini 4 Argon",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .1,
			output: 10
		}
	},
	{
		key: "gemini-4-neon",
		name: "Gemini 4 Neon",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 3,
			cacheHit: .15,
			output: 15
		}
	},
	{
		key: "gemini-4-hydrogen",
		name: "Gemini 4 Hydrogen",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 1.5,
			cacheHit: .075,
			output: 7.5
		}
	},
	{
		key: "gemini-4-carbon",
		name: "Gemini 4 Carbon",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .1,
			output: 10
		}
	},
	{
		key: "gemini-flash-latest",
		name: "Gemini Flash Latest",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: .75,
			cacheHit: .075,
			output: 3.75
		}
	},
	{
		key: "gemini-flash-lite-latest",
		name: "Gemini Flash-Lite Latest",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: .3,
			cacheHit: .03,
			output: 2.5
		}
	},
	{
		key: "deep-research-preview-04-2026",
		name: "Deep Research Preview (2026-04)",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .2,
			output: 12
		}
	},
	{
		key: "deep-research-max-preview-04-2026",
		name: "Deep Research Max Preview (2026-04)",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .2,
			output: 12
		}
	},
	{
		key: "gemini-2.5-flash-image",
		name: "Nano Banana (Gemini 2.5 Flash Image)",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: .3,
			cacheHit: .075,
			output: 30
		}
	},
	{
		key: "gemini-3-pro-image-preview",
		name: "Nano Banana Pro (Gemini 3 Pro Image Preview)",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: 0,
			output: 120
		}
	},
	{
		key: "gemini-3.1-flash-image-preview",
		name: "Nano Banana 2 (Gemini 3.1 Flash Image Preview)",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: .5,
			cacheHit: 0,
			output: 60
		}
	},
	{
		key: "gemini-3.1-flash-lite-image",
		name: "Nano Banana 2 Lite (Gemini 3.1 Flash Lite Image)",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: .25,
			cacheHit: 0,
			output: 30
		}
	},
	{
		key: "gemini-3.1-flash-live-preview",
		name: "Gemini 3.1 Flash Live Preview",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: .75,
			cacheHit: 0,
			output: 4.5
		}
	},
	{
		key: "gemini-2.5-computer-use-preview-10-2025",
		name: "Gemini 2.5 Computer Use Preview",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 1.25,
			cacheHit: 0,
			output: 10
		}
	},
	{
		key: "grok-4.7",
		name: "Grok 4.7",
		provider: "xAI",
		colorVar: "dsw-static-neutral-bluish-700",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .5,
			output: 6
		}
	},
	{
		key: "grok",
		name: "Grok 4.6",
		provider: "xAI",
		colorVar: "dsw-static-neutral-bluish-700",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .5,
			output: 6
		}
	},
	{
		key: "grok-4.5",
		name: "Grok 4.5",
		provider: "xAI",
		colorVar: "dsw-static-neutral-bluish-700",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .3,
			output: 6
		}
	},
	{
		key: "grok-4.3",
		name: "Grok 4.3",
		provider: "xAI",
		colorVar: "dsw-static-neutral-bluish-500",
		price: {
			currency: "USD",
			input: 1.25,
			cacheHit: .2,
			output: 2.5
		}
	},
	{
		key: "grok-build-0.1",
		name: "Grok Build 0.1",
		provider: "xAI",
		colorVar: "dsw-static-neutral-bluish-500",
		price: {
			currency: "USD",
			input: 1,
			cacheHit: .2,
			output: 2
		}
	},
	{
		key: "grok-4.20-0309-reasoning",
		name: "Grok 4.20 (Reasoning)",
		provider: "xAI",
		colorVar: "dsw-static-neutral-bluish-700",
		price: {
			currency: "USD",
			input: 1.25,
			cacheHit: .2,
			output: 2.5
		}
	},
	{
		key: "grok-4.20-0309-non-reasoning",
		name: "Grok 4.20 (Non-Reasoning)",
		provider: "xAI",
		colorVar: "dsw-static-neutral-bluish-700",
		price: {
			currency: "USD",
			input: 1.25,
			cacheHit: .2,
			output: 2.5
		}
	},
	{
		key: "grok-4.20-multi-agent-0309",
		name: "Grok 4.20 Multi-Agent",
		provider: "xAI",
		colorVar: "dsw-static-neutral-bluish-700",
		price: {
			currency: "USD",
			input: 1.25,
			cacheHit: .2,
			output: 2.5
		}
	},
	{
		key: "llama",
		name: "Llama 4 Maverick",
		provider: "Meta",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: .2,
			cacheHit: .05,
			output: .6
		}
	},
	{
		key: "llama-scout",
		name: "Llama 4 Scout",
		provider: "Meta",
		colorVar: "dsw-static-red-400",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .025,
			output: .3
		}
	},
	{
		key: "muse-spark-1.3",
		name: "Muse Spark 1.3",
		provider: "Meta",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 1.25,
			cacheHit: .15,
			output: 4.25
		}
	},
	{
		key: "muse-ember-1.0",
		name: "Muse Ember 1.0",
		provider: "Meta",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .004,
			output: .5
		}
	},
	{
		key: "muse-spark-1.2",
		name: "Muse Spark 1.2",
		provider: "Meta",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 1.25,
			cacheHit: .15,
			output: 4.25
		}
	},
	{
		key: "muse-spark-1.1",
		name: "Muse Spark 1.1",
		provider: "Meta",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 1.25,
			cacheHit: .15,
			output: 4.25
		}
	},
	{
		key: "muse-wonder-1.0",
		name: "Muse Wonder 1.0",
		provider: "Meta",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 4,
			cacheHit: .2,
			output: 20
		}
	},
	{
		key: "muse-spark-1.3-contributor",
		name: "Muse Spark 1.3 Contributor",
		provider: "Meta",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .002,
			output: .2
		}
	},
	{
		key: "muse-spark-1.2-contributor",
		name: "Muse Spark 1.2 Contributor",
		provider: "Meta",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .002,
			output: .2
		}
	},
	{
		key: "claude-opus-4-6",
		name: "Claude Opus 4.6",
		provider: "Anthropic",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 5,
			cacheHit: .5,
			output: 25
		}
	},
	{
		key: "claude-opus-4-7",
		name: "Claude Opus 4.7",
		provider: "Anthropic",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 5,
			cacheHit: .5,
			output: 25
		}
	},
	{
		key: "claude-opus-4-8",
		name: "Claude Opus 4.8",
		provider: "Anthropic",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 5,
			cacheHit: .5,
			output: 25
		}
	},
	{
		key: "claude-sonnet-4-6",
		name: "Claude Sonnet 4.6",
		provider: "Anthropic",
		colorVar: "dsw-static-red-400",
		price: {
			currency: "USD",
			input: 3,
			cacheHit: .3,
			output: 15
		}
	},
	{
		key: "claude-haiku-4-5",
		name: "Claude Haiku 4.5",
		provider: "Anthropic",
		colorVar: "dsw-static-red-300",
		price: {
			currency: "USD",
			input: 1,
			cacheHit: .1,
			output: 5
		}
	},
	{
		key: "claude-opus-5",
		name: "Claude Opus 5",
		provider: "Anthropic",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 5,
			cacheHit: .5,
			output: 25
		}
	},
	{
		key: "claude-sonnet-5",
		name: "Claude Sonnet 5",
		provider: "Anthropic",
		colorVar: "dsw-static-red-400",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .2,
			output: 10
		}
	},
	{
		key: "claude-fable-5-1",
		name: "Claude Fable 5.1",
		provider: "Anthropic",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 10,
			cacheHit: .25,
			output: 50
		}
	},
	{
		key: "claude-fable-5-2",
		name: "Claude Fable 5.2",
		provider: "Anthropic",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 8,
			cacheHit: .2,
			output: 40
		}
	},
	{
		key: "claude-fable-5",
		name: "Claude Fable 5",
		provider: "Anthropic",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 10,
			cacheHit: 1,
			output: 50
		}
	},
	{
		key: "claude-opus-5-5",
		name: "Claude Opus 5.5",
		provider: "Anthropic",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 4,
			cacheHit: .2,
			output: 20
		}
	},
	{
		key: "claude-sonnet-5-5",
		name: "Claude Sonnet 5.5",
		provider: "Anthropic",
		colorVar: "dsw-static-red-400",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .2,
			output: 10
		}
	},
	{
		key: "claude-haiku-5-5",
		name: "Claude Haiku 5.5",
		provider: "Anthropic",
		colorVar: "dsw-static-red-300",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .01,
			output: .5
		}
	},
	{
		key: "claude-opus-4-5",
		name: "Claude Opus 4.5",
		provider: "Anthropic",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 5,
			cacheHit: .5,
			output: 25
		}
	},
	{
		key: "claude-sonnet-4-5",
		name: "Claude Sonnet 4.5",
		provider: "Anthropic",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 3,
			cacheHit: .3,
			output: 15
		}
	},
	{
		key: "mistral-large-2512",
		name: "Mistral Large 3",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .5,
			cacheHit: .05,
			output: 1.5
		}
	},
	{
		key: "mistral-small-2603",
		name: "Mistral Small 4",
		provider: "Mistral AI",
		colorVar: "dsw-static-violet-400",
		price: {
			currency: "USD",
			input: .15,
			cacheHit: .015,
			output: .6
		}
	},
	{
		key: "ministral-8b-latest",
		name: "Ministral 8B",
		provider: "Mistral AI",
		colorVar: "dsw-static-violet-300",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .01,
			output: .1
		}
	},
	{
		key: "mistral-large-latest",
		name: "Mistral Large (latest)",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .5,
			cacheHit: .05,
			output: 1.5
		}
	},
	{
		key: "mistral-large-4",
		name: "Mistral Large 4",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: 1.36,
			cacheHit: .14,
			output: 4.18
		}
	},
	{
		key: "mistral-medium-latest",
		name: "Mistral Medium (latest)",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: 1.5,
			cacheHit: .15,
			output: 7.5
		}
	},
	{
		key: "mistral-medium-2604",
		name: "Mistral Medium 3.5",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: 1.5,
			cacheHit: .15,
			output: 7.5
		}
	},
	{
		key: "mistral-medium-2508",
		name: "Mistral Medium 3.1",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .4,
			cacheHit: 0,
			output: 2
		}
	},
	{
		key: "mistral-small-latest",
		name: "Mistral Small (latest)",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .15,
			cacheHit: .015,
			output: .6
		}
	},
	{
		key: "mistral-small-2506",
		name: "Mistral Small 3.2",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: 0,
			output: .3
		}
	},
	{
		key: "codestral-latest",
		name: "Codestral (latest)",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .3,
			cacheHit: .03,
			output: .9
		}
	},
	{
		key: "devstral-latest",
		name: "Devstral 2 (latest)",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .4,
			cacheHit: 0,
			output: 2
		}
	},
	{
		key: "devstral-2512",
		name: "Devstral 2",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .4,
			cacheHit: 0,
			output: 2
		}
	},
	{
		key: "devstral-medium-latest",
		name: "Devstral Medium (latest)",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .4,
			cacheHit: 0,
			output: 2
		}
	},
	{
		key: "magistral-medium-latest",
		name: "Magistral Medium (latest)",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: 0,
			output: 5
		}
	},
	{
		key: "voxtral-small-latest",
		name: "Voxtral Small (latest)",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: 0,
			output: .4
		}
	},
	{
		key: "ministral-3b-2512",
		name: "Ministral 3 3B",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .01,
			output: .1
		}
	},
	{
		key: "ministral-8b-2512",
		name: "Ministral 3 8B",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .15,
			cacheHit: .015,
			output: .15
		}
	},
	{
		key: "ministral-14b-2512",
		name: "Ministral 3 14B",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .2,
			cacheHit: .02,
			output: .2
		}
	},
	{
		key: "magistral-small",
		name: "Magistral Small",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .5,
			cacheHit: 0,
			output: 1.5
		}
	},
	{
		key: "ministral-3b-latest",
		name: "Ministral 3B (latest)",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .01,
			output: .1
		}
	},
	{
		key: "voxtral-small-2507",
		name: "Voxtral Small 2507",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: 0,
			output: .4
		}
	},
	{
		key: "devstral-small-2507",
		name: "Devstral Small 2507",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: 0,
			output: .3
		}
	},
	{
		key: "mistral-medium-2505",
		name: "Mistral Medium 3",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .4,
			cacheHit: 0,
			output: 2
		}
	},
	{
		key: "open-mistral-7b",
		name: "Open Mistral 7B",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .25,
			cacheHit: 0,
			output: .25
		}
	},
	{
		key: "open-mixtral-8x7b",
		name: "Open Mixtral 8x7B",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .7,
			cacheHit: 0,
			output: .7
		}
	},
	{
		key: "open-mixtral-8x22b",
		name: "Open Mixtral 8x22B",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: 0,
			output: 6
		}
	},
	{
		key: "pixtral-12b",
		name: "Pixtral 12B",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .15,
			cacheHit: 0,
			output: .15
		}
	},
	{
		key: "pixtral-large-latest",
		name: "Pixtral Large (latest)",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: 0,
			output: 6
		}
	},
	{
		key: "mistral-nemo",
		name: "Mistral Nemo",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .15,
			cacheHit: 0,
			output: .15
		}
	},
	{
		key: "command-a-03-2025",
		name: "Command A",
		provider: "Cohere",
		colorVar: "ds-cyan",
		price: {
			currency: "USD",
			input: 2.5,
			cacheHit: .25,
			output: 10
		}
	},
	{
		key: "command-r-08-2024",
		name: "Command R",
		provider: "Cohere",
		colorVar: "dsw-static-cyan-400",
		price: {
			currency: "USD",
			input: .15,
			cacheHit: .015,
			output: .6
		}
	},
	{
		key: "command-a-plus-05-2026",
		name: "Command A Plus",
		provider: "Cohere",
		colorVar: "ds-cyan",
		price: {
			currency: "USD",
			input: 2.5,
			cacheHit: 0,
			output: 10
		}
	},
	{
		key: "command-a-reasoning-08-2025",
		name: "Command A Reasoning",
		provider: "Cohere",
		colorVar: "ds-cyan",
		price: {
			currency: "USD",
			input: 2.5,
			cacheHit: 0,
			output: 10
		}
	},
	{
		key: "command-r-plus-08-2024",
		name: "Command R+",
		provider: "Cohere",
		colorVar: "ds-cyan",
		price: {
			currency: "USD",
			input: 2.5,
			cacheHit: 0,
			output: 10
		}
	},
	{
		key: "command-r7b-12-2024",
		name: "Command R7B",
		provider: "Cohere",
		colorVar: "ds-cyan",
		price: {
			currency: "USD",
			input: .0375,
			cacheHit: 0,
			output: .15
		}
	},
	{
		key: "c4ai-aya-expanse-32b",
		name: "Aya Expanse 32B",
		provider: "Cohere",
		colorVar: "ds-cyan",
		price: {
			currency: "USD",
			input: .5,
			cacheHit: 0,
			output: 1.5
		}
	},
	{
		key: "longcat-2.0",
		name: "LongCat 2.0",
		provider: "美团",
		colorVar: "ds-amber",
		price: {
			currency: "CNY",
			input: 4,
			cacheHit: .8,
			output: 16
		},
		estimated: true
	},
	{
		key: "minicpm-v-4.5",
		name: "MiniCPM-V 4.5",
		provider: "面壁智能",
		colorVar: "ds-green",
		price: {
			currency: "CNY",
			input: 1,
			cacheHit: .2,
			output: 4
		},
		estimated: true
	},
	{
		key: "ernie-4.5",
		name: "ERNIE-4.5 300B",
		provider: "百度文心",
		colorVar: "dsw-static-blue-300",
		price: {
			currency: "CNY",
			input: 2,
			cacheHit: .4,
			output: 8
		},
		estimated: true
	},
	{
		key: "dots-3-note-preview",
		name: "Dots3-Note Preview",
		provider: "小红书",
		colorVar: "ds-red",
		price: {
			currency: "CNY",
			input: 2,
			cacheHit: .4,
			output: 8
		},
		estimated: true
	},
	{
		key: "qwen3.7-plus",
		name: "Qwen3.7 Plus",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-500",
		price: {
			currency: "CNY",
			input: 2,
			cacheHit: .4,
			output: 8
		},
		extraRows: [
			{
				label: "显式缓存创建",
				input: 2.5
			},
			{
				label: "显式缓存命中",
				input: .2
			},
			{
				label: "Batch File",
				input: 1,
				output: 4,
				note: "长期半价"
			}
		]
	},
	{
		key: "qwen3.7-flash",
		name: "Qwen3.7 Flash",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .2,
			cacheHit: .02,
			output: .8
		},
		extraRows: [
			{
				label: "显式缓存创建",
				input: .25
			},
			{
				label: "显式缓存命中",
				input: .02
			},
			{
				label: "Batch File",
				input: .1,
				output: .4,
				note: "长期半价"
			}
		]
	},
	{
		key: "qwen3.6-max",
		name: "Qwen3.6 Max",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-500",
		price: {
			currency: "CNY",
			input: 9,
			cacheHit: .9,
			output: 54
		},
		extraRows: [{
			label: "显式缓存创建",
			input: 11.25
		}, {
			label: "显式缓存命中",
			input: .9
		}]
	},
	{
		key: "qwen3-coder-plus",
		name: "Qwen3-Coder Plus",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 4,
			cacheHit: .8,
			output: 16
		},
		extraRows: [{
			label: "显式缓存创建",
			input: 5
		}, {
			label: "显式缓存命中",
			input: .4
		}]
	},
	{
		key: "qwen3-coder",
		name: "Qwen3-Coder 480B",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-300",
		price: {
			currency: "CNY",
			input: 4,
			cacheHit: .8,
			output: 16
		},
		estimated: true
	},
	{
		key: "qwen3-max",
		name: "Qwen3 Max",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 2.44,
			cacheHit: 0,
			output: 9.74
		}
	},
	{
		key: "qwen3.6-flash",
		name: "Qwen3.6 Flash",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 1.12,
			cacheHit: .11,
			output: 6.72
		}
	},
	{
		key: "qwen3.6-plus",
		name: "Qwen3.6 Plus",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 1.87,
			cacheHit: .19,
			output: 11.21
		}
	},
	{
		key: "qwen3.6-27b",
		name: "Qwen3.6 27B",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 4.07,
			cacheHit: 0,
			output: 24.44
		}
	},
	{
		key: "qwen3.6-35b-a3b",
		name: "Qwen3.6 35B-A3B",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 2.55,
			cacheHit: 0,
			output: 15.28
		}
	},
	{
		key: "qwen3-coder-flash",
		name: "Qwen3-Coder Flash",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .98,
			cacheHit: .2,
			output: 3.9
		}
	},
	{
		key: "qwen3-coder-30b-a3b-instruct",
		name: "Qwen3-Coder 30B-A3B Instruct",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 1.47,
			cacheHit: 0,
			output: 5.85
		}
	},
	{
		key: "qwen3-next-80b-a3b-instruct",
		name: "Qwen3-Next 80B-A3B Instruct",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .98,
			cacheHit: 0,
			output: 3.9
		}
	},
	{
		key: "qwen3-next-80b-a3b-thinking",
		name: "Qwen3-Next 80B-A3B (Thinking)",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .98,
			cacheHit: 0,
			output: 9.74
		}
	},
	{
		key: "qwen3-vl-235b-a22b",
		name: "Qwen3-VL 235B-A22B",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 1.95,
			cacheHit: 0,
			output: 7.79
		}
	},
	{
		key: "qwen3-vl-30b-a3b",
		name: "Qwen3-VL 30B-A3B",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .73,
			cacheHit: 0,
			output: 2.93
		}
	},
	{
		key: "qwen3-vl-plus",
		name: "Qwen3-VL Plus",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .97,
			cacheHit: .19,
			output: 9.73
		}
	},
	{
		key: "qwen3-omni-flash",
		name: "Qwen3-Omni Flash",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 1.75,
			cacheHit: 0,
			output: 6.72
		}
	},
	{
		key: "qwen3.8-omni-flash",
		name: "Qwen3.8 Omni Flash",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .77,
			cacheHit: .095,
			output: 2.59
		}
	},
	{
		key: "qwen-deep-research",
		name: "Qwen Deep Research",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 52.57,
			cacheHit: 0,
			output: 158.66
		}
	},
	{
		key: "qwq-plus",
		name: "QwQ Plus",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 1.56,
			cacheHit: 0,
			output: 3.9
		}
	},
	{
		key: "glm-4.5-x",
		name: "GLM-4.5-X",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-400",
		price: {
			currency: "CNY",
			input: 4,
			cacheHit: 1,
			output: 16
		},
		estimated: true
	},
	{
		key: "glm-5",
		name: "GLM-5",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-400",
		price: {
			currency: "CNY",
			input: 4,
			cacheHit: 1,
			output: 18
		}
	},
	{
		key: "glm-5.2-fast",
		name: "GLM-5.2 Fast",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-300",
		price: {
			currency: "CNY",
			input: 16,
			cacheHit: 4,
			output: 56
		}
	},
	{
		key: "glm-4.5",
		name: "GLM-4.5",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-400",
		price: {
			currency: "CNY",
			input: 4.07,
			cacheHit: .75,
			output: 14.94
		}
	},
	{
		key: "glm-4.5v",
		name: "GLM-4.5V",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-400",
		price: {
			currency: "CNY",
			input: 4.07,
			cacheHit: .75,
			output: 12.22
		}
	},
	{
		key: "glm-4.6v",
		name: "GLM-4.6V",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-400",
		price: {
			currency: "CNY",
			input: 2.04,
			cacheHit: .34,
			output: 6.11
		}
	},
	{
		key: "glm-4.7-flashx",
		name: "GLM-4.7-FlashX",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-400",
		price: {
			currency: "CNY",
			input: .48,
			cacheHit: .068,
			output: 2.72
		}
	},
	{
		key: "kimi-k3-fast",
		name: "Kimi K3 Fast",
		provider: "月之暗面",
		colorVar: "dsw-static-cyan-400",
		price: {
			currency: "CNY",
			input: 20,
			cacheHit: 2,
			output: 100
		},
		estimated: true
	},
	{
		key: "kimi-k2.7-code-fast",
		name: "Kimi K2.7 Code Fast",
		provider: "月之暗面",
		colorVar: "dsw-static-cyan-400",
		price: {
			currency: "CNY",
			input: 6.5,
			cacheHit: 1.3,
			output: 27
		},
		estimated: true
	},
	{
		key: "kimi-k2.8-preview",
		name: "Kimi K2.8 Preview",
		provider: "月之暗面",
		colorVar: "dsw-static-cyan-400",
		price: {
			currency: "CNY",
			input: 6.5,
			cacheHit: 1.7,
			output: 27
		}
	},
	{
		key: "kimi-k2.6-fast",
		name: "Kimi K2.6 Fast",
		provider: "月之暗面",
		colorVar: "dsw-static-cyan-300",
		price: {
			currency: "CNY",
			input: 6.5,
			cacheHit: 1.1,
			output: 27
		},
		estimated: true
	},
	{
		key: "kimi-k2.6-turbo",
		name: "Kimi K2.6 Turbo",
		provider: "月之暗面",
		colorVar: "dsw-static-cyan-300",
		price: {
			currency: "CNY",
			input: 6.5,
			cacheHit: 1.1,
			output: 27
		},
		estimated: true
	},
	{
		key: "kimi-k2-thinking-turbo",
		name: "Kimi K2 Thinking Turbo",
		provider: "月之暗面",
		colorVar: "dsw-static-cyan-300",
		price: {
			currency: "CNY",
			input: 8,
			cacheHit: 1,
			output: 58
		}
	},
	{
		key: "kimi-k2.5",
		name: "Kimi K2.5",
		provider: "月之暗面",
		colorVar: "dsw-static-neutral-bluish-600",
		price: {
			currency: "CNY",
			input: 4.07,
			cacheHit: 0,
			output: 20.37
		}
	},
	{
		key: "kimi-k2-thinking",
		name: "Kimi K2 Thinking",
		provider: "月之暗面",
		colorVar: "dsw-static-neutral-bluish-600",
		price: {
			currency: "CNY",
			input: 4.07,
			cacheHit: 0,
			output: 16.98
		}
	},
	{
		key: "kimi-k2-turbo-preview",
		name: "Kimi K2 Turbo Preview",
		provider: "月之暗面",
		colorVar: "dsw-static-neutral-bluish-600",
		price: {
			currency: "CNY",
			input: 16.3,
			cacheHit: 0,
			output: 67.9
		}
	},
	{
		key: "kimi-k2-0711-preview",
		name: "Kimi K2 0711 Preview",
		provider: "月之暗面",
		colorVar: "dsw-static-neutral-bluish-600",
		price: {
			currency: "CNY",
			input: 4.07,
			cacheHit: 0,
			output: 16.98
		}
	},
	{
		key: "kimi-k2-0905-preview",
		name: "Kimi K2 0905 Preview",
		provider: "月之暗面",
		colorVar: "dsw-static-neutral-bluish-600",
		price: {
			currency: "CNY",
			input: 4.07,
			cacheHit: 0,
			output: 16.98
		}
	},
	{
		key: "kimi-k2.7-code-highspeed",
		name: "Kimi K2.7 Code HighSpeed",
		provider: "月之暗面",
		colorVar: "dsw-static-neutral-bluish-600",
		price: {
			currency: "CNY",
			input: 13.19,
			cacheHit: 2.64,
			output: 54.78
		}
	},
	{
		key: "doubao-seed-2.0-code",
		name: "Doubao Seed-2.0 Code",
		provider: "字节豆包",
		colorVar: "ds-red",
		price: {
			currency: "CNY",
			input: 3.2,
			cacheHit: .64,
			output: 16
		}
	},
	{
		key: "doubao-seed-2.0-lite",
		name: "Doubao Seed-2.0 Lite",
		provider: "字节豆包",
		colorVar: "dsw-static-red-300",
		price: {
			currency: "CNY",
			input: .6,
			cacheHit: .12,
			output: 3.6
		}
	},
	{
		key: "doubao-seed-1.8",
		name: "Doubao Seed-1.8",
		provider: "字节豆包",
		colorVar: "ds-red",
		price: {
			currency: "CNY",
			input: .81,
			cacheHit: .16,
			output: 8.06
		}
	},
	{
		key: "doubao-seed-1.6-flash",
		name: "Doubao Seed-1.6 Flash",
		provider: "字节豆包",
		colorVar: "ds-red",
		price: {
			currency: "CNY",
			input: .15,
			cacheHit: .03,
			output: 1.51
		}
	},
	{
		key: "doubao-seed-1.6-vision",
		name: "Doubao Seed-1.6 Vision",
		provider: "字节豆包",
		colorVar: "ds-red",
		price: {
			currency: "CNY",
			input: .81,
			cacheHit: .16,
			output: 8.06
		}
	},
	{
		key: "doubao-seed-character",
		name: "Doubao Seed Character",
		provider: "字节豆包",
		colorVar: "ds-red",
		price: {
			currency: "CNY",
			input: .81,
			cacheHit: .16,
			output: 2.02
		}
	},
	{
		key: "glm-5.4",
		name: "GLM-5.4",
		provider: "智谱 AI",
		colorVar: "dsw-static-blue-400",
		price: {
			currency: "CNY",
			input: 8,
			cacheHit: 2,
			output: 28
		}
	},
	{
		key: "kimi-k3.2-flash",
		name: "Kimi K3.2 Flash",
		provider: "月之暗面",
		colorVar: "dsw-static-neutral-bluish-600",
		price: {
			currency: "CNY",
			input: 2,
			cacheHit: .04,
			cacheWrite: 2,
			output: 8
		}
	},
	{
		key: "minimax-m4",
		name: "MiniMax-M4",
		provider: "MiniMax",
		colorVar: "ds-amber",
		price: {
			currency: "CNY",
			input: 5,
			cacheHit: .3,
			output: 20
		}
	},
	{
		key: "minimax-m4-highspeed",
		name: "MiniMax-M4-Highspeed",
		provider: "MiniMax",
		colorVar: "ds-amber",
		price: {
			currency: "CNY",
			input: 10,
			cacheHit: .6,
			output: 40
		}
	},
	{
		key: "step-5",
		name: "Step 5",
		provider: "阶跃星辰",
		colorVar: "dsw-static-neutral-bluish-400",
		price: {
			currency: "CNY",
			input: 7,
			cacheHit: .7,
			output: 20
		}
	},
	{
		key: "step-1o-turbo-vision",
		name: "Step 1o Turbo Vision",
		provider: "阶跃星辰",
		colorVar: "dsw-static-neutral-bluish-400",
		price: {
			currency: "CNY",
			input: 2.5,
			cacheHit: .5,
			output: 8
		}
	},
	{
		key: "stepaudio-3-chat",
		name: "StepAudio 3 Chat",
		provider: "阶跃星辰",
		colorVar: "dsw-static-neutral-bluish-400",
		price: {
			currency: "CNY",
			input: 2.7,
			cacheHit: .7,
			output: 22
		}
	},
	{
		key: "stepaudio-2.5-chat",
		name: "StepAudio 2.5 Chat",
		provider: "阶跃星辰",
		colorVar: "dsw-static-neutral-bluish-400",
		price: {
			currency: "CNY",
			input: 13,
			cacheHit: 3,
			output: 32
		}
	},
	{
		key: "doubao-seed-2.2-turbo",
		name: "Doubao Seed 2.2 Turbo",
		provider: "字节豆包",
		colorVar: "ds-red",
		price: {
			currency: "CNY",
			input: 3,
			cacheHit: .15,
			output: 15
		}
	},
	{
		key: "coze-2.2-turbo",
		name: "Coze 2.2 Turbo",
		provider: "字节豆包",
		colorVar: "ds-red",
		price: {
			currency: "CNY",
			input: 3,
			cacheHit: .15,
			output: 15
		}
	},
	{
		key: "doubao-seed-2.0-mini",
		name: "Doubao Seed 2.0 Mini",
		provider: "字节豆包",
		colorVar: "ds-red",
		price: {
			currency: "CNY",
			input: .2,
			cacheHit: .04,
			output: 2
		}
	},
	{
		key: "doubao-seed-translation",
		name: "Doubao Seed Translation",
		provider: "字节豆包",
		colorVar: "ds-red",
		price: {
			currency: "CNY",
			input: 1.2,
			cacheHit: 0,
			output: 3.6
		}
	},
	{
		key: "qwen4-35b-a3b",
		name: "Qwen4 35B A3B",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .4,
			cacheHit: .02,
			output: 2.4
		}
	},
	{
		key: "qwen3.5-397b-a17b",
		name: "Qwen3.5 397B A17B",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 1.2,
			cacheHit: 0,
			output: 7.2
		}
	},
	{
		key: "qwen3.5-122b-a10b",
		name: "Qwen3.5 122B A10B",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .8,
			cacheHit: 0,
			output: 6.4
		}
	},
	{
		key: "qwen3.5-35b-a3b",
		name: "Qwen3.5 35B A3B",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .4,
			cacheHit: 0,
			output: 3.2
		}
	},
	{
		key: "qwen3.5-27b",
		name: "Qwen3.5 27B",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .6,
			cacheHit: 0,
			output: 4.8
		}
	},
	{
		key: "qwen3.5-omni-flash",
		name: "Qwen3.5 Omni Flash",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 2.2,
			cacheHit: 0,
			output: 13.3
		}
	},
	{
		key: "qwen3.5-omni-plus",
		name: "Qwen3.5 Omni Plus",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 7,
			cacheHit: 0,
			output: 40
		}
	},
	{
		key: "qwen-doc-turbo",
		name: "Qwen Doc Turbo",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .6,
			cacheHit: 0,
			output: 1
		}
	},
	{
		key: "qwen-long",
		name: "Qwen Long",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .5,
			cacheHit: 0,
			output: 2
		}
	},
	{
		key: "qwen-vl-ocr",
		name: "Qwen VL OCR",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .3,
			cacheHit: 0,
			output: .5
		}
	},
	{
		key: "qwen-mt-plus",
		name: "Qwen MT Plus",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: 1.8,
			cacheHit: 0,
			output: 5.4
		}
	},
	{
		key: "qwen-mt-flash",
		name: "Qwen MT Flash",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .7,
			cacheHit: 0,
			output: 1.95
		}
	},
	{
		key: "qwen-mt-lite",
		name: "Qwen MT Lite",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .6,
			cacheHit: 0,
			output: 1.6
		}
	},
	{
		key: "tongyi-intent-detect-v3",
		name: "Tongyi Intent Detect V3",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .4,
			cacheHit: 0,
			output: 1
		}
	},
	{
		key: "qwen-plus-character",
		name: "Qwen Plus Character",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .8,
			cacheHit: .16,
			output: 2
		}
	},
	{
		key: "qwen-flash-character",
		name: "Qwen Flash Character",
		provider: "阿里通义",
		colorVar: "dsw-static-orange-400",
		price: {
			currency: "CNY",
			input: .25,
			cacheHit: .05,
			output: 1.5
		}
	},
	{
		key: "claude-opus-5-6",
		name: "Claude Opus 5.6",
		provider: "Anthropic",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 4,
			cacheHit: .2,
			output: 20
		}
	},
	{
		key: "claude-sonnet-5-6",
		name: "Claude Sonnet 5.6",
		provider: "Anthropic",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: 2,
			cacheHit: .1,
			output: 10
		}
	},
	{
		key: "gpt-6.3-astra",
		name: "GPT-6.3 Astra",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 8,
			cacheHit: .4,
			output: 40
		}
	},
	{
		key: "gpt-6.3-astra-healthcare",
		name: "GPT-6.3 Astra Healthcare",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 8,
			cacheHit: .4,
			output: 40
		}
	},
	{
		key: "gpt-6.1-terra-healthcare",
		name: "GPT-6.1 Terra Healthcare",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: 1,
			cacheHit: .05,
			output: 5
		}
	},
	{
		key: "gpt-6-luna-healthcare",
		name: "GPT-6 Luna Healthcare",
		provider: "OpenAI",
		colorVar: "ds-green",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .01,
			output: .5
		}
	},
	{
		key: "gemini-helium",
		name: "Gemini Helium",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 1.5,
			cacheHit: .075,
			output: 7.5
		}
	},
	{
		key: "gemini-3.5-live-translate-preview",
		name: "Gemini 3.5 Live Translate Preview",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 3.5,
			cacheHit: 0,
			output: 21
		}
	},
	{
		key: "gemini-3.1-flash-tts-preview",
		name: "Gemini 3.1 Flash TTS Preview",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 1,
			cacheHit: 0,
			output: 20
		}
	},
	{
		key: "gemini-2.5-flash-preview-tts",
		name: "Gemini 2.5 Flash Preview TTS",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: .5,
			cacheHit: 0,
			output: 10
		}
	},
	{
		key: "gemini-2.5-pro-preview-tts",
		name: "Gemini 2.5 Pro Preview TTS",
		provider: "Google",
		colorVar: "dsw-static-blue-600",
		price: {
			currency: "USD",
			input: 1,
			cacheHit: 0,
			output: 20
		}
	},
	{
		key: "muse-ember-1.1",
		name: "Muse Ember 1.1",
		provider: "Meta",
		colorVar: "ds-red",
		price: {
			currency: "USD",
			input: .07,
			cacheHit: .002,
			output: .35
		}
	},
	{
		key: "mistral-5-flash",
		name: "Mistral 5 Flash",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .21,
			cacheHit: .025,
			output: .6
		}
	},
	{
		key: "mistral-5-nano",
		name: "Mistral 5 Nano",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .105,
			cacheHit: .0125,
			output: .3
		}
	},
	{
		key: "ministral-14b-latest",
		name: "Ministral 3 14B (latest)",
		provider: "Mistral AI",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .2,
			cacheHit: .02,
			output: .2
		}
	},
	{
		key: "solar-mini-4-5",
		name: "Solar Mini 4.5",
		provider: "Upstage",
		colorVar: "ds-amber",
		price: {
			currency: "USD",
			input: .03,
			cacheHit: .003,
			output: .12
		}
	},
	{
		key: "solar-mini4",
		name: "Solar Mini 4",
		provider: "Upstage",
		colorVar: "ds-amber",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .01,
			output: .4
		}
	},
	{
		key: "solar-pro4",
		name: "Solar Pro 4",
		provider: "Upstage",
		colorVar: "ds-amber",
		price: {
			currency: "USD",
			input: .3,
			cacheHit: .06,
			output: 1.2
		}
	},
	{
		key: "subq-savant-1.4",
		name: "SubQ Savant 1.4",
		provider: "SubQ",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .01,
			output: .5
		}
	},
	{
		key: "subq-savant-1.5",
		name: "SubQ Savant 1.5",
		provider: "SubQ",
		colorVar: "ds-violet",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .01,
			output: .5
		}
	},
	{
		key: "mercury-3",
		name: "Mercury 3",
		provider: "Inception",
		colorVar: "ds-blue",
		price: {
			currency: "USD",
			input: .1,
			cacheHit: .01,
			output: .35
		}
	},
	{
		key: "mercury-2.5",
		name: "Mercury 2.5",
		provider: "Inception",
		colorVar: "ds-blue",
		price: {
			currency: "USD",
			input: .2,
			cacheHit: .02,
			output: .75
		}
	},
	{
		key: "mercury-2",
		name: "Mercury 2",
		provider: "Inception",
		colorVar: "ds-blue",
		price: {
			currency: "USD",
			input: .25,
			cacheHit: .025,
			output: .75
		}
	},
	{
		key: "mercury-edit-2",
		name: "Mercury Edit 2",
		provider: "Inception",
		colorVar: "ds-blue",
		price: {
			currency: "USD",
			input: .25,
			cacheHit: .025,
			output: .75
		}
	},
	{
		key: "command-a-translate-08-2025",
		name: "Command A Translate",
		provider: "Cohere",
		colorVar: "ds-cyan",
		price: {
			currency: "USD",
			input: 2.5,
			cacheHit: 0,
			output: 10
		}
	},
	{
		key: "command-r7b-arabic-02-2025",
		name: "Command R7B Arabic",
		provider: "Cohere",
		colorVar: "ds-cyan",
		price: {
			currency: "USD",
			input: .0375,
			cacheHit: 0,
			output: .15
		}
	},
	{
		key: "command-a-vision-07-2025",
		name: "Command A Vision",
		provider: "Cohere",
		colorVar: "ds-cyan",
		price: {
			currency: "USD",
			input: 2.5,
			cacheHit: 0,
			output: 10
		}
	},
	{
		key: "other",
		name: "其他模型",
		provider: "Custom",
		colorVar: "dsw-static-neutral-bluish-500",
		price: {
			currency: "CNY",
			input: 0,
			cacheHit: 0,
			cacheMiss: 0,
			output: 0
		}
	}
].map(withCacheWritePrice);
/**
* 真实 provider model id → 计费目录键（`MODEL_CATALOG[].key`）的映射。未知 id
* 原样保留并落回 `other`（未知模型不估算费用）。聚合层（aggregate.ts）在折叠时
* 用同一张表把日志里的 model id 归并为目录键，客户端渲染（`modelOf`）也按它
* 解析，两侧共用一份映射，避免同一模型两侧不一致导致「未收录」。
*/
const BUILTIN_MODEL_KEY_ALIASES = {
	"claude-opus-4-5-20251101": "claude-opus-4-5",
	"claude-sonnet-4-5-20250929": "claude-sonnet-4-5",
	"gemini-3.6-flash": "gemini-flash",
	"gemini-3-6-flash": "gemini-flash",
	"gemini-pro-latest": "gemini-pro",
	"gemini-3-pro-image": "gemini-3-pro-image-preview",
	"gemini-3.1-flash-image": "gemini-3.1-flash-image-preview",
	"qwen3.5-plus": "qwen-plus",
	"qwen3.5-flash": "qwen-flash",
	"qwen3-vl-235b-a22b-instruct": "qwen3-vl-235b-a22b",
	"kimi-k2.7-code": "kimi",
	"doubao-seed-2.0-pro": "doubao",
	"doubao-seed-2-0-pro": "doubao",
	"doubao-seed-1.6": "doubao-1.6",
	"doubao-seed-1-8": "doubao-seed-1.8",
	"doubao-seed-1-6-flash": "doubao-seed-1.6-flash",
	"doubao-seed-1-6-vision": "doubao-seed-1.6-vision",
	"zai-glm-5-2": "glm",
	"zai-glm-5-3": "glm-5.3",
	"zai-glm-5-3-flash": "glm-5.3-flash",
	"deepseek-v4-flash": "flash",
	"deepseek-v4-flash-vision-exp": "flash-vision-exp",
	"deepseek-v4.1-flash": "flash",
	"deepseek-v4.1": "flash",
	"deepseek-v4.1-flash-expires-on-0910": "flash",
	"deepseek-flash": "flash",
	"deepseek-v4.1-flash-1017": "flash",
	"deepseek/deepseek-v4.1-flash": "flash",
	"deepseek/deepseek-v4.1-flash-1017": "flash",
	"deepseek/deepseek-flash": "flash",
	"deepseek/deepseek-v4-pro": "pro",
	"deepseek-v4-pro": "pro",
	"glm-5.2": "glm",
	"glm-4.5-air": "glm-4.5-air",
	"glm-4.5air": "glm-4.5-air",
	"glm-4.7": "glm-4.7",
	"glm-5-turbo": "glm-5-turbo",
	"glm-5.1": "glm-5.1",
	"glm-5.3-flash": "glm-5.3-flash",
	"glm-5.3-flashx": "glm-5.3-flashx",
	"glm-5.3-flash-x": "glm-5.3-flashx",
	"glm-5v-turbo": "glm-5v-turbo",
	"glm-5v.1": "glm-5v-turbo",
	"mistral-medium-3.5": "mistral-medium-2604",
	"open-mistral-nemo": "mistral-nemo",
	"claude-opus-4-6": "claude-opus-4-6",
	"claude-opus-4.6": "claude-opus-4-6",
	"claude-sonnet-4-6": "claude-sonnet-4-6",
	"claude-sonnet-4.6": "claude-sonnet-4-6",
	"claude-haiku-4-5": "claude-haiku-4-5",
	"claude-haiku-4.5": "claude-haiku-4-5",
	"claude-opus-5": "claude-opus-5",
	"claude-sonnet-5": "claude-sonnet-5",
	"claude-fable-5-1": "claude-fable-5-1",
	"claude-fable-5.1": "claude-fable-5-1",
	"claude-fable": "claude-fable-5-1",
	"claude-mythos-5-1": "claude-fable-5-1",
	"claude-mythos-5.1": "claude-fable-5-1",
	"claude-haiku-5-5": "claude-haiku-5-5",
	"claude-haiku-5.5": "claude-haiku-5-5",
	"claude-opus-5-5": "claude-opus-5-5",
	"claude-opus-5.5": "claude-opus-5-5",
	"claude-sonnet-5-5": "claude-sonnet-5-5",
	"claude-sonnet-5.5": "claude-sonnet-5-5",
	"claude-opus-4-7": "claude-opus-4-7",
	"claude-opus-4.7": "claude-opus-4-7",
	"claude-opus-4-8": "claude-opus-4-8",
	"claude-opus-4.8": "claude-opus-4-8",
	"claude-fable-5": "claude-fable-5",
	"claude-haiku-4-5-20251001": "claude-haiku-4-5",
	"mistral-large-2512": "mistral-large-2512",
	"mistral-large-3": "mistral-large-2512",
	"mistral-small-2603": "mistral-small-2603",
	"mistral-small-4": "mistral-small-2603",
	"ministral-8b-latest": "ministral-8b-latest",
	"ministral-8b": "ministral-8b-latest",
	"command-a-03-2025": "command-a-03-2025",
	"command-a": "command-a-03-2025",
	"command-r-08-2024": "command-r-08-2024",
	"command-r": "command-r-08-2024",
	"hy3": "hunyuan",
	"hy4": "hunyuan-hy4",
	"hunyuan-hy4": "hunyuan-hy4",
	"hy4-preview": "hunyuan-hy4-preview",
	"hunyuan-hy4-preview": "hunyuan-hy4-preview",
	"hy4-flash": "hunyuan-hy4-flash",
	"hunyuan-hy4-flash": "hunyuan-hy4-flash",
	"longcat-2.0": "longcat-2.0",
	"longcat-2": "longcat-2.0",
	"minicpm-v-4.5": "minicpm-v-4.5",
	"minicpm-v-4.5-thinking": "minicpm-v-4.5",
	"ernie-4.5": "ernie-4.5",
	"ernie-4.5-300b": "ernie-4.5",
	"dots-3-note-preview": "dots-3-note-preview",
	"dots-3-note": "dots-3-note-preview",
	"dots3-note-preview": "dots-3-note-preview",
	"rednote-dots3": "dots-3-note-preview",
	"doubao-seed-evolving": "doubao-seed-evolving",
	"doubao-seed-evolve": "doubao-seed-evolving",
	"doubao-seed-2.1-pro": "doubao-seed-2.1-pro",
	"doubao-seed-2.1-pro-290000": "doubao-seed-2.1-pro",
	"doubao-seed-2.1-turbo": "doubao-seed-2.1-turbo",
	"doubao-seed-2-1-turbo": "doubao-seed-2.1-turbo",
	"doubao-seed-2.1-lite": "doubao-seed-2.1-lite",
	"doubao-seed-2-1-lite": "doubao-seed-2.1-lite",
	"qwen3.8-max": "qwen-3.8-max",
	"qwen3.8-flash": "qwen-3.8-flash",
	"qwen3.8-27b": "qwen-3.8-27b",
	"qwen-3.8-27b": "qwen-3.8-27b",
	"qwen3.7-max": "qwen-max",
	"qwen3.6-max": "qwen3.6-max",
	"qwen3.6-max-preview": "qwen3.6-max",
	"qwen3-coder-plus": "qwen3-coder-plus",
	"qwen3-coder": "qwen3-coder",
	"qwen3-coder-480b": "qwen3-coder",
	"glm-4.5-x": "glm-4.5-x",
	"glm-4.5x": "glm-4.5-x",
	"glm-5.2-fast": "glm-5.2-fast",
	"glm-5.2f": "glm-5.2-fast",
	"kimi-k3-fast": "kimi-k3-fast",
	"kimi-k3f": "kimi-k3-fast",
	"kimi-for-coding": "kimi-k2.8-preview",
	"kimi-k2.7-code-fast": "kimi-k2.7-code-fast",
	"kimi-k2.7-code-f": "kimi-k2.7-code-fast",
	"kimi-k2.6-fast": "kimi-k2.6-fast",
	"kimi-k2.6-turbo": "kimi-k2.6-turbo",
	"kimi-k2-thinking-turbo": "kimi-k2-thinking-turbo",
	"doubao-seed-2.0-code": "doubao-seed-2.0-code",
	"doubao-seed-2-0-code": "doubao-seed-2.0-code",
	"doubao-seed-2.0-lite": "doubao-seed-2.0-lite",
	"doubao-seed-2-0-lite": "doubao-seed-2.0-lite",
	"qwen-max": "qwen-max",
	"hunyuan-t1": "hunyuan-t1",
	"step-3.7-flash": "step",
	"seed-2.0-mini": "doubao-mini",
	"k3": "kimi-k3",
	"kimi-k3": "kimi-k3",
	"kimi-k3.1-pro": "kimi-k3.1-pro",
	"kimi-k3.1-pro-highspeed": "kimi-k3.1-pro-highspeed",
	"k3.2-flash": "kimi-k3.2-flash",
	"k3.1-pro": "kimi-k3.1-pro",
	"k3.1-pro-highspeed": "kimi-k3.1-pro-highspeed",
	"k3-256k": "kimi-k3",
	"kimi-k2.8-preview": "kimi-k2.8-preview",
	"kimi-k2.8": "kimi-k2.8-preview",
	"kimi-k2-8-preview": "kimi-k2.8-preview",
	"kimi-k2-8": "kimi-k2.8-preview",
	"k2.8-preview": "kimi-k2.8-preview",
	"k2.8": "kimi-k2.8-preview",
	"minimax-m1": "minimax",
	"minimax-m2": "minimax",
	"minimax-m3": "minimax",
	"minimax-m2.7": "minimax-m2.7",
	"minimax-m2.7-highspeed": "minimax-m2.7-highspeed",
	"minimax-m2.7-high-speed": "minimax-m2.7-highspeed",
	"minimax-m2-7": "minimax-m2.7",
	"minimax-m2-7-highspeed": "minimax-m2.7-highspeed",
	"minimax-m2-7-high-speed": "minimax-m2.7-highspeed",
	"minimax-m3.1-flash": "minimax-m3.1-flash",
	"minimax-m3-1-flash": "minimax-m3.1-flash",
	"minimax-m3.1-flash-preview": "minimax-m3.1-flash-preview",
	"minimax-m3-1-flash-preview": "minimax-m3.1-flash-preview",
	"u2-flash": "u2-flash",
	"u2": "u2",
	"u2-med": "u2-med",
	"gpt-6": "gpt-6-astra",
	"gpt-6-astra": "gpt-6-astra",
	"gpt-6-sol": "gpt-6-sol",
	"gpt-6-luna": "gpt-6-luna",
	"gpt-5.5": "gpt-5.5",
	"gpt-6.1-sol": "gpt-6.1-sol",
	"gpt-6-1-sol": "gpt-6.1-sol",
	"gemini-3.8-flash": "gemini-3.8-flash",
	"gemini-3-8-flash": "gemini-3.8-flash",
	"gemini-3.7-flash": "gemini-3.7-flash",
	"gemini-3-7-flash": "gemini-3.7-flash",
	"grok-build-0.1": "grok-build-0.1",
	"grok-build": "grok-build-0.1",
	"grok-4.5": "grok-4.5",
	"grok-4-5": "grok-4.5",
	"grok-4.6": "grok",
	"grok-4-6": "grok",
	"gpt-image-2": "gpt-image-2",
	"gpt-image-2.5-sunburst": "gpt-image-2.5-sunburst",
	"gpt-image-2-5-sunburst": "gpt-image-2.5-sunburst",
	"qwen4-max": "qwen4-max",
	"gpt-6.2-sol": "gpt-6.2-sol",
	"gpt-6.2-astra": "gpt-6.2-astra",
	"gpt-6.2-astra-healthcare": "gpt-6.2-astra-healthcare",
	"gpt-6-astra-healthcare": "gpt-6-astra-healthcare",
	"gpt-6.2-sol-healthcare": "gpt-6.2-sol-healthcare",
	"gpt-6.1-sol-healthcare": "gpt-6.1-sol-healthcare",
	"gemini-4-neon": "gemini-4-neon",
	"gemini-4-hydrogen": "gemini-4-hydrogen",
	"gemini-4-carbon": "gemini-4-carbon",
	"claude-fable-5-2": "claude-fable-5-2",
	"glm-5.3-flashx-legal": "glm-5.3-flashx-legal",
	"muse-ember-1.0": "muse-ember-1.0"
};
//#endregion
//#region lib/types/pricing-shared.js
/**
* Live-pricing wire types shared by the node half (which fetches and caches
* once at boot) and the browser half (which applies the overrides on top of
* the built-in catalog). An absent field means the built-in value still
* applies — the dashboard degrades to the catalog, never to fabricated data.
*/
const BALANCE_CLIENT_HEADERS = {
	version: "x-dsh-billing-client-version",
	locale: "x-dsh-billing-client-locale",
	timezone: "x-dsh-billing-client-timezone-offset"
};
/**
* 宿主内置的两条 DeepSeek 通道的路由 id（宿主包 `llm-deepseek-api-key` /
* `llm-deepseek-account` 注册，`0.1.2-alpha.1` ~ `0.2.3-alpha.3` 全程稳定）：
*
* - `deepseek-official`：平台 API key 通道，花的是用户自己的 DeepSeek 平台
*   账户余额（凭据 ref 默认 `DEEPSEEK_API_KEY`）；
* - `deepseek-account`：登录账号通道，花的是宿主登录钱包的余额。
*
* 两条通道都**不在 llm-pi-ai 路由表里**（插件自造的 `deepseek` 路由 id 与它们
* 不同）。钱包归属必须按宿主通道 id 认，否则内置通道的用量桶认不到任何钱包
* （issue #141：悬浮卡显示「余额不可确认」）。
*/
const DEEPSEEK_PLATFORM_ROUTE = "deepseek-official";
const DEEPSEEK_LOGIN_ROUTE = "deepseek-account";
const officialApiHosts = /* @__PURE__ */ new Set([
	"api.deepseek.com",
	"api.openai.com",
	"open.bigmodel.cn",
	"api.moonshot.cn",
	"api.siliconflow.cn",
	"api.stepfun.com",
	"api.x.ai",
	"api.anthropic.com",
	"generativelanguage.googleapis.com"
]);
/** A known first-party API is excluded from both relay quota discovery and manual relay tariffs. */
function isOfficialApiHostname(hostname) {
	return officialApiHosts.has(hostname.toLowerCase().replace(/\.$/, ""));
}
/** Source metadata is public in stats. Never carry URL userinfo, paths or query strings. */
function safeSiteOrigin(value) {
	try {
		const url = new URL(value);
		return /^https?:$/.test(url.protocol) ? url.origin : "";
	} catch {
		return "";
	}
}
/** Keep human-readable route IDs, including non-Latin names, but never endpoints or key material. */
function safeRouteId(value) {
	if (typeof value !== "string" || value.length > 160 || value !== value.trim()) return "";
	if (/^(?:\.{1,2}\/|(?:bearer|basic) )/i.test(value)) return "";
	if (!/^[\p{L}\p{N}_.+ -]+(?:\/\d+)?$/u.test(value)) return "";
	return /(?:^|[ +._-])(?:sk[-_]|AIza|gh[pousr]_|AKIA|eyJ[\w-]*\.)/i.test(value) ? "" : value;
}
function siteBucketKey(ref) {
	if (ref.kind === "site") {
		const origin = safeSiteOrigin(ref.origin ?? "");
		if (origin) return `site:${origin}`;
	}
	const route = safeRouteId(ref.provider);
	return route ? `${ref.kind === "direct" ? "direct" : "unresolved"}:${route}` : "unknown";
}
function siteKeyParts(siteKey) {
	const colon = siteKey.indexOf(":");
	const value = siteKey.slice(colon + 1).trim();
	if (colon > 0 && value) {
		const kind = siteKey.slice(0, colon);
		if (kind === "site") {
			const origin = safeSiteOrigin(value);
			if (origin) return {
				kind,
				origin
			};
		} else if (safeRouteId(value)) {
			if (kind === "direct") return {
				kind,
				route: value
			};
			if (kind === "unresolved") return {
				kind: "unknown",
				route: value
			};
		}
	}
	return { kind: "unknown" };
}
/** Canonicalize historical bucket keys before exposing legacy snapshots or folds. */
function safeSiteKey(key) {
	const parts = siteKeyParts(key);
	if (parts.kind === "site") return `site:${parts.origin}`;
	return parts.route ? `${parts.kind === "direct" ? "direct" : "unresolved"}:${parts.route}` : "unknown";
}
/** New servers declare coverage explicitly, including for errors. Legacy rows need an exact route or alias. */
function balanceCoversSite(row, siteKey) {
	const parts = siteKeyParts(siteKey);
	if (parts.kind === "site") return row.walletKind !== "account" && row.sourceOrigin === parts.origin;
	if (parts.kind !== "direct") return false;
	return row.attributedRoutes?.includes(parts.route) ?? (row.sourceRoute === parts.route || row.sourceRouteAliases?.includes(parts.route) === true);
}
//#endregion
//#region lib/types/aggregate.js
/**
* Real-usage aggregation: folds every persisted session log into the
* usage-stats document the dashboard renders.
*
* Each LLM call is attributed to the `message.source` carried by its own
* `assistant/message` event (copied from the request at write time); the
* sparse `request/header` is only a fallback. Costs are estimated with the
* shared billing catalog (`pricing.ts`, in CNY), so only models the catalog
* prices incur a cost — subscription-plan routes and unknown models price
* zero while their tokens still count. Pure functions only: the persistence
* handle is injected, so the fold is unit-testable without a host.
*/
/** 会话日志偏移：宿主 0.1.2-alpha.4 前的 dsh-session/types 不导出 SessionLogOffset
* 值，具名导入让这些宿主装载即崩（v1.4.19~v1.4.22 实测，alpha.3 真机复现）；
* namespace 导入不做具名导出校验，缺导出时退化为恒等——偏移类型是
* BrandedNumber，值域与 number 同构，老宿主的 readFrom 原样收数字。 */
const sessionLogOffsetOf = sessionTypes.SessionLogOffset ?? ((value) => value);
/**
* 走订阅套餐（coding / token plan / opencode 订阅）的 provider id：这些通道的
* 调用按套餐计费，不再按 token 计费，因此即使模型 id 与计费表撞名也一律豁免。
* 此列表保留为显式配置的参考基线；聚合层缺省改用与订阅卡一致的
* `isSubscriptionProviderId` 判定（覆盖本列表与全部 `*-token-plan` / `*-coding` 变体），
* 部署仍可在 plugin config 的 `subscriptionProviders` 中显式覆盖。
*/
const DEFAULT_SUBSCRIPTION_PROVIDERS = [
	"kimi-coding",
	"zai-coding-cn",
	"opencode",
	"opencode-go",
	"dsh-opencode-go",
	"qwen-token-plan",
	"qwen-token-plan-cn",
	"xiaomi-token-plan-ams",
	"xiaomi-token-plan-cn",
	"xiaomi-token-plan-sgp",
	"tencent-token-plan",
	"grok"
];
/**
* 官方渠道 provider id 判定：`deepseek` 前缀（DeepSeek 官方直连）视为官方，
* 其余 provider（第三方中转/代理）视为「三方」。用于「官方 vs 三方」token、
* 调用与费用分桶展示；部署可由配置覆盖（见 {@link AggregateOptions}）。
*/
function isOfficialProvider(provider) {
	return /^deepseek(?:-[a-z0-9-]+)?$/i.test(provider.trim());
}
/**
* 已知的「第三方插件注册 adapter」通道名单：这些 provider 由别的插件经
* `ctx.llm.registerAdapter` 注册，**不经 llm-pi-ai 路由表**，因此
* {@link siteRefOf} 的路由查询必然 miss。与订阅豁免（issue #37 的 grok
* build）同构：显式列出、不做「猜通道」的通用发现——猜错会把来源不明的
* 路由也归位成可计价通道，违背 issue #82「支出主体无法核实不计价」的初衷。
*
* 收录语义：这些通道的支出主体是可核实的（WorkBuddy = 腾讯 WorkBuddy
* 桌面 App 账号），计费用模型官方目录价折算 Token 成本，与积分制解耦。
* 它们**不是** DeepSeek 官方渠道——{@link isOfficialProvider} 与
* {@link officialChannelOf} 都不会因本名单把调用算进官方口径。
*/
const KNOWN_ADAPTER_PROVIDERS = /* @__PURE__ */ new Set(["workbuddy", "workbuddy-ai"]);
/**
* 一个 provider 是否命中已知 adapter 通道名单。判定与 {@link isOfficialProvider}
* 同姿态：trim + 大小写不敏感——dsh-workbuddy-connect 注册的是小写 id
*（`workbuddy` / `workbuddy-ai`），宿主不强制 route 小写，按大小写归一化可避免
* 日志里出现大小写变体时静默落回 unknown 桶。路由表命中仍优先于本名单
*（见 {@link siteRefOf}），用户自配的大小写变体走配置路径。
*/
function isKnownAdapterProvider(provider) {
	return KNOWN_ADAPTER_PROVIDERS.has(provider.trim().toLowerCase());
}
/** DeepSeek 官方直连端点的归一化 origin（`siteOriginOf` 口径）：有 baseURL 的路由只有它算官方。 */
const OFFICIAL_DEEPSEEK_ORIGIN = "https://api.deepseek.com";
/**
* 官方渠道判定（通道优先）：显式 `officialProviderIds` 配置最优先；否则看站点归组——
* 有 baseURL 的路由只有 origin 为 DeepSeek 官方域才算官方（修复：名为 `deepseek-*`
* 的中转/网关路由曾被按 id 前缀误判为官方，腾讯网关的 DeepSeek 全被计成官方渠道）；
* 直连路由（配置在册、无 baseURL）与路由表查不到的未知名都退回按 provider id
* 前缀判定——宿主内置的官方直连不经 llm-pi-ai 路由，其 provider 名不在路由表中，
* 按 unknown 一刀切会把它错杀成三方（回归修复）；配置外的同名网关残留可用
* `routeAliases` 显式归位到真实通道。
*/
function officialChannelOf(provider, ref, officialProviderIds) {
	if (ref.kind === "unknown" || ref.kind === "direct" && !safeRouteId(provider)) return false;
	if (officialProviderIds !== void 0) return officialProviderIds.has(provider);
	if (ref.kind === "site") return ref.origin === OFFICIAL_DEEPSEEK_ORIGIN;
	return isOfficialProvider(provider);
}
/** 一个 provider 是否走订阅套餐计费（豁免按 token 计价）。 */
function isSubscriptionCall(subscription, provider) {
	return typeof subscription === "function" ? subscription(provider) : subscription.has(provider);
}
/** 仅保留 HTTP(S) origin；非法端点不能作为站点证据。 */
const siteOriginOf = safeSiteOrigin;
function aliasedProvider(provider, aliases) {
	return Object.hasOwn(aliases, provider) ? aliases[provider] : provider;
}
/**
* 把一个 provider 路由归类为站点引用。判定顺序（与路由在 provider 配置里的状态一致）：
* - 路由存在于当前配置且配了 baseURL → 中转站 `site`（按 origin 归组，同站多 key 合并）；
* - 路由存在于当前配置但无 baseURL → 厂商直连 `direct`；
* - 路由不在当前配置里：内置官方直连（`deepseek` / `deepseek-*` 形态，不经 llm-pi-ai
*   网关）按 `direct` 归位——unknown 一刀切会把官方直连的费用堆进「未知路由」组、
*   且不算官方渠道（回归修复）；订阅豁免命中的通道（显式 `subscriptionProviders`
*   配置或判定函数）同样按 `direct` 归位——订阅管理类插件注册的通道不经路由表，
*   unknown 桶既掩盖归属又按 token 误计费（issue #37 的 grok build）；已知的第三方
*   插件注册 adapter 通道（{@link KNOWN_ADAPTER_PROVIDERS}，如 workbuddy）同样按
*   `direct` 归位——支出主体可核实、按模型官方目录价计 Token 成本，unknown 桶会让
*   费用恒为 0；其余配置外名称保留 unknown（无法核实通道）。
* @param provider - 会话日志里的 provider 路由名（request/header 的 `config.provider`）。
* @param routes - 当前 provider 路由视图（来自 llm-pi-ai providers）。
* @param opts - `subscription`：该调用是否已被订阅豁免判定命中。
*/
function siteRefOf(provider, routes, opts = {}) {
	if (!provider) return {
		kind: "unknown",
		provider: ""
	};
	const view = Object.hasOwn(routes, provider) ? routes[provider] : void 0;
	if (view !== void 0) {
		if (view.baseURL !== void 0) {
			const origin = siteOriginOf(view.baseURL);
			return origin ? {
				kind: "site",
				origin,
				provider
			} : {
				kind: "unknown",
				provider
			};
		}
		return {
			kind: "direct",
			provider
		};
	}
	if (isOfficialProvider(provider)) return {
		kind: "direct",
		provider
	};
	if (opts.subscription === true) return {
		kind: "direct",
		provider
	};
	if (isKnownAdapterProvider(provider)) return {
		kind: "direct",
		provider
	};
	return {
		kind: "unknown",
		provider
	};
}
/** Compare identifiers present in usage against the inventories readable this round. */
function historicalChannelStatus(keys, routes, settingsReadable, registryReadable) {
	const status = {};
	const origins = new Set(Object.values(routes).flatMap((view) => view.baseURL ? [siteOriginOf(view.baseURL)] : []));
	for (const key of keys) {
		const parts = siteKeyParts(key);
		if (parts.kind === "site") {
			if (!origins.has(parts.origin)) status[key] = settingsReadable ? "missing" : "unverified";
		} else if (parts.route && Object.hasOwn(routes, parts.route) && routes[parts.route]?.baseURL !== void 0 && !siteOriginOf(routes[parts.route].baseURL)) status[key] = "broken";
		else if (parts.route && (parts.kind === "direct" && routes[parts.route]?.baseURL !== void 0 || !Object.hasOwn(routes, parts.route))) {
			if (parts.kind === "direct" && [
				"deepseek",
				"deepseek-official",
				"deepseek-account"
			].includes(parts.route) && !Object.hasOwn(routes, parts.route)) continue;
			status[key] = settingsReadable && registryReadable ? "missing" : "unverified";
		} else if (parts.kind === "unknown" && parts.route) status[key] = "unverified";
	}
	return status;
}
/**
* 站点桶按范围求和（usage_stats 工具的 bySite/relay 口径）：bySite 全量累计；
* relay 只计中转站桶（`site:<origin>` 键）——`direct:*` 与 `unknown` 不计入，
* 否则 relay 总额与 all 相同，中转站费用被高估。
*/
function sumSiteBuckets(bySite, range) {
	let cost = 0;
	let calls = 0;
	let input = 0;
	let output = 0;
	for (const [bucket, usage] of Object.entries(bySite)) {
		if (range === "relay" && siteKeyParts(bucket).kind !== "site") continue;
		cost += usage.cost;
		calls += usage.calls;
		input += usage.input;
		output += usage.output;
	}
	return {
		cost,
		calls,
		input,
		output
	};
}
/** Zeroed usage accumulator. */
function emptyUsage() {
	return {
		calls: 0,
		input: 0,
		output: 0,
		cacheHit: 0,
		cacheMiss: 0,
		cost: 0,
		reasoning: 0,
		officialCalls: 0,
		officialCost: 0
	};
}
/**
* Fold one token usage event into an accumulator and re-price its cost.
* The stats `input` is the TOTAL prompt tokens (cacheHit + cacheMiss), so the
* miss bucket is uncached input plus cache writes.
* @param acc - the accumulator to mutate.
* @param usage - the provider-reported usage of one call.
* @param key - the billing-catalog key this call belongs to.
* @param subscription - whether the call went through a subscription plan; such calls never cost money.
* @param timeMs - the call's wall-clock time (epoch ms); drives peak/off-peak pricing.
* @param official - whether the call went through the official DeepSeek channel (vs a third-party relay).
* @param pricedCost - 调用方预算好的本次费用（同一条消息折叠进多个桶时计价结果相同，
*   逐桶重算会让最热路径付出 N 倍常数）；提供时跳过内部的计价闸门与计算，
*   调用方保证其已按 `!subscription && isPriced(key)` 判定。
* @param unverifiedChannel - 本次调用是否来自未知通道（配置外 provider）。未知通道的
*   支出主体无法核实，费用一律记 0（token 照常统计，issue #82）。
*/
function foldUsage(acc, usage, key, subscription, timeMs, official = false, pricedCost, unverifiedChannel = false) {
	const cacheHit = usage.cacheReadTokens ?? 0;
	const cacheWrite = usage.cacheWriteTokens ?? 0;
	const cacheMiss = usage.inputTokens + cacheWrite;
	acc.calls += 1;
	acc.input += usage.inputTokens + cacheHit + cacheWrite;
	acc.output += usage.outputTokens;
	acc.reasoning += usage.reasoningTokens ?? 0;
	acc.cacheHit += cacheHit;
	acc.cacheMiss += cacheMiss;
	if (cacheWrite > 0) acc.cacheWrite = (acc.cacheWrite ?? 0) + cacheWrite;
	if (official) acc.officialCalls += 1;
	if (pricedCost !== void 0) {
		if (pricedCost === 0) acc.zeroCostCalls = (acc.zeroCostCalls ?? 0) + 1;
		acc.cost += pricedCost;
		if (official) acc.officialCost += pricedCost;
		return;
	}
	if (!subscription && !unverifiedChannel && isPriced(key)) {
		const thisCost = computeCostAt(modelOf(key), {
			input: cacheHit + cacheMiss,
			cacheHit,
			cacheMiss,
			cacheWrite,
			output: usage.outputTokens
		}, timeMs);
		if (thisCost === 0) acc.zeroCostCalls = (acc.zeroCostCalls ?? 0) + 1;
		acc.cost += thisCost;
		if (official) acc.officialCost += thisCost;
	}
}
/**
* 折叠一次模型调用：token 分桶 + 计价 + 订阅/官方标记 + 角色归因。
*
* `assistant/message`（对话主循环）与 `compaction/summary`（上下文压缩摘要，
* issue #123）都是真实的模型调用——后者是宿主落盘的压缩摘要事件，自带
* `provider`/`model`/`usage`，此前整段被跳过，压缩调用的次数与费用零计入。
* 两者共用本函数，保证计费口径逐字一致。
* @returns 本次调用的目录条目与费用（未计价时为 undefined）。
*/
function foldModelCall(ctx) {
	const { fold, usage, modelKey, subscription, official, siteBucket, unverifiedChannel, timeMs, day } = ctx;
	const catalogPriced = isPriced(modelKey);
	const priced = !subscription && !unverifiedChannel && catalogPriced;
	if (!subscription && !catalogPriced) fold.unpricedModels.add(modelKey);
	const entry = modelOf(modelKey);
	const override = priced && !ctx.protectedAccount ? scheduleTier(ctx.schedule, ctx.pricingSource ?? siteBucket, entry, modelKey, timeMs) : void 0;
	const thisCost = priced ? computeCostAt(entry, {
		input: (usage.cacheReadTokens ?? 0) + usage.inputTokens + (usage.cacheWriteTokens ?? 0),
		cacheHit: usage.cacheReadTokens ?? 0,
		cacheMiss: usage.inputTokens + (usage.cacheWriteTokens ?? 0),
		cacheWrite: usage.cacheWriteTokens ?? 0,
		output: usage.outputTokens
	}, timeMs, void 0, override) : void 0;
	foldUsage(fold.total, usage, modelKey, subscription, timeMs, official, thisCost, unverifiedChannel);
	foldUsage(usageCell(fold.byModel, modelKey), usage, modelKey, subscription, timeMs, official, thisCost, unverifiedChannel);
	foldUsage(usageCell(fold.byDay, day), usage, modelKey, subscription, timeMs, official, thisCost, unverifiedChannel);
	foldUsage(modelDayCell(fold.byDayModels, day, modelKey), usage, modelKey, subscription, timeMs, official, thisCost, unverifiedChannel);
	const siteCell = modelDaySiteCell(fold.byDayModelsSite, day, modelKey, siteBucket);
	if (!catalogPriced) {
		const pending = siteCell.pendingPrice ??= {};
		if (!subscription && !unverifiedChannel) {
			const tokens = pending[ctx.protectedAccount ? "native" : "scheduled"] ??= emptyTokens();
			const hit = usage.cacheReadTokens ?? 0;
			const write = usage.cacheWriteTokens ?? 0;
			const miss = usage.inputTokens + write;
			addTokens(tokens, {
				input: hit + miss,
				output: usage.outputTokens,
				cacheHit: hit,
				cacheMiss: miss,
				cacheWrite: write
			});
		}
	}
	if (subscription && siteKeyParts(siteBucket).kind !== "unknown" && entry.tierSemantics !== "latency") {
		const hit = usage.cacheReadTokens ?? 0;
		const write = usage.cacheWriteTokens ?? 0;
		const miss = usage.inputTokens + write;
		addPlanTierTokens(siteCell, effectiveTierAt(timeMs), {
			input: hit + miss,
			output: usage.outputTokens,
			cacheHit: hit,
			cacheMiss: miss,
			...write > 0 ? { cacheWrite: write } : {}
		});
	}
	foldUsage(siteCell, usage, modelKey, subscription, timeMs, official, thisCost, unverifiedChannel);
	foldUsage(usageCell(fold.bySite, siteBucket), usage, modelKey, subscription, timeMs, official, thisCost, unverifiedChannel);
	if (entry.tierSemantics !== "latency") foldUsage(usageCell(fold.byTier, override ?? tierAt(timeMs)), usage, modelKey, subscription, timeMs, official, thisCost, unverifiedChannel);
	if (subscription) fold.planCalls.set(modelKey, (fold.planCalls.get(modelKey) ?? 0) + 1);
	if (subscription) {
		const sitePlanKey = planSiteKey(day, modelKey, siteBucket);
		fold.planSiteCalls.set(sitePlanKey, (fold.planSiteCalls.get(sitePlanKey) ?? 0) + 1);
	}
	if (thisCost !== void 0 && entry !== void 0) {
		const outputCost = computeCostAt(entry, {
			input: 0,
			cacheHit: 0,
			cacheMiss: 0,
			output: usage.outputTokens
		}, timeMs, void 0, override);
		fold.roles.outputCost += outputCost;
		fold.roles.inputCost += thisCost - outputCost;
	}
	return {
		entry,
		cost: thisCost,
		override,
		catalogPriced
	};
}
/**
* Fold one auxiliary web-search LLM request (issue #15) into an accumulator.
* 这类事件只记辅助请求，无响应用量与付款账户信息，token
* 不可知：按「每次估值」计入费用并单独累计 `searchCalls`，不产生 token 维度。
* @param acc - the accumulator to mutate.
* @param estimateCny - per-call cost estimate in CNY; 0 disables the estimate.
*/
function foldSearchCall(acc, estimateCny) {
	acc.calls += 1;
	acc.searchCalls = (acc.searchCalls ?? 0) + 1;
	acc.searchCostCny = (acc.searchCostCny ?? 0) + Math.max(0, estimateCny);
	acc.officialCalls += 1;
	if (estimateCny > 0) {
		acc.cost += estimateCny;
		acc.officialCost += estimateCny;
	}
}
/** Local-time date stamp (the host runs in the user's timezone). */
function dayStamp(time) {
	const date = new Date(time);
	const pad = (n) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
/** Local-time hour stamp `YYYY-MM-DDTHH` — the performance series bucket key. */
function hourStamp(time) {
	const date = new Date(time);
	const pad = (n) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}`;
}
/**
* 宿主进程的 IANA 时区名与 UTC 偏移，供面板标注「天按哪个时区切分」。
* `getTimezoneOffset` 是 UTC 以西的分钟数，符号与日常写法相反，故取反。
* @returns `{ name, offset }`，如 `{ name: "Asia/Shanghai", offset: "UTC+08:00" }`。
*/
function hostTimeZone(now = /* @__PURE__ */ new Date()) {
	const minutes = -now.getTimezoneOffset();
	const sign = minutes < 0 ? "-" : "+";
	const abs = Math.abs(minutes);
	const hh = String(Math.floor(abs / 60)).padStart(2, "0");
	const mm = String(abs % 60).padStart(2, "0");
	let name;
	try {
		name = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
	} catch {
		name = "UTC";
	}
	return {
		name,
		offset: `UTC${sign}${hh}:${mm}`
	};
}
/** 工作区名：取 cwd 的末级目录名；无 cwd 时返回 {@link UNKNOWN_WORKSPACE_NAME}。 */
function workspaceNameOf(cwd) {
	if (cwd === void 0 || cwd === "") return "—";
	return cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? "—";
}
/**
* 从会话 header 提取子智能体归并标记（直接父会话 id）：`origin: "subagent"`
* （宿主的产品分类）或 `delegationDepth > 0`（持久化委派深度）任一命中即视为
* 子会话。子会话但 header 无 parentSession（异常数据）返回 undefined——无法
* 归位就按顶层会话处理，保守不标。导出供测试。
*/
function subParentOf(meta) {
	if (meta.origin !== "subagent" && !((meta.delegationDepth ?? 0) > 0)) return void 0;
	const parent = meta.parentSession;
	return typeof parent === "string" && parent !== "" ? parent : void 0;
}
/**
* 给会话行补后代合计（subCost/subCalls）：按 parentId 建子索引，对每行递归
* 汇总全部后代子会话（多级委派整链计入根对话）。纯展示层归因——不改任何
* 总额桶（子会话费用本就在 total/byDay/byModel 里，行级只是拆出来给人看）。
* 环引用（异常数据）按 visited 跳过，不死循环。原地修改传入行。导出供测试。
*/
function foldSubagentFamilies(rows) {
	const subsOf = /* @__PURE__ */ new Map();
	for (const row of rows) {
		const parent = row.parentId;
		if (parent === void 0) continue;
		const list = subsOf.get(parent);
		if (list !== void 0) list.push(row);
		else subsOf.set(parent, [row]);
	}
	const familyOf = (id, visited) => {
		let cost = 0;
		let calls = 0;
		for (const child of subsOf.get(id) ?? []) {
			if (visited.has(child.id)) continue;
			visited.add(child.id);
			cost += child.cost;
			calls += child.calls;
			const nested = familyOf(child.id, visited);
			cost += nested.cost;
			calls += nested.calls;
		}
		return {
			cost,
			calls
		};
	};
	for (const row of rows) {
		const family = familyOf(row.id, /* @__PURE__ */ new Set([row.id]));
		if (family.calls > 0) {
			row.subCalls = family.calls;
			if (family.cost > 0) row.subCost = family.cost;
		}
	}
}
/**
* 把若干会话折叠合成一份用量切片：合并规则与聚合文档逐条一致（`plan` 与格级
* `planCalls` 共用同一对记录函数）。导出供测试：纯函数。
* @param folds - 参与合计的会话折叠。
* @returns 与聚合文档同形的切片。
*/
function usageSliceOf(folds) {
	const total = emptyUsage();
	const byModel = /* @__PURE__ */ new Map();
	const byDay = /* @__PURE__ */ new Map();
	const byDayModels = /* @__PURE__ */ new Map();
	const byDayModelsSite = /* @__PURE__ */ new Map();
	const planCalls = /* @__PURE__ */ new Map();
	const planSiteCalls = /* @__PURE__ */ new Map();
	for (const fold of folds) {
		mergeUsageInto(total, fold.total);
		for (const [modelKey, cell] of fold.byModel) mergeUsageInto(usageCell(byModel, modelKey), cell);
		for (const [day, cell] of fold.byDay) mergeUsageInto(usageCell(byDay, day), cell);
		for (const [day, models] of fold.byDayModels) for (const [modelKey, cell] of models) mergeUsageInto(modelDayCell(byDayModels, day, modelKey), cell);
		for (const [day, models] of fold.byDayModelsSite) for (const [modelKey, sites] of models) for (const [siteKey, cell] of sites) mergeUsageInto(modelDaySiteCell(byDayModelsSite, day, modelKey, siteKey), cell);
		for (const [key, count] of fold.planCalls) planCalls.set(key, (planCalls.get(key) ?? 0) + count);
		for (const [key, count] of fold.planSiteCalls) planSiteCalls.set(key, (planSiteCalls.get(key) ?? 0) + count);
	}
	return {
		total,
		byModel: modelUsageRecord(byModel, planCalls),
		byDay: Object.fromEntries(byDay),
		byDayModels: Object.fromEntries([...byDayModels].map(([day, models]) => [day, Object.fromEntries(models)])),
		...byDayModelsSite.size === 0 ? {} : { byDayModelsSite: modelSiteUsageRecord(byDayModelsSite, planSiteCalls) }
	};
}
/**
* 从一轮聚合的会话条目里取一个会话及其全部后代（多级委派整链）。
* 归并规则与 {@link foldSubagentFamilies} 一致：按 `subOf` 建子索引，环引用
* （异常数据）按 visited 跳过。导出供测试：纯函数。
* @param sessions - 最近一轮聚合的全部会话条目。
* @param sessionId - 目标会话 id。
* @returns 本体与其后代；目标不在条目里时 undefined。
*/
function sessionFamilyOf(sessions, sessionId) {
	const byId = /* @__PURE__ */ new Map();
	const childrenOf = /* @__PURE__ */ new Map();
	for (const session of sessions) {
		byId.set(session.id, session);
		if (session.subOf === void 0) continue;
		const siblings = childrenOf.get(session.subOf);
		if (siblings !== void 0) siblings.push(session.id);
		else childrenOf.set(session.subOf, [session.id]);
	}
	const own = byId.get(sessionId);
	if (own === void 0) return void 0;
	const family = [];
	const visited = /* @__PURE__ */ new Set([sessionId]);
	const queue = [...childrenOf.get(sessionId) ?? []];
	while (queue.length > 0) {
		const id = queue.shift();
		if (id === void 0) break;
		if (visited.has(id)) continue;
		visited.add(id);
		const member = byId.get(id);
		if (member === void 0) continue;
		family.push(member);
		queue.push(...childrenOf.get(id) ?? []);
	}
	return {
		own,
		family
	};
}
/** TTFT 尖峰阈值（毫秒）：超过计为一次尖峰样本，用于定位服务端抖动。 */
const PERF_SPIKE_MS = 1e4;
/** 全零摘要（合并的恒等元）。 */
const EMPTY_MODEL_DIGEST = {
	samples: 0,
	ttftSum: 0,
	ttftMax: 0,
	ttftSpikes: 0,
	ttftP50: 0,
	ttftP90: 0,
	tpsCount: 0,
	tpsSum: 0,
	latencyCount: 0,
	latencySum: 0,
	estimated: 0
};
/** 从样本集构建模型级摘要（样本侧精确：P50/P90 为精确插值）。 */
function modelDigestOf(samples) {
	const ttfts = [];
	let ttftSum = 0;
	let ttftMax = 0;
	let ttftSpikes = 0;
	let tpsCount = 0;
	let tpsSum = 0;
	let latencyCount = 0;
	let latencySum = 0;
	let estimated = 0;
	for (const sample of samples) {
		ttfts.push(sample.ttftMs);
		ttftSum += sample.ttftMs;
		if (sample.ttftMs > ttftMax) ttftMax = sample.ttftMs;
		if (sample.ttftMs > 1e4) ttftSpikes += 1;
		if (sample.tps !== void 0) {
			tpsCount += 1;
			tpsSum += sample.tps;
		}
		if (sample.latencyMs !== void 0) {
			latencyCount += 1;
			latencySum += sample.latencyMs;
		}
		if (sample.estimated) estimated += 1;
	}
	return {
		samples: samples.length,
		ttftSum,
		ttftMax,
		ttftSpikes,
		ttftP50: percentile(ttfts, .5),
		ttftP90: percentile(ttfts, .9),
		tpsCount,
		tpsSum,
		latencyCount,
		latencySum,
		estimated
	};
}
/** 合并两个模型级摘要：计数/求和/极值精确；分位数按样本数加权。 */
function mergeModelDigest(a, b) {
	const n = a.samples + b.samples;
	const weighted = (x, y) => n === 0 ? 0 : (x * a.samples + y * b.samples) / n;
	return {
		samples: n,
		ttftSum: a.ttftSum + b.ttftSum,
		ttftMax: Math.max(a.ttftMax, b.ttftMax),
		ttftSpikes: a.ttftSpikes + b.ttftSpikes,
		ttftP50: weighted(a.ttftP50, b.ttftP50),
		ttftP90: weighted(a.ttftP90, b.ttftP90),
		tpsCount: a.tpsCount + b.tpsCount,
		tpsSum: a.tpsSum + b.tpsSum,
		latencyCount: a.latencyCount + b.latencyCount,
		latencySum: a.latencySum + b.latencySum,
		estimated: a.estimated + b.estimated
	};
}
/** 从样本集构建小时级摘要（均值可无损重建）。 */
function hourDigestOf(samples) {
	let ttftSum = 0;
	let tpsCount = 0;
	let tpsSum = 0;
	for (const sample of samples) {
		ttftSum += sample.ttftMs;
		if (sample.tps !== void 0) {
			tpsCount += 1;
			tpsSum += sample.tps;
		}
	}
	return {
		samples: samples.length,
		ttftSum,
		tpsCount,
		tpsSum
	};
}
/** 全零小时摘要（合并的恒等元）。 */
const EMPTY_HOUR_DIGEST = {
	samples: 0,
	ttftSum: 0,
	tpsCount: 0,
	tpsSum: 0
};
/** 合并两个小时级摘要（纯字段加法，无损）。 */
function mergeHourDigest(a, b) {
	return {
		samples: a.samples + b.samples,
		ttftSum: a.ttftSum + b.ttftSum,
		tpsCount: a.tpsCount + b.tpsCount,
		tpsSum: a.tpsSum + b.tpsSum
	};
}
/**
* 样本集 → 账本摘要形态（模型 → 摘要；小时 → 模型 → 摘要）。serializeFold
* 与账本迁移共用同一转换，两处口径不会漂移。
* @param samples - 一个会话的全部性能样本。
* @returns `{ byModel, byHourModel }` 的 JSON-safe 记录。
*/
function perfDigestsOf(samples) {
	const byModelSamples = /* @__PURE__ */ new Map();
	const byHourModelSamples = /* @__PURE__ */ new Map();
	for (const sample of samples) {
		let modelSamples = byModelSamples.get(sample.model);
		if (modelSamples === void 0) {
			modelSamples = [];
			byModelSamples.set(sample.model, modelSamples);
		}
		modelSamples.push(sample);
		let hourModels = byHourModelSamples.get(sample.hour);
		if (hourModels === void 0) {
			hourModels = /* @__PURE__ */ new Map();
			byHourModelSamples.set(sample.hour, hourModels);
		}
		let hourModelSamples = hourModels.get(sample.model);
		if (hourModelSamples === void 0) {
			hourModelSamples = [];
			hourModels.set(sample.model, hourModelSamples);
		}
		hourModelSamples.push(sample);
	}
	return {
		byModel: Object.fromEntries([...byModelSamples].map(([model, list]) => [model, modelDigestOf(list)])),
		byHourModel: Object.fromEntries([...byHourModelSamples].map(([hour, models]) => [hour, Object.fromEntries([...models].map(([model, list]) => [model, hourDigestOf(list)]))]))
	};
}
/**
* 账本行谁更新：{@link UsageLedgerSession.foldedAt} 新者胜（缺失视为 0 =
* 合并语义引入前的旧行）；时刻相同比 {@link UsageLedgerSession.foldVersion}
* （新算法胜）；再相同视为等价，取 incoming（本进程刚折出的当前视图）。
*/
function ledgerRowWins(incoming, existing) {
	const at = incoming.foldedAt ?? 0;
	const bt = existing.foldedAt ?? 0;
	if (at !== bt) return at > bt;
	return (incoming.foldVersion ?? 1) > (existing.foldVersion ?? 1);
}
/**
* 多实例账本合并（自审计延期项：save 路径 last-writer-wins 丢写）：同一
* DSH_HOME 下多个宿主实例各自持有内存账本，整份覆盖式落盘会让后写者抹掉
* 先写者刚保存的行。本进程要落的文档与磁盘现存文档按会话 id 行级合并：
* 双方都有的行按「谁更新谁胜」，仅磁盘有的行（他实例写入、本进程内存没有）
* 原样保留——账本行从不按 seen 剪除（见 aggregateOnce 尾部注释），合并不会
* 复活已删会话。合并只发生在落盘边界：跨实例的即时可见性仍靠重启重载，
* 此处保证的是磁盘上不丢数据（最终一致）。
* @param document - 本进程刚聚合出的完整账本文档。
* @param existing - 磁盘上现存（他实例可能写入过）的账本文档。
* @returns 合并后的文档（sessions 行序：incoming 在前、existing 独有行按原序追加）。
*/
function mergeUsageLedgerDocuments(document, existing) {
	const byId = /* @__PURE__ */ new Map();
	for (const row of existing.sessions) byId.set(row.id, row);
	const sessions = [];
	for (const row of document.sessions) {
		const prev = byId.get(row.id);
		sessions.push(prev !== void 0 && ledgerRowWins(prev, row) ? prev : row);
		byId.delete(row.id);
	}
	for (const row of byId.values()) sessions.push(row);
	const applied = document.appliedMigrations === void 0 && existing.appliedMigrations === void 0 ? void 0 : [.../* @__PURE__ */ new Set([...document.appliedMigrations ?? [], ...existing.appliedMigrations ?? []])];
	return {
		...document,
		sessions,
		...applied === void 0 ? {} : { appliedMigrations: applied }
	};
}
/**
* 账本迁移注册表。首条迁移给 1.0.6 及更早的行回填 foldVersion = 1（它们全部出自
* header 归因算法）；perf 摘要化迁移把 v15 及更早行的逐样本 `perf` 数组转换为
* `perfDigest`/`perfHourDigest` 摘要（日志已删的行不再被重折，迁移是它们唯一的
* 收缩机会）；此后新写入的行总带当前 {@link FOLD_VERSION} 与摘要形态。
*/
const LEDGER_MIGRATIONS = [{
	id: "fold-version-backfill",
	apply(document) {
		let changed = false;
		for (const session of document.sessions) if (session.foldVersion === void 0) {
			session.foldVersion = 1;
			changed = true;
		}
		return changed;
	}
}, {
	id: "perf-sample-to-digest",
	apply(document) {
		let changed = false;
		for (const session of document.sessions) {
			const fold = session.fold;
			if (Array.isArray(fold.perf)) {
				const { byModel, byHourModel } = perfDigestsOf(fold.perf);
				fold.perfDigest = byModel;
				fold.perfHourDigest = byHourModel;
				delete fold.perf;
				changed = true;
			} else if (fold.perfDigest === void 0 || fold.perfHourDigest === void 0) {
				fold.perfDigest ??= {};
				fold.perfHourDigest ??= {};
				changed = true;
			}
		}
		return changed;
	}
}];
/**
* 在加载边界对账本文档应用未执行的迁移，并记录已应用 id 供写回。
* @param document - 从持久化读出的原始账本文档。
* @param migrations - 待执行的迁移注册表；缺省用模块级 {@link LEDGER_MIGRATIONS}。
* @returns 是否发生了需要重新落盘的修改。
*/
function runLedgerMigrations(document, migrations = LEDGER_MIGRATIONS) {
	const applied = new Set(document.appliedMigrations ?? []);
	let changed = false;
	for (const migration of migrations) {
		if (applied.has(migration.id)) continue;
		if (migration.apply(document)) changed = true;
		applied.add(migration.id);
	}
	if (applied.size > 0 && (document.appliedMigrations === void 0 || document.appliedMigrations.length !== applied.size || document.appliedMigrations.some((id) => !applied.has(id)))) {
		document.appliedMigrations = [...applied];
		changed = true;
	}
	return changed;
}
/** Serialize Map/Set-heavy fold state into a JSON-safe ledger entry. */
function serializeFold(fold) {
	const { byModel: perfDigest, byHourModel: perfHourDigest } = perfDigestsOf(fold.perf);
	return {
		total: fold.total,
		byModel: Object.fromEntries(fold.byModel),
		byDay: Object.fromEntries(fold.byDay),
		byDayModels: Object.fromEntries([...fold.byDayModels].map(([day, models]) => [day, Object.fromEntries(models)])),
		byDayModelsSite: Object.fromEntries([...fold.byDayModelsSite].map(([day, models]) => [day, Object.fromEntries([...models].map(([model, sites]) => [model, Object.fromEntries(sites)]))])),
		byTier: Object.fromEntries(fold.byTier),
		byTool: Object.fromEntries(fold.byTool),
		bySite: Object.fromEntries(fold.bySite),
		unpricedModels: [...fold.unpricedModels],
		planCalls: Object.fromEntries(fold.planCalls),
		planSiteCalls: Object.fromEntries(fold.planSiteCalls),
		turns: fold.turns,
		perfDigest,
		perfHourDigest,
		roles: fold.roles,
		lastActive: fold.lastActive,
		...fold.title !== void 0 ? { title: fold.title } : {}
	};
}
/** @internal Restore a JSON-safe ledger fold into the in-memory Map/Set representation. */
function deserializeFold(row) {
	const fold = row.fold;
	const parts = row.fingerprint?.split("|");
	const version = row.foldVersion ?? 1;
	const fieldCount = version >= 23 ? 7 : version === 22 ? 6 : version >= 10 ? 4 : 0;
	const rate = parts && parts.length === fieldCount && parts[3]?.trim() ? Number(parts[3]) : void 0;
	const restoreCell = (cell) => {
		if (cell.searchCostCny !== void 0 || !cell.searchCalls) return cell;
		return {
			...cell,
			searchCostCny: storedNonTokenCost(cell, rate)
		};
	};
	const cells = (record) => new Map(Object.entries(record).map(([key, cell]) => [key, restoreCell(cell)]));
	return {
		total: restoreCell(fold.total),
		byModel: cells(fold.byModel),
		byDay: cells(fold.byDay),
		byDayModels: new Map(Object.entries(fold.byDayModels).map(([day, models]) => [day, cells(models)])),
		byDayModelsSite: new Map(Object.entries(fold.byDayModelsSite ?? {}).map(([day, models]) => [day, new Map(Object.entries(models).map(([model, sites]) => [model, cells(sites)]))])),
		byTier: cells(fold.byTier ?? {}),
		byTool: new Map(Object.entries(fold.byTool ?? {})),
		bySite: cells(fold.bySite),
		unpricedModels: new Set(fold.unpricedModels),
		planCalls: new Map(Object.entries(fold.planCalls)),
		planSiteCalls: new Map(Object.entries(fold.planSiteCalls ?? {})),
		turns: fold.turns,
		perf: [],
		perfDigest: new Map(Object.entries(fold.perfDigest)),
		perfHourDigest: new Map(Object.entries(fold.perfHourDigest).map(([hour, models]) => [hour, new Map(Object.entries(models))])),
		roles: fold.roles,
		lastActive: fold.lastActive,
		...fold.title !== void 0 ? { title: fold.title } : {}
	};
}
/**
* 兜底账本行的模型键归一与按日补价（issue #127）。
*
* 日志已删的会话只剩账本行：行内各模型桶的键是**落盘当时的原始 model id**
* （如 `cn:deepseek-v4.1-flash`），此前既不归一化（与已归一的 `flash` 分成两行
* 同名模型），也不重新计价（落盘时未收录的模型恒记 0 费 → 概览仍弹「未收录
* 计价」、账单少算这笔钱）。报告者实测：同一中转通道下两行同名
* DeepSeek V4.1 Flash，token 数完全一致——同一批数据被拆成两个 byModel 键。
*
* 本函数做两件事：
*
* 1. **键归一**：按 {@link resolveCatalogKey} 把各模型桶的键归到目录键，同键合并
*    （含模型×日、模型×日×通道、订阅计数与性能摘要各桶）。归一后账单只剩一行，
*    客户端 {@link modelOf} 的显示名也不会再撞车。
* 2. **按日补价**：落盘时未收录、而当前目录已收录的模型，用账本里现成的 token
*    桶按目录价补算费用——日志已删就没有请求级时间戳，只能按自然日取峰/谷两个
*    探针时刻后按 {@link DEFAULT_PEAK_SHARE} 混合（与客户端「目录价预估」同一
*    口径）；价格时代分段（峰谷时代 / flash 调价分界）与促销窗口仍按该时刻判定，
*    不套现行价重算历史。
* 3. **订阅格回填**：仅当历史账本行缺少 `planTierTokens` 且会话自身 `byTier` 有实测
*    占比（非 latency 模型）时，按整会话 `byTier` 占比补回 `planTierTokens` 并标记
*    `source: 'session-ratio'`；对免费订阅轮在同日同模型仅单一订阅通道时补齐 `planSite`。
*
* 只补「落盘时未收录」的那部分：落盘时已计价的用量其费用原样保留（历史事件按
* 事件发生时刻的官方规则计价，不能被按日估算覆盖）；订阅通道的调用恒免费，
* 不在未收录集合里，因此不会被补价。
*
* @param fold - 从账本行反序列化出的折叠（不得原地修改）。
* @param officialProviderIds - 官方直连 provider 名单（决定官方/三方拆分）。
* @returns 归一并补价后的折叠；无需改动时原样返回。
*/
function reconcileLedgerFold(fold, officialProviderIds, schedule = indexPeakHistory(void 0), fingerprint) {
	const rawKeys = /* @__PURE__ */ new Set();
	for (const key of fold.byModel.keys()) rawKeys.add(key);
	for (const models of fold.byDayModels.values()) for (const key of models.keys()) rawKeys.add(key);
	for (const models of fold.byDayModelsSite.values()) for (const key of models.keys()) rawKeys.add(key);
	for (const key of fold.unpricedModels) rawKeys.add(key);
	const resolvedOf = /* @__PURE__ */ new Map();
	let rekey = false;
	for (const key of rawKeys) {
		const resolved = resolveCatalogKey(key);
		resolvedOf.set(key, resolved);
		if (resolved !== key) rekey = true;
	}
	const resolvedKeyOf = (key) => resolvedOf.get(key) ?? resolveCatalogKey(key);
	const repriceKeys = /* @__PURE__ */ new Set();
	for (const key of fold.unpricedModels) if (isPriced(resolvedKeyOf(key))) repriceKeys.add(key);
	const tierPeakWeight = (fold.byTier.get("peak")?.input ?? 0) + (fold.byTier.get("peak")?.output ?? 0);
	const tierWeightTotal = tierPeakWeight + ((fold.byTier.get("offPeak")?.input ?? 0) + (fold.byTier.get("offPeak")?.output ?? 0));
	const peakShareRatio = tierWeightTotal > 0 ? tierPeakWeight / tierWeightTotal : void 0;
	const hasPlanCalls = fold.planCalls.size > 0 || fold.planSiteCalls.size > 0;
	let needsPlanBackfill = false;
	if (hasPlanCalls && peakShareRatio !== void 0) for (const [day, models] of fold.byDayModelsSite) {
		for (const [rawKey, sites] of models) {
			let checkedLatency = false;
			let latencyOnly = false;
			for (const [site, siteCell] of sites) {
				if (siteKeyParts(site).kind === "unknown" || siteCell.planTierTokens !== void 0 || siteCell.calls <= 0 || siteCell.cost !== 0) continue;
				if (siteCell.input === 0 && siteCell.output === 0) continue;
				if ((fold.planSiteCalls.get(planSiteKey(day, rawKey, site)) ?? (fold.planSiteCalls.size === 0 ? fold.planCalls.get(rawKey) ?? 0 : 0)) <= 0) continue;
				if (!checkedLatency) {
					checkedLatency = true;
					latencyOnly = modelOf(resolvedKeyOf(rawKey)).tierSemantics === "latency";
				}
				if (!latencyOnly) {
					needsPlanBackfill = true;
					break;
				}
			}
			if (needsPlanBackfill) break;
		}
		if (needsPlanBackfill) break;
	}
	if (hasPlanCalls && !needsPlanBackfill) {
		for (const row of fold.turns) if (row.cost === 0 && row.planSite === void 0 && inferredTurnPlanSite(fold, dayStamp(row.startedAt), row.model) !== void 0) {
			needsPlanBackfill = true;
			break;
		}
	}
	if (!rekey && repriceKeys.size === 0 && !needsPlanBackfill) return fold;
	const byModel = /* @__PURE__ */ new Map();
	const byDay = /* @__PURE__ */ new Map();
	const byDayModels = /* @__PURE__ */ new Map();
	const byDayModelsSite = /* @__PURE__ */ new Map();
	const bySite = /* @__PURE__ */ new Map();
	const byTier = /* @__PURE__ */ new Map();
	const unpricedModels = /* @__PURE__ */ new Set();
	const planCalls = /* @__PURE__ */ new Map();
	const planSiteCalls = /* @__PURE__ */ new Map();
	const perfDigest = /* @__PURE__ */ new Map();
	const perfHourDigest = /* @__PURE__ */ new Map();
	for (const [key, cell] of fold.byModel) mergeUsageInto(usageCell(byModel, resolvedKeyOf(key)), cell);
	for (const [day, cell] of fold.byDay) byDay.set(day, { ...cell });
	for (const [day, models] of fold.byDayModels) {
		const target = /* @__PURE__ */ new Map();
		for (const [key, cell] of models) mergeUsageInto(usageCell(target, resolvedKeyOf(key)), cell);
		byDayModels.set(day, target);
	}
	for (const [day, models] of fold.byDayModelsSite) {
		const target = /* @__PURE__ */ new Map();
		for (const [key, sites] of models) {
			const siteTarget = /* @__PURE__ */ new Map();
			const resolved = resolvedKeyOf(key);
			const latencyOnly = modelOf(resolved).tierSemantics === "latency";
			for (const [site, cell] of sites) {
				let nextCell = cell;
				if (cell.planTierTokens === void 0 && siteKeyParts(site).kind !== "unknown" && cell.calls > 0 && cell.cost === 0 && !latencyOnly && peakShareRatio !== void 0) {
					if ((fold.planSiteCalls.get(planSiteKey(day, key, site)) ?? (fold.planSiteCalls.size === 0 ? fold.planCalls.get(key) ?? 0 : 0)) > 0) {
						const backfilled = splitPlanTokensByRatio(cell, peakShareRatio);
						if (backfilled !== void 0) nextCell = {
							...cell,
							planTierTokens: backfilled
						};
					}
				}
				mergeUsageInto(usageCell(siteTarget, site), nextCell);
			}
			const existing = target.get(resolved);
			if (existing === void 0) target.set(resolved, siteTarget);
			else for (const [site, cell] of siteTarget) mergeUsageInto(usageCell(existing, site), cell);
		}
		byDayModelsSite.set(day, target);
	}
	for (const [site, cell] of fold.bySite) bySite.set(site, { ...cell });
	for (const [tier, cell] of fold.byTier) byTier.set(tier, { ...cell });
	for (const key of fold.unpricedModels) {
		const resolved = resolvedKeyOf(key);
		if (!isPriced(resolved)) unpricedModels.add(resolved);
	}
	for (const [key, count] of fold.planCalls) {
		const resolved = resolvedKeyOf(key);
		planCalls.set(resolved, (planCalls.get(resolved) ?? 0) + count);
	}
	for (const [key, count] of fold.planSiteCalls) {
		const parsed = parsePlanSiteKey(key);
		if (parsed === void 0) {
			planSiteCalls.set(key, count);
			continue;
		}
		const next = planSiteKey(parsed.day, resolvedKeyOf(parsed.model), parsed.site);
		planSiteCalls.set(next, (planSiteCalls.get(next) ?? 0) + count);
	}
	for (const [key, digest] of fold.perfDigest) {
		const resolved = resolvedKeyOf(key);
		const existing = perfDigest.get(resolved);
		perfDigest.set(resolved, existing === void 0 ? digest : mergeModelDigest(existing, digest));
	}
	for (const [hour, models] of fold.perfHourDigest) {
		const target = /* @__PURE__ */ new Map();
		for (const [key, digest] of models) {
			const resolved = resolvedKeyOf(key);
			const existing = target.get(resolved);
			target.set(resolved, existing === void 0 ? digest : mergeHourDigest(existing, digest));
		}
		perfHourDigest.set(hour, target);
	}
	let addedCost = 0;
	let addedInput = 0;
	let addedOutput = 0;
	let addedOfficial = 0;
	let addedPeak = 0;
	let addedOff = 0;
	const safeLegacySource = legacyScheduleSource(fingerprint);
	for (const [day, models] of fold.byDayModels) for (const [rawKey, cell] of models) {
		if (!repriceKeys.has(rawKey)) continue;
		const resolved = resolvedKeyOf(rawKey);
		const entry = modelOf(resolved);
		const remainder = emptyTokens();
		addTokens(remainder, cell);
		const dayPrice = emptyPrice();
		let dayOfficial = 0;
		const siteCells = fold.byDayModelsSite.get(day)?.get(rawKey);
		if (siteCells) for (const siteCell of siteCells.values()) addTokens(remainder, siteCell, -1);
		const consistent = tokenFields.every((f) => remainder[f] >= 0);
		if (!consistent) {
			Object.assign(remainder, emptyTokens());
			addTokens(remainder, cell);
		}
		if (consistent && siteCells) for (const [site, siteCell] of siteCells) {
			const siteRepriced = emptyPrice();
			if (siteCell.pendingPrice) {
				const { scheduled, native } = siteCell.pendingPrice;
				if (scheduled) addPrice(siteRepriced, priceLedgerTokens(entry, scheduled, day, schedule, site));
				if (native) addPrice(siteRepriced, priceLedgerTokens(entry, native, day));
			} else if (siteKeyParts(site).kind !== "unknown" && !siteCell.cost && !siteCell.plan && !(fold.planSiteCalls.get(planSiteKey(day, rawKey, site)) ?? (fold.planSiteCalls.size === 0 ? fold.planCalls.get(rawKey) : 0))) addPrice(siteRepriced, priceLedgerTokens(entry, siteCell, day, schedule, safeLegacySource(site) ? site : void 0));
			addPrice(dayPrice, siteRepriced);
			const official = isOfficialSiteBucket(site, officialProviderIds);
			if (official) dayOfficial += siteRepriced.cost;
			const siteTarget = byDayModelsSite.get(day)?.get(resolved)?.get(site);
			if (siteTarget !== void 0) {
				siteTarget.cost += siteRepriced.cost;
				if (official) siteTarget.officialCost += siteRepriced.cost;
			}
			const siteBucketCell = bySite.get(site);
			if (siteBucketCell !== void 0) {
				siteBucketCell.cost += siteRepriced.cost;
				if (official) siteBucketCell.officialCost += siteRepriced.cost;
			}
		}
		if (!cell.cost && !fold.planCalls.get(rawKey) && tokenFields.every((f) => remainder[f] >= 0) && tokenFields.some((f) => remainder[f] > 0)) addPrice(dayPrice, priceLedgerTokens(entry, remainder, day));
		const { cost: dayCost, inputCost: dayInput, outputCost: dayOutput, peakCost: dayPeak, offCost: dayOff } = dayPrice;
		const modelCell = byModel.get(resolved);
		if (modelCell !== void 0) {
			modelCell.cost += dayCost;
			modelCell.officialCost += dayOfficial;
		}
		const dayCell = byDay.get(day);
		if (dayCell !== void 0) {
			dayCell.cost += dayCost;
			dayCell.officialCost += dayOfficial;
		}
		const dayModelCell = byDayModels.get(day)?.get(resolved);
		if (dayModelCell !== void 0) {
			dayModelCell.cost += dayCost;
			dayModelCell.officialCost += dayOfficial;
		}
		addedCost += dayCost;
		addedInput += dayInput;
		addedOutput += dayOutput;
		addedOfficial += dayOfficial;
		addedPeak += dayPeak;
		addedOff += dayOff;
	}
	if (addedPeak) usageCell(byTier, "peak").cost += addedPeak;
	if (addedOff) usageCell(byTier, "offPeak").cost += addedOff;
	const turns = fold.turns.map((row) => {
		const resolved = resolvedKeyOf(row.model);
		const day = dayStamp(row.startedAt);
		const backfilledPlanSite = row.cost === 0 && row.planSite === void 0 ? inferredTurnPlanSite(fold, day, row.model) : void 0;
		const withPlan = backfilledPlanSite !== void 0 ? { planSite: backfilledPlanSite } : {};
		if (!repriceKeys.has(row.model) || row.cost > 0) return {
			...row,
			...withPlan,
			model: resolved
		};
		const sites = fold.byDayModelsSite.get(day)?.get(row.model);
		const onlySite = sites?.size === 1 ? sites.keys().next().value : void 0;
		const dayCell = fold.byDayModels.get(day)?.get(row.model);
		const homogeneous = onlySite && sites?.get(onlySite)?.calls === dayCell?.calls;
		const source = row.unpricedSource ?? (homogeneous && safeLegacySource(onlySite) ? onlySite : void 0);
		if (row.unpricedSource === null || !row.unpricedSource && (fold.planCalls.get(row.model) || onlySite && siteKeyParts(onlySite).kind === "unknown")) return {
			...row,
			...withPlan,
			model: resolved
		};
		const entry = modelOf(resolved);
		const override = scheduleTier(schedule, source, entry, resolved, row.startedAt);
		const cost = computeCostAt(entry, {
			input: row.input,
			cacheHit: row.cacheHit,
			cacheMiss: row.cacheMiss,
			cacheWrite: 0,
			output: row.output
		}, row.startedAt, void 0, override);
		return {
			...row,
			...withPlan,
			model: resolved,
			cost,
			...override && { scheduleTier: override }
		};
	});
	const roles = {
		...fold.roles,
		inputCost: fold.roles.inputCost + addedInput,
		outputCost: fold.roles.outputCost + addedOutput
	};
	const total = {
		...fold.total,
		cost: fold.total.cost + addedCost,
		officialCost: fold.total.officialCost + addedOfficial
	};
	return {
		...fold,
		total,
		byModel,
		byDay,
		byDayModels,
		byDayModelsSite,
		bySite,
		byTier,
		unpricedModels,
		planCalls,
		planSiteCalls,
		perfDigest,
		perfHourDigest,
		turns,
		roles
	};
}
/**
* 站点桶键能否还原官方直连（官方/三方费用拆分用）。
*
* 与 {@link officialChannelOf} 的通道判定同口径：配置了 officialProviderIds 时
* 以名单为准（站点桶还原不出 provider，保守按三方计）；未配置时
* `direct:<provider>` 看 provider 是否官方、`site:<origin>` 看 origin 是否官方。
*/
function isOfficialSiteBucket(siteKey, officialProviderIds) {
	if (siteKey.startsWith("direct:")) {
		const provider = siteKey.slice(7);
		return officialProviderIds !== void 0 ? officialProviderIds.has(provider) : isOfficialProvider(provider);
	}
	if (siteKey.startsWith("site:")) {
		if (officialProviderIds !== void 0) return false;
		return siteKey.slice(5) === OFFICIAL_DEEPSEEK_ORIGIN;
	}
	return false;
}
/** 解析 {@link planSiteKey} 的 JSON 数组键；形状不符时返回 undefined。 */
function parsePlanSiteKey(key) {
	try {
		const parsed = JSON.parse(key);
		if (!Array.isArray(parsed) || parsed.length !== 3) return void 0;
		const [day, model, site] = parsed;
		if (typeof day !== "string" || typeof model !== "string" || typeof site !== "string") return void 0;
		return {
			day,
			model,
			site
		};
	} catch {
		return;
	}
}
/** Runtime boundary for a user-editable/corrupt ledger file. Invalid rows are ignored. */
function ledgerSessionsOf(value) {
	if (value === null || typeof value !== "object") return [];
	const document = value;
	if (document.version !== 1 || !Array.isArray(document.sessions)) return [];
	return document.sessions.filter((entry) => {
		if (entry === null || typeof entry !== "object") return false;
		const row = entry;
		if (typeof row.id !== "string" || row.id === "" || row.fold === null || typeof row.fold !== "object") return false;
		const fold = row.fold;
		return fold.total !== void 0 && fold.byModel !== void 0 && fold.byDay !== void 0 && fold.byDayModels !== void 0 && fold.bySite !== void 0 && Array.isArray(fold.unpricedModels) && fold.planCalls !== void 0 && Array.isArray(fold.turns) && fold.perfDigest !== void 0 && fold.perfHourDigest !== void 0 && fold.roles !== void 0 && typeof fold.lastActive === "number";
	});
}
/**
* 消息文本长度：user/tool 角色分摊输入成本的启发式依据。字符串内容取其
* 长度；内容块数组累计文本块长度；其余形状按 0 计（durable 边界收窄）。
*/
function messageTextLength(message) {
	if (message === null || typeof message !== "object") return 0;
	const content = message.content;
	if (typeof content === "string") return content.length;
	if (!Array.isArray(content)) return 0;
	let total = 0;
	for (const block of content) {
		const text = block?.text;
		if (typeof text === "string") total += text.length;
	}
	return total;
}
/** Get-or-create one model cell inside a usage map (avoids non-null assertions). */
function usageCell(map, key) {
	const existing = map.get(key);
	if (existing !== void 0) return existing;
	const fresh = emptyUsage();
	map.set(key, fresh);
	return fresh;
}
/** Get-or-create one day's model cell inside the two-dimensional map. */
function modelDayCell(map, day, modelKey) {
	let models = map.get(day);
	if (models === void 0) {
		models = /* @__PURE__ */ new Map();
		map.set(day, models);
	}
	return usageCell(models, modelKey);
}
/** 订阅计数的三维键：日期×模型×站点三元组的 JSON 形态（免分隔符转义歧义）。 */
function planSiteKey(day, modelKey, siteKey) {
	return JSON.stringify([
		day,
		modelKey,
		siteKey
	]);
}
/** Get-or-create one day×model×site cell inside the three-dimensional map. */
function modelDaySiteCell(map, day, modelKey, siteKey) {
	let models = map.get(day);
	if (models === void 0) {
		models = /* @__PURE__ */ new Map();
		map.set(day, models);
	}
	let sites = models.get(modelKey);
	if (sites === void 0) {
		sites = /* @__PURE__ */ new Map();
		models.set(modelKey, sites);
	}
	return usageCell(sites, siteKey);
}
/**
* 模型桶 → 下发记录：全部调用都走订阅通道的桶带 `plan`（exactOptionalPropertyTypes：
* 其余不带 key）。聚合文档与单会话切片（{@link usageSliceOf}）共用——`plan` 的
* 判定规则只此一处。
*/
function modelUsageRecord(map, planCalls) {
	const record = Object.create(null);
	for (const [key, cell] of map) if (planCalls.get(key) === cell.calls && cell.calls > 0) record[key] = {
		...cell,
		plan: true
	};
	else record[key] = cell;
	return record;
}
/**
* 模型×日×站点桶 → 下发记录：格级 `plan` / `planCalls` 按 {@link planSiteKey} 的
* 三维订阅计数判定（provider 视图的行 plan 按本格判定，不借模型全局口径）。
* 旧账本行无 planSiteCalls 计数 → 保守不置位，客户端回退模型全局 plan。
*/
function modelSiteUsageRecord(map, planSiteCalls) {
	return Object.fromEntries([...map].map(([day, models]) => [day, Object.fromEntries([...models].map(([model, sites]) => [model, Object.fromEntries([...sites].map(([site, cell]) => {
		const count = planSiteCalls.get(planSiteKey(day, model, site)) ?? 0;
		if (count === cell.calls && count > 0) return [site, {
			...cell,
			plan: true
		}];
		if (count > 0 && count < cell.calls) return [site, {
			...cell,
			planCalls: count
		}];
		return [site, cell];
	}))]))]));
}
/** Get-or-create one turn's accumulation state. */
function turnState(turns, turn) {
	const existing = turns.get(turn);
	if (existing !== void 0) return existing;
	const fresh = {
		turn,
		model: "other",
		input: 0,
		output: 0,
		cacheHit: 0,
		cacheMiss: 0,
		cost: 0,
		startedAt: Number.MAX_SAFE_INTEGER
	};
	turns.set(turn, fresh);
	return fresh;
}
/** 空白折叠状态机（与全量折叠的初值逐字一致）。 */
function freshMachine() {
	return {
		key: "other",
		unverifiedChannel: true,
		subscription: false,
		official: false,
		siteBucket: "unknown",
		turns: /* @__PURE__ */ new Map(),
		steps: /* @__PURE__ */ new Map(),
		lastOpenStepKey: void 0,
		toolSeen: /* @__PURE__ */ new Set()
	};
}
/** 空白 fold 的统一构造：foldSession 与聚合器的分片/增量路径共用同一字段初值。 */
function freshFold() {
	return {
		total: emptyUsage(),
		byModel: /* @__PURE__ */ new Map(),
		byDay: /* @__PURE__ */ new Map(),
		byDayModels: /* @__PURE__ */ new Map(),
		byDayModelsSite: /* @__PURE__ */ new Map(),
		byTier: /* @__PURE__ */ new Map(),
		byTool: /* @__PURE__ */ new Map(),
		bySite: /* @__PURE__ */ new Map(),
		unpricedModels: /* @__PURE__ */ new Set(),
		planCalls: /* @__PURE__ */ new Map(),
		planSiteCalls: /* @__PURE__ */ new Map(),
		turns: [],
		perf: [],
		perfDigest: /* @__PURE__ */ new Map(),
		perfHourDigest: /* @__PURE__ */ new Map(),
		roles: {
			userChars: 0,
			toolChars: 0,
			inputCost: 0,
			outputCost: 0
		},
		lastActive: 0
	};
}
/**
* 把一批事件折进既有 fold（状态机跨批次延续）。全量折叠、超大会话的分片折叠、
* 活跃会话的 seq 增量折叠共用同一段循环体，保证三种路径的字段语义逐字一致。
* @param fold - 累计目标（原地修改）。
* @param machine - 折叠状态机：进入时为上一批次末态，返回时为本批次末态。
* @param events - 本批次事件（日志顺序）。
* @param subscriptionProviders - 订阅套餐匹配器（显式集合或判定函数）。
* @param officialProviderIds - 官方直连 provider 集合（undefined = 按 {@link officialChannelOf} 通道判定）。
* @param routes - 当前 provider 路由视图（中转站归组）。
* @param searchCallEstimateCny - 联网搜索请求的单次费用估算（人民币元）。
* @param seedLength - fork 血缘边界（seq 低于它的事件是父会话种子，跳过）；
*   来源为存储元数据的 `inheritedEventCount`。
* @param routeAliases - 历史路由别名（旧路由名 → 当前路由名），改名/删除路由的
*   历史用量按别名归位，不再落「未知路由」桶。
*/
function foldInto(fold, machine, events, subscriptionProviders, officialProviderIds, routes, searchCallEstimateCny, seedLength, routeAliases = {}, schedule, brokenPricing) {
	function priorSource(provider, event) {
		if (!brokenPricing || provider === void 0 || event.seq === void 0) return void 0;
		const prior = brokenPricing[fingerprintRoute(provider)];
		return prior && event.seq <= prior.throughSeq && event.time <= prior.throughTime ? prior.source : void 0;
	}
	let protectedAccount = machine.protectedAccount ?? false;
	let key = machine.key;
	let subscription = machine.subscription;
	let official = machine.official;
	let siteBucket = machine.siteBucket;
	let activeProvider = machine.provider;
	let unverifiedChannel = machine.unverifiedChannel;
	const turns = machine.turns;
	const steps = machine.steps;
	let lastOpenStepKey = machine.lastOpenStepKey;
	const toolSeen = machine.toolSeen;
	for (const event of events) {
		if (seedLength > 0 && typeof event.seq === "number" && Number.isFinite(event.seq) && event.seq < seedLength) continue;
		fold.lastActive = Math.max(fold.lastActive, event.time);
		if (event.type === "session/title") {
			const title = event.data.title;
			if (typeof title === "string" && title.length > 0) fold.title = title;
			continue;
		}
		if (event.type === "user/message") {
			fold.roles.userChars += messageTextLength(event.data.message);
			continue;
		}
		if (event.type === "tool/result") {
			fold.roles.toolChars += messageTextLength(event.data.message);
			continue;
		}
		if (event.type === "turn/start") {
			const state = turnState(turns, event.data.turn ?? -1);
			if (event.time < state.startedAt) state.startedAt = event.time;
			continue;
		}
		if (event.type === "turn/end") {
			const turn = event.data.turn ?? -1;
			const state = turns.get(turn);
			if (state !== void 0) state.endedAt = event.time;
			continue;
		}
		if (event.type === "step/start") {
			const turn = event.data.turn;
			const step = event.data.step;
			if (typeof turn === "number" && typeof step === "number") {
				const stepKey = `${turn}:${step}`;
				steps.set(stepKey, { startTime: event.time });
				lastOpenStepKey = stepKey;
			}
			continue;
		}
		if (event.type === "request/header") {
			const { model, provider: rawProvider } = event.data.header.config;
			const provider = aliasedProvider(rawProvider, routeAliases);
			protectedAccount = accountRoute(rawProvider) || accountRoute(provider);
			key = resolveCatalogKey(model);
			subscription = isSubscriptionCall(subscriptionProviders, provider);
			const siteRef = siteRefOf(provider, routes, { subscription });
			official = officialChannelOf(provider, siteRef, officialProviderIds);
			siteBucket = siteBucketKey(siteRef);
			activeProvider = provider;
			unverifiedChannel = siteRef.kind === "unknown" && !Object.hasOwn(routes, provider);
			if (lastOpenStepKey !== void 0) {
				const stepState = steps.get(lastOpenStepKey);
				if (stepState !== void 0 && stepState.requestTime === void 0) stepState.requestTime = event.time;
			}
			continue;
		}
		if (event.type === "web/deepseek-search-llm-request") {
			const model = event.data.body?.model;
			const modelKey = typeof model === "string" && model !== "" ? resolveCatalogKey(model) : "other";
			const day = dayStamp(event.time);
			const siteKey = siteBucketKey({
				kind: "direct",
				provider: "deepseek"
			});
			foldSearchCall(fold.total, searchCallEstimateCny);
			foldSearchCall(usageCell(fold.byModel, modelKey), searchCallEstimateCny);
			foldSearchCall(usageCell(fold.byDay, day), searchCallEstimateCny);
			foldSearchCall(modelDayCell(fold.byDayModels, day, modelKey), searchCallEstimateCny);
			foldSearchCall(modelDaySiteCell(fold.byDayModelsSite, day, modelKey, siteKey), searchCallEstimateCny);
			foldSearchCall(usageCell(fold.bySite, siteKey), searchCallEstimateCny);
			foldSearchCall(usageCell(fold.byTier, tierAt(event.time)), searchCallEstimateCny);
			continue;
		}
		if (event.type === "assistant/chunk") {
			const data = event.data;
			const turn = data.turn;
			const step = data.step;
			const chunk = data.chunk;
			if (typeof turn === "number" && typeof step === "number" && chunk !== void 0 && chunk.type !== "usage" && chunk.type !== "finish") {
				const state = steps.get(`${turn}:${step}`);
				if (state !== void 0) {
					if (state.firstContentTime === void 0) state.firstContentTime = event.time;
					state.lastContentTime = event.time;
				}
			}
			if (chunk?.type === "tool-call-delta" && typeof turn === "number" && typeof step === "number") {
				const index = chunk.index;
				const name = chunk.name;
				const seenKey = `${turn}:${step}:${typeof index === "number" ? index : "-"}`;
				if (!toolSeen.has(seenKey)) {
					toolSeen.add(seenKey);
					const toolName = typeof name === "string" && name !== "" ? name : "unknown";
					fold.byTool.set(toolName, (fold.byTool.get(toolName) ?? 0) + 1);
				}
			}
			continue;
		}
		if (event.type === "compaction/summary") {
			const data = event.data;
			const compactionUsage = data.usage;
			if (compactionUsage === void 0) continue;
			if (typeof data.provider !== "string" || typeof data.model !== "string") continue;
			const provider = aliasedProvider(data.provider, routeAliases);
			const modelKey = resolveCatalogKey(data.model);
			const compactionSubscription = isSubscriptionCall(subscriptionProviders, provider);
			const siteRef = siteRefOf(provider, routes, { subscription: compactionSubscription });
			const compactionOfficial = officialChannelOf(provider, siteRef, officialProviderIds);
			const compactionSiteBucket = siteBucketKey(siteRef);
			foldModelCall({
				fold,
				protectedAccount: accountRoute(data.provider) || accountRoute(provider),
				schedule,
				usage: compactionUsage,
				modelKey,
				subscription: compactionSubscription,
				official: compactionOfficial,
				siteBucket: compactionSiteBucket,
				pricingSource: priorSource(provider, event),
				unverifiedChannel: siteRef.kind === "unknown" && !Object.hasOwn(routes, provider),
				timeMs: event.time,
				day: dayStamp(event.time)
			});
			continue;
		}
		if (event.type !== "assistant/message") continue;
		const usage = event.data.usage;
		if (usage === void 0) continue;
		const source = event.data.message?.source;
		if (source?.kind === "model" && typeof source.provider === "string" && typeof source.model === "string") {
			const provider = aliasedProvider(source.provider, routeAliases);
			protectedAccount = accountRoute(source.provider) || accountRoute(provider);
			key = resolveCatalogKey(source.model);
			subscription = isSubscriptionCall(subscriptionProviders, provider);
			const siteRef = siteRefOf(provider, routes, { subscription });
			official = officialChannelOf(provider, siteRef, officialProviderIds);
			siteBucket = siteBucketKey(siteRef);
			activeProvider = provider;
			unverifiedChannel = siteRef.kind === "unknown" && !Object.hasOwn(routes, provider);
		}
		const modelKey = key;
		const day = dayStamp(event.time);
		const { entry, cost: thisCost, override, catalogPriced } = foldModelCall({
			fold,
			usage,
			modelKey,
			subscription,
			official,
			siteBucket,
			pricingSource: priorSource(activeProvider, event),
			schedule,
			protectedAccount,
			unverifiedChannel,
			timeMs: event.time,
			day
		});
		const turn = event.data.turn ?? -1;
		const state = turnState(turns, turn);
		if (!catalogPriced) {
			const source = subscription || unverifiedChannel ? null : protectedAccount ? "native" : siteBucket;
			if (state.input || state.output) {
				if (state.unpricedSource !== source || state.model !== modelKey) state.unpricedSource = null;
			} else state.unpricedSource = source;
		} else if (state.unpricedSource !== void 0) state.unpricedSource = null;
		state.model = modelKey;
		if (protectedAccount || subscription || siteKeyParts(siteBucket).kind === "unknown") delete state.scheduleSource;
		else state.scheduleSource = siteBucket;
		if (override === void 0) delete state.scheduleTier;
		else state.scheduleTier = override;
		state.input += usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
		state.output += usage.outputTokens;
		state.cacheHit += usage.cacheReadTokens ?? 0;
		state.cacheMiss += usage.inputTokens + (usage.cacheWriteTokens ?? 0);
		if (thisCost !== void 0 && entry !== void 0) state.cost += thisCost;
		if (subscription && siteKeyParts(siteBucket).kind !== "unknown") {
			if (state.planSite === void 0) state.planSite = siteBucket;
			else if (state.planSite !== siteBucket) state.planSite = null;
		} else state.planSite = null;
		if (state.startedAt === Number.MAX_SAFE_INTEGER) state.startedAt = event.time;
		const stepNum = event.data.step;
		if (typeof stepNum === "number") {
			const perfState = steps.get(`${turn}:${stepNum}`);
			if (perfState !== void 0) {
				const sample = perfSampleOf(perfState, modelKey, usage.outputTokens ?? 0, event.time);
				if (sample !== void 0) fold.perf.push(sample);
				steps.delete(`${turn}:${stepNum}`);
			}
		}
	}
	machine.protectedAccount = protectedAccount;
	machine.key = key;
	machine.subscription = subscription;
	machine.official = official;
	machine.siteBucket = siteBucket;
	machine.unverifiedChannel = unverifiedChannel;
	if (activeProvider !== void 0) machine.provider = activeProvider;
	machine.lastOpenStepKey = lastOpenStepKey;
}
/** 从轮次状态派生 fold.turns（每批次结束后重派生；半开轮次跨批次保留）。 */
function refreshTurns(fold, machine) {
	fold.turns = [...machine.turns.values()].filter((state) => state.input > 0 || state.output > 0).sort((a, b) => a.turn - b.turn).map((state) => ({
		turn: state.turn,
		model: state.model,
		...state.unpricedSource === void 0 ? {} : { unpricedSource: state.unpricedSource },
		...state.scheduleSource === void 0 ? {} : { scheduleSource: state.scheduleSource },
		...state.scheduleTier === void 0 ? {} : { scheduleTier: state.scheduleTier },
		input: state.input,
		output: state.output,
		cacheHit: state.cacheHit,
		cacheMiss: state.cacheMiss,
		cost: state.cost,
		startedAt: state.startedAt === Number.MAX_SAFE_INTEGER ? fold.lastActive : state.startedAt,
		...state.endedAt === void 0 ? {} : { endedAt: state.endedAt },
		...state.cost === 0 && typeof state.planSite === "string" ? { planSite: state.planSite } : {}
	}));
}
/**
* 生成一个 step 的性能样本；无效 / 超出 sane 上限（15 分钟）时返回 undefined，
* 避免单条异常记录（时区错位 / 服务端抖动）拉偏均值。
*/
function perfSampleOf(state, model, outputTokens, endTime) {
	const start = state.requestTime ?? state.startTime;
	const first = state.firstContentTime;
	const last = state.lastContentTime;
	if (start === void 0 || first === void 0 || first < start) return void 0;
	const ttftMs = first - start;
	if (!Number.isFinite(ttftMs) || ttftMs < 0 || ttftMs > 9e5) return void 0;
	const genMs = last !== void 0 && last > first ? last - first : void 0;
	const latencyMs = endTime >= start ? endTime - start : void 0;
	const tps = genMs !== void 0 && genMs > 0 && outputTokens > 0 ? outputTokens / (genMs / 1e3) : void 0;
	return {
		model,
		hour: hourStamp(endTime),
		ttftMs,
		...tps === void 0 || !Number.isFinite(tps) || tps <= 0 ? {} : { tps },
		estimated: state.requestTime === void 0,
		...latencyMs === void 0 ? {} : { latencyMs }
	};
}
function fingerprintRoute(route) {
	return safeRouteId(route) || "~" + createHash("sha256").update(route).digest("hex");
}
/** Only a previously folded prefix can inherit a broken route's prior pricing source.
* The old endpoint is never used for display, official-channel or wallet attribution. */
function priorBrokenPricing(routes, previous, unchangedLastSeq) {
	if (!previous) return void 0;
	const parts = previous.fingerprint?.split("|");
	if (parts?.length !== 7) return void 0;
	const origins = new Map(parts[6].split(",").map((pair) => pair.split("=")));
	const direct = new Set(parts[5].split(","));
	const throughSeq = previous.lastSeq ?? unchangedLastSeq;
	const result = Object.create(null);
	for (const [id, view] of Object.entries(routes)) {
		if (view.baseURL === void 0 || safeSiteOrigin(view.baseURL)) continue;
		const key = fingerprintRoute(id);
		const retained = previous.brokenPricing?.[key];
		if (retained && safeSiteKey(retained.source) === retained.source && Number.isSafeInteger(retained.throughSeq)) {
			result[key] = retained;
			continue;
		}
		if (throughSeq === void 0) continue;
		const origin = safeSiteOrigin(origins.get(key) ?? "");
		const source = origin ? `site:${origin}` : !origins.has(key) && direct.has(key) && safeRouteId(id) ? `direct:${id}` : void 0;
		if (!source) continue;
		const sites = previous.fold.bySite;
		if ((sites instanceof Map ? sites.get(source) : sites[source])?.cost) result[key] = {
			source,
			throughSeq,
			throughTime: previous.fold.lastActive
		};
	}
	return Object.keys(result).length ? result : void 0;
}
/** 把一次订阅调用的 token 增量写入 `planTierTokens[tier]`；`cacheWrite` 为 0 时省略以压缩载荷。 */
function addPlanTierTokens(target, tier, buckets) {
	const holder = target.planTierTokens ??= {};
	const prev = holder[tier];
	const write = buckets.cacheWrite ?? 0;
	if (prev === void 0) {
		holder[tier] = {
			input: buckets.input,
			output: buckets.output,
			cacheHit: buckets.cacheHit,
			cacheMiss: buckets.cacheMiss,
			...write > 0 ? { cacheWrite: write } : {}
		};
		return;
	}
	prev.input += buckets.input;
	prev.output += buckets.output;
	prev.cacheHit += buckets.cacheHit;
	prev.cacheMiss += buckets.cacheMiss;
	const nextWrite = (prev.cacheWrite ?? 0) + write;
	if (nextWrite > 0) prev.cacheWrite = nextWrite;
}
/** 合并两份 `planTierTokens`（总是拷贝新桶，不共享或修改源对象；任一方为会话占比回填则继承降档标记）。 */
function mergePlanTierTokens(acc, source) {
	if (source === void 0) return;
	if (source.peak !== void 0) addPlanTierTokens(acc, "peak", source.peak);
	if (source.offPeak !== void 0) addPlanTierTokens(acc, "offPeak", source.offPeak);
	if (source.source === "session-ratio" && acc.planTierTokens !== void 0) acc.planTierTokens.source = "session-ratio";
}
/** 若旧账本行同日同模型仅有一个已核实订阅通道且无按量实付通道，反推该免费轮次的订阅 siteKey。 */
function inferredTurnPlanSite(fold, day, rawModelKey) {
	const sites = fold.byDayModelsSite.get(day)?.get(rawModelKey);
	if (sites === void 0) return void 0;
	let subSite;
	for (const [site, cell] of sites) {
		if (siteKeyParts(site).kind === "unknown") continue;
		if (cell.cost > 0) return void 0;
		if ((fold.planSiteCalls.get(planSiteKey(day, rawModelKey, site)) ?? (fold.planSiteCalls.size === 0 ? fold.planCalls.get(rawModelKey) ?? 0 : 0)) > 0) {
			if (subSite !== void 0) return void 0;
			subSite = site;
		}
	}
	return subSite;
}
/** 按会话 `byTier` 实测占比为旧账本订阅格拆分近似 `planTierTokens`（保持各桶总和守恒，并标明 `session-ratio`）。 */
function splitPlanTokensByRatio(cell, peakRatio) {
	if (cell.input === 0 && cell.output === 0) return void 0;
	const clamped = Math.max(0, Math.min(1, peakRatio));
	const split = (total) => {
		const p = Math.round(total * clamped);
		return [p, total - p];
	};
	const [pInput, oInput] = split(cell.input);
	const [pOutput, oOutput] = split(cell.output);
	const [pHit, oHit] = split(cell.cacheHit);
	const [pMiss, oMiss] = split(cell.cacheMiss);
	const [pWrite, oWrite] = split(cell.cacheWrite ?? 0);
	const result = {};
	if (pInput > 0 || pOutput > 0 || pHit > 0 || pMiss > 0 || pWrite > 0) result.peak = {
		input: pInput,
		output: pOutput,
		cacheHit: pHit,
		cacheMiss: pMiss,
		...pWrite > 0 ? { cacheWrite: pWrite } : {}
	};
	if (oInput > 0 || oOutput > 0 || oHit > 0 || oMiss > 0 || oWrite > 0) result.offPeak = {
		input: oInput,
		output: oOutput,
		cacheHit: oHit,
		cacheMiss: oMiss,
		...oWrite > 0 ? { cacheWrite: oWrite } : {}
	};
	if (result.peak === void 0 && result.offPeak === void 0) return void 0;
	result.source = "session-ratio";
	return result;
}
/** Accumulate one ModelUsage into another (merge step of the incremental aggregator). */
function mergeUsageInto(acc, cell) {
	acc.calls += cell.calls;
	acc.input += cell.input;
	acc.output += cell.output;
	acc.reasoning += cell.reasoning;
	acc.cacheHit += cell.cacheHit;
	acc.cacheMiss += cell.cacheMiss;
	if (cell.cacheWrite !== void 0) acc.cacheWrite = (acc.cacheWrite ?? 0) + cell.cacheWrite;
	if (cell.zeroCostCalls !== void 0) acc.zeroCostCalls = (acc.zeroCostCalls ?? 0) + cell.zeroCostCalls;
	acc.cost += cell.cost;
	acc.officialCalls += cell.officialCalls;
	acc.officialCost += cell.officialCost;
	if (cell.searchCalls !== void 0) acc.searchCalls = (acc.searchCalls ?? 0) + cell.searchCalls;
	if (cell.searchCostCny !== void 0 && acc.searchCostCny !== null) acc.searchCostCny = cell.searchCostCny === null ? null : (acc.searchCostCny ?? 0) + cell.searchCostCny;
	mergePlanTierTokens(acc, cell.planTierTokens);
}
/** 分位数（0..1）：先拷贝排序，再线性插值；空数组返回 0。 */
function percentile(values, p) {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const idx = (sorted.length - 1) * p;
	const lo = Math.floor(idx);
	const hi = Math.ceil(idx);
	if (lo === hi) {
		const value = sorted[lo];
		return value === void 0 ? 0 : value;
	}
	const a = sorted[lo];
	const b = sorted[hi];
	if (a === void 0 || b === void 0) return 0;
	return a + (b - a) * (idx - lo);
}
/** 活样本累加器 → 模型级摘要（跨会话合并前先归一到摘要形态）。 */
function accumToModelDigest(acc) {
	return {
		samples: acc.ttfts.length,
		ttftSum: acc.ttfts.reduce((sum, value) => sum + value, 0),
		ttftMax: acc.ttfts.length === 0 ? 0 : Math.max(...acc.ttfts),
		ttftSpikes: acc.ttfts.filter((ttft) => ttft > PERF_SPIKE_MS).length,
		ttftP50: percentile(acc.ttfts, .5),
		ttftP90: percentile(acc.ttfts, .9),
		tpsCount: acc.tps.length,
		tpsSum: acc.tps.reduce((sum, value) => sum + value, 0),
		latencyCount: acc.latencies.length,
		latencySum: acc.latencies.reduce((sum, value) => sum + value, 0),
		estimated: acc.estimated
	};
}
/** 活样本小时累加器 → 小时级摘要。 */
function accumToHourDigest(acc) {
	return {
		samples: acc.ttfts.length,
		ttftSum: acc.ttfts.reduce((sum, value) => sum + value, 0),
		tpsCount: acc.tps.length,
		tpsSum: acc.tps.reduce((sum, value) => sum + value, 0)
	};
}
/** 模型级摘要 → 面板行（均值由求和/计数派生）。 */
function modelPerfOf(digest) {
	return {
		samples: digest.samples,
		ttftAvg: digest.samples === 0 ? 0 : digest.ttftSum / digest.samples,
		ttftP50: digest.ttftP50,
		ttftP90: digest.ttftP90,
		ttftMax: digest.ttftMax,
		ttftSpikes: digest.ttftSpikes,
		...digest.tpsCount === 0 ? {} : { tpsAvg: digest.tpsSum / digest.tpsCount },
		latencyAvg: digest.latencyCount === 0 ? 0 : digest.latencySum / digest.latencyCount,
		estimatedSamples: digest.estimated
	};
}
/** 小时级摘要 → 面板行（均值由求和/计数派生）。 */
function hourPerfOf(digest) {
	return {
		samples: digest.samples,
		ttftAvg: digest.samples === 0 ? 0 : digest.ttftSum / digest.samples,
		...digest.tpsCount === 0 ? {} : { tpsAvg: digest.tpsSum / digest.tpsCount }
	};
}
/**
* 聚合配置指纹：影响折叠语义的全部配置（订阅豁免、官方名单、路由别名、搜索估值）
* 的稳定序列化。账本行的复用判定携带该指纹——用户改配置后（如为 grok build 加
* 订阅豁免），历史账本行立即失效并全量重折，配置变更即时生效（issue #37）。
* 判定函数无法序列化，统一记为 `fn`（任何函数形态互视为同一指纹）。
*/
function configFingerprint(subscriptionMatcher, officialProviderIds, routeAliases, searchEstimate, modelKeyAliases = {}, registeredProviders = /* @__PURE__ */ new Set(), routeOrigins = {}) {
	const subs = typeof subscriptionMatcher === "function" ? "fn" : [...subscriptionMatcher].sort().join(",");
	const officials = officialProviderIds === void 0 ? "" : [...officialProviderIds].sort().join(",");
	const aliases = Object.keys(routeAliases).sort().map((key) => `${key}=${routeAliases[key]}`).join(",");
	const modelKeys = Object.keys(modelKeyAliases).sort().map((key) => `${key}=${modelKeyAliases[key]}`).join(",");
	const registered = [...registeredProviders].sort().join(",");
	const origins = Object.keys(routeOrigins).sort().map((key) => `${key}=${routeOrigins[key]}`).join(",");
	return [
		subs,
		officials,
		aliases,
		String(searchEstimate),
		modelKeys,
		registered,
		origins
	].join("|");
}
/** 失败原因摘要：给文档与日志用的短文本（截断，避免超长路径撑爆响应体）。
*  Error 取 message；非 Error 取字符串化值。截断上限与 task-queue 路由一致（300）。 */
function reasonOf(error) {
	const trimmed = (error instanceof Error ? error.message : String(error)).trim();
	return trimmed.length > 300 ? `${trimmed.slice(0, 300)}…` : trimmed;
}
/**
* 会话列表整体读不到（issue #119）：宿主持久化后端整体故障，或会话目录里有
* 读不了/对不上的日志。聚合无法枚举会话，只能降级到持久账本或磁盘快照——
* 但「降级」必须让用户看得见，否则新装用户看到的是一片 ¥0（分不清没花钱
* 还是没读到）。携带原因随文档下发，客户端据此显示「读取失败」。
*/
var SessionListUnavailableError = class extends Error {
	/** 失败原因摘要（面向用户的中文/英文提示语，由调用方决定措辞）。 */
	reason;
	constructor(reason, cause) {
		super(`session list unavailable: ${reason}`);
		this.name = "SessionListUnavailableError";
		this.reason = reason;
		if (cause !== void 0) this.cause = cause;
	}
};
/** 会话格式拒读（宿主 SessionFormatUnsupportedError）：日志完好，仅本构建读不了。
* 宿主错误类显式落 error.name；经包装/重建的路径只在 message 里保留类名，两处都认。
* 据此把「格式不受支持」与「损坏/其他读取失败」分开计数，供面板按原因归因（issue #84）。 */
function isFormatUnsupportedError(error) {
	if (!(error instanceof Error)) return false;
	return error.name === "SessionFormatUnsupportedError" || error.message.includes("SessionFormatUnsupportedError");
}
/**
* Create the incremental usage aggregator.
* @param persistence - the session persistence service.
* @param options - aggregation tuning (e.g. subscription-plan providers).
* @returns the aggregator holding the per-session fold cache.
*/
function createUsageAggregator(persistence, options = {}) {
	const subscriptionMatcher = options.subscriptionMatcher ?? (options.subscriptionProviders === void 0 ? new Set(DEFAULT_SUBSCRIPTION_PROVIDERS) : new Set(options.subscriptionProviders));
	const officialProviderIds = options.officialProviderIds === void 0 ? void 0 : new Set(options.officialProviderIds);
	const routeAliases = options.routeAliases ?? {};
	const maxCacheSessions = options.maxCacheSessions ?? 400;
	const cache = /* @__PURE__ */ new Map();
	const ledger = /* @__PURE__ */ new Map();
	let ledgerLoading;
	let latestFoldedEvent = -1;
	let ledgerNeedsSave = false;
	let lastLedgerSaveAt = 0;
	const unreadable = /* @__PURE__ */ new Map();
	const titleHints = /* @__PURE__ */ new Map();
	let inflight;
	let scheduleWrite;
	let ledgerAppliedMigrations;
	let lastDoc;
	let lastFolds;
	let lastHistory;
	let lastAt = 0;
	/** lastDoc 对应的会话清理名单版本号（issue #172）：版本变了 TTL 缓存不再命中。 */
	let lastDocHiddenRevision = 0;
	const deserializedFoldOf = (() => {
		const memo = /* @__PURE__ */ new WeakMap();
		return (row) => {
			const hit = memo.get(row);
			if (hit !== void 0) return hit;
			const fold = deserializeFold(row);
			memo.set(row, fold);
			return fold;
		};
	})();
	let indexedHistory;
	let indexedSchedule;
	let reconciled = /* @__PURE__ */ new WeakMap();
	function useHistory(history) {
		if (indexedHistory !== history) {
			indexedHistory = history;
			indexedSchedule = indexPeakHistory(history);
			reconciled = /* @__PURE__ */ new WeakMap();
		}
		return indexedSchedule;
	}
	function reconciledFoldOf(row) {
		const hit = reconciled.get(row);
		if (hit) return hit;
		const fold = reconcileLedgerFold(deserializedFoldOf(row), officialProviderIds, indexedSchedule, row.fingerprint);
		reconciled.set(row, fold);
		return fold;
	}
	/** 每次聚合取最新的 provider 路由视图（中转站零配置发现）；缺省按空处理（全部未知路由）。
	*  叠加已注册 adapter 的通道（issue #91）：宿主 llm 注册表里的 provider 合成无 baseURL
	*  的空路由视图——siteRefOf 的路由命中分支正是「无 origin 直连」的语义，归位
	*  `direct:<provider>` 按官方目录价计费；llm-pi-ai 已有配置的路由优先（其 origin 可还原）。 */
	const routesOf = (configured, registered) => {
		const routes = Object.assign(Object.create(null), configured);
		for (const provider of registered) if (routes[provider] === void 0) routes[provider] = {};
		return routes;
	};
	const searchEstimate = options.searchCallEstimateCny ?? .02;
	const routeOriginsOf = (routes) => {
		const origins = Object.create(null);
		for (const [route, view] of Object.entries(routes)) if (view.baseURL !== void 0) origins[fingerprintRoute(route)] = safeSiteOrigin(view.baseURL) || "invalid";
		return origins;
	};
	const foldFingerprintOf = (registered, routes) => configFingerprint(subscriptionMatcher, officialProviderIds, routeAliases, searchEstimate, options.modelKeyAliases, new Set([...registered, ...Object.keys(routes).filter((id) => routes[id]?.baseURL === void 0)].map(fingerprintRoute)), routeOriginsOf(routes));
	let foldFingerprint = foldFingerprintOf(/* @__PURE__ */ new Set(), {});
	const FOLD_CHUNK_EVENTS = 8e3;
	const FOLD_SLICE_MS = 8;
	const foldAllowedAt = Date.now() + Math.max(0, options.deferFoldMs ?? 0);
	/** 惰性失效（价目表时序）：账本/缓存行若以「当时不可计价」的模型落盘，
	*  而价目表现在能计价了，该行必须重折——否则显示层按实时价算出的
	*  「目录价预估」与服务端 cost=0 并存，出现「明细比总额高」的双口径
	*  （真机复现：预热折叠早于 models.dev 价目表注入，step-5-preview
	*  折叠时刻 cost=0、渲染时刻 ≈¥38）。复用判定据此刻检查：不走配置指纹
	*  （价目表不进指纹，否则 6h 一次的价格刷新会让全部历史行全量重折），
	*  也不 bump FOLD_VERSION（那是归账语义版本，价目表时序不是语义变更）。
	*  价目表变化后未受影响行（无 unpriced 模型）依旧零读取复用。 */
	const foldNeedsReprice = (fold) => fold.unpricedModels.some((key) => isPriced(key));
	/** 把一份（全量或增量）折叠结果登记进 durable ledger；内容无变化时不落盘。 */
	const recordLedger = (id, cwd, stamp, fold, subOf, scheduleFingerprint, lastSeq, brokenPricing) => {
		if (options.ledger === void 0) return;
		const entry = {
			id,
			...cwd === void 0 ? {} : { cwd },
			...subOf === void 0 ? {} : { subOf },
			...stamp === null ? {} : { stamp },
			foldVersion: 27,
			...lastSeq === void 0 ? {} : { lastSeq },
			...brokenPricing && { brokenPricing },
			fingerprint: foldFingerprint,
			...scheduleFingerprint === void 0 ? {} : { scheduleFingerprint },
			foldedAt: Date.now(),
			fold: serializeFold(fold)
		};
		const row = ledger.get(id);
		if (row === void 0 || row.stamp !== entry.stamp || row.cwd !== entry.cwd || row.subOf !== entry.subOf || row.foldVersion !== entry.foldVersion || row.fingerprint !== entry.fingerprint || row.scheduleFingerprint !== entry.scheduleFingerprint || row.lastSeq !== entry.lastSeq || stamp === null && JSON.stringify(row.fold) !== JSON.stringify(entry.fold) || stamp !== null && foldNeedsReprice(row.fold)) {
			ledger.set(id, entry);
			ledgerNeedsSave = true;
		}
	};
	const loadLedger = async () => {
		if (options.ledger === void 0) return;
		try {
			const stored = await options.ledger.load();
			if (stored !== null && typeof stored === "object" && stored.sessions !== void 0) {
				const document = stored;
				if (runLedgerMigrations(document)) ledgerNeedsSave = true;
				ledgerAppliedMigrations = document.appliedMigrations;
				for (const refusal of document.refused ?? []) if (typeof refusal?.id === "string" && typeof refusal?.stamp === "string") unreadable.set(refusal.id, {
					stamp: refusal.stamp,
					format: refusal.format === true
				});
			}
			for (const entry of ledgerSessionsOf(stored)) {
				ledger.set(entry.id, entry);
				if (Number.isFinite(entry.fold.lastActive)) latestFoldedEvent = Math.max(latestFoldedEvent, entry.fold.lastActive);
			}
		} catch (error) {
			console.warn("[usage-billing] failed to load durable usage ledger; rebuilding from current sessions:", error);
		}
	};
	const ensureLedgerLoaded = () => ledgerLoading ??= loadLedger();
	/** 失效键：宿主 0.1.3+ 走 adapter 暴露的 revision 令牌；0.1.2 形状退回
	* 日志文件 mtime+size（经 locate，拿不到或抛错时返回 null 让调用方重折）。
	* locate/stat 调用纳入 try，避免单个会话的异常把整份聚合拖垮。 */
	const stampOf = async (meta) => {
		if (persistence.stampOf !== void 0) try {
			return await persistence.stampOf(meta.id);
		} catch {
			return null;
		}
		try {
			const location = persistence.locate?.(meta);
			if (location === void 0) return null;
			const info = await stat(location.path);
			return `${String(info.mtimeMs)}:${String(info.size)}`;
		} catch {
			return null;
		}
	};
	/** 落盘账本：force 无视节流（flush 用）；常规路径首次立即保存，之后按
	*  LEDGER_SAVE_INTERVAL_MS 节流。失败仅告警——内存中的聚合值仍然正确。 */
	const saveLedger = async (force) => {
		if (options.ledger === void 0 || !ledgerNeedsSave) return;
		if (!force && lastLedgerSaveAt !== 0 && Date.now() - lastLedgerSaveAt < 6e4) return;
		try {
			await options.ledger.save({
				version: 1,
				updatedAt: Date.now(),
				sessions: [...ledger.values()],
				...unreadable.size === 0 ? {} : { refused: [...unreadable].slice(0, 500).map(([id, mark]) => ({
					id,
					stamp: mark.stamp,
					format: mark.format
				})) },
				...ledgerAppliedMigrations === void 0 ? {} : { appliedMigrations: ledgerAppliedMigrations }
			});
			ledgerNeedsSave = false;
			lastLedgerSaveAt = Date.now();
		} catch (error) {
			console.warn("[usage-billing] failed to persist durable usage ledger:", error);
		}
	};
	/**
	* 一轮聚合。mode='full' 走完整流程（list + 逐会话失效判定 + 折叠/复用）；
	* mode='ledger-only' 只吃账本存档出轻文档（冷phase，issue #105）：不 list、
	* 不读任何日志，doc 带 staleSnapshot=true 且**不进 TTL 缓存**（lastDoc 不动，
	* 开门后的下一轮即完整折叠）——轻文档的每行折叠反序列化有 WeakMap 记忆，
	* 重复构建只付 O(行数) 的汇总合并，冷phase里每个请求都可负担。
	*/
	const aggregateOnce = async (mode, history, activeSchedule) => {
		const now = Date.now();
		const hiddenState = options.resolveHiddenSessions?.();
		const hiddenIds = hiddenState?.ids;
		const hideFromTotals = hiddenState?.excludeFromTotals === true;
		await ensureLedgerLoaded();
		const inventory = options.resolveChannelInventory?.();
		const configured = inventory?.routes ?? options.resolveRoutes?.();
		const registry = inventory?.registered ?? options.resolveRegisteredProviders?.();
		const registeredProviders = registry ?? /* @__PURE__ */ new Set();
		const roundRoutes = routesOf(configured, registeredProviders);
		const schedule = useHistory(history);
		foldFingerprint = foldFingerprintOf(registeredProviders, roundRoutes);
		const seen = /* @__PURE__ */ new Set();
		const included = /* @__PURE__ */ new Set();
		const folds = [];
		const skipped = [];
		let carriedUnreadable = 0;
		let carriedFormatUnreadable = 0;
		let formatUnreadable = 0;
		let noLedgerUnreadable = 0;
		let staleLedgerSessions = 0;
		let sessionListError;
		if (mode === "full") {
			let metas;
			try {
				metas = await persistence.list();
			} catch (error) {
				const reason = reasonOf(error);
				sessionListError = reason;
				console.warn("[usage-billing] session list unavailable; serving durable usage ledger:", error);
				if (options.ledger === void 0 || ledger.size === 0) throw new SessionListUnavailableError(reason, error);
				metas = [];
			}
			let sliceAt = Date.now();
			for (const meta of metas) {
				if (Date.now() - sliceAt >= FOLD_SLICE_MS) {
					await new Promise((resolve) => {
						setImmediate(resolve);
					});
					sliceAt = Date.now();
				}
				const id = String(meta.id);
				seen.add(id);
				const stamp = await stampOf(meta);
				const mark = unreadable.get(id);
				if (stamp !== null && mark !== void 0 && mark.stamp === stamp) {
					carriedUnreadable += 1;
					if (mark.format) carriedFormatUnreadable += 1;
					if (!ledger.has(id)) noLedgerUnreadable += 1;
					continue;
				}
				try {
					const cwd = meta.cwd;
					const subOf = subParentOf(meta);
					const ledgerRow = ledger.get(id);
					if (ledgerRow !== void 0 && ledgerRow.stamp !== void 0 && stamp !== null && ledgerRow.stamp === stamp && (ledgerRow.foldVersion ?? 1) === 27 && ledgerRow.fingerprint === foldFingerprint && ledgerRow.scheduleFingerprint === schedule?.fingerprint(ledgerRow.fold.lastActive) && !foldNeedsReprice(ledgerRow.fold)) {
						const fold = reconciledFoldOf(ledgerRow);
						folds.push({
							id,
							...cwd === void 0 ? {} : { cwd },
							...subOf === void 0 ? {} : { subOf },
							fold
						});
						included.add(id);
						continue;
					}
					const hit = cache.get(id);
					if (hit !== void 0 && stamp !== null && hit.stamp === stamp && hit.fingerprint === foldFingerprint && hit.scheduleFingerprint === schedule?.fingerprint(hit.fold.lastActive) && ![...hit.fold.unpricedModels].some((key) => isPriced(key))) {
						cache.delete(id);
						cache.set(id, hit);
						folds.push({
							id,
							...meta.cwd === void 0 ? {} : { cwd: meta.cwd },
							...subOf === void 0 ? {} : { subOf },
							fold: hit.fold
						});
						included.add(id);
						continue;
					}
					const previous = cache.get(id);
					if (previous?.machine !== void 0 && previous.lastSeq !== void 0 && previous.fingerprint === foldFingerprint && previous.scheduleFingerprint === schedule?.fingerprint(previous.fold.lastActive) && ![...previous.fold.unpricedModels].some((key) => isPriced(key))) {
						const from = previous.lastSeq + 1;
						const { events, inheritedEventCount } = await persistence.readFrom(meta.id, sessionLogOffsetOf(from));
						const after = await stampOf(meta);
						if (stamp !== null && after !== stamp) {
							cache.delete(id);
							continue;
						}
						const first = events[0]?.seq;
						if (events.length === 0 || first !== from) {
							cache.delete(id);
							continue;
						}
						foldInto(previous.fold, previous.machine, events, subscriptionMatcher, officialProviderIds, roundRoutes, searchEstimate, inheritedEventCount, routeAliases, schedule);
						if (Number.isFinite(previous.fold.lastActive)) latestFoldedEvent = Math.max(latestFoldedEvent, previous.fold.lastActive);
						refreshTurns(previous.fold, previous.machine);
						previous.lastSeq = events[events.length - 1]?.seq ?? previous.lastSeq;
						previous.stamp = stamp;
						cache.delete(id);
						cache.set(id, previous);
						folds.push({
							id,
							...cwd === void 0 ? {} : { cwd },
							...subOf === void 0 ? {} : { subOf },
							fold: previous.fold
						});
						included.add(id);
						previous.scheduleFingerprint = schedule?.fingerprint(previous.fold.lastActive);
						recordLedger(id, cwd, stamp, previous.fold, subOf, previous.scheduleFingerprint, previous.lastSeq, previous.brokenPricing);
						continue;
					}
					const { events, inheritedEventCount } = await persistence.readFrom(meta.id, sessionLogOffsetOf(0));
					const after = await stampOf(meta);
					if (stamp !== null && after !== stamp) continue;
					const last = events.at(-1);
					const brokenPricing = priorBrokenPricing(roundRoutes, ledgerRow ?? previous, stamp !== null && stamp === ledgerRow?.stamp ? last?.seq : void 0);
					const fold = freshFold();
					const machine = freshMachine();
					for (let start = 0; start < events.length; start += FOLD_CHUNK_EVENTS) {
						foldInto(fold, machine, events.slice(start, start + FOLD_CHUNK_EVENTS), subscriptionMatcher, officialProviderIds, roundRoutes, searchEstimate, inheritedEventCount, routeAliases, schedule, brokenPricing);
						if (Number.isFinite(fold.lastActive)) latestFoldedEvent = Math.max(latestFoldedEvent, fold.lastActive);
						if (start + FOLD_CHUNK_EVENTS < events.length && Date.now() - sliceAt >= FOLD_SLICE_MS) {
							await new Promise((resolve) => {
								setImmediate(resolve);
							});
							sliceAt = Date.now();
						}
					}
					refreshTurns(fold, machine);
					cache.set(id, {
						stamp,
						fold,
						machine,
						...brokenPricing && { brokenPricing },
						...last !== void 0 && typeof last.seq === "number" ? { lastSeq: last.seq } : {},
						fingerprint: foldFingerprint,
						scheduleFingerprint: schedule?.fingerprint(fold.lastActive)
					});
					folds.push({
						id,
						...cwd === void 0 ? {} : { cwd },
						...subOf === void 0 ? {} : { subOf },
						fold
					});
					included.add(id);
					recordLedger(id, cwd, stamp, fold, subOf, schedule?.fingerprint(fold.lastActive), last?.seq, brokenPricing);
				} catch (error) {
					skipped.push(id);
					const format = isFormatUnsupportedError(error);
					if (format) formatUnreadable += 1;
					if (!ledger.has(id)) noLedgerUnreadable += 1;
					if (stamp !== null) {
						unreadable.set(id, {
							stamp,
							format
						});
						ledgerNeedsSave = true;
					}
					if (options.resolveSessionTitle !== void 0) {
						const hint = options.resolveSessionTitle(meta);
						if (hint !== void 0) titleHints.set(id, hint);
					}
					console.warn("[usage-billing] skip unreadable session", id, error);
				}
				if (included.has(id)) titleHints.delete(id);
			}
		}
		if (mode === "full") {
			for (const key of [...cache.keys()]) if (!seen.has(key)) cache.delete(key);
			for (const key of [...unreadable.keys()]) if (!seen.has(key)) {
				unreadable.delete(key);
				ledgerNeedsSave = true;
			}
			while (cache.size > maxCacheSessions) {
				const oldest = cache.keys().next();
				if (oldest.done === true) break;
				cache.delete(oldest.value);
			}
		}
		if (options.ledger !== void 0) {
			let fallbackSliceAt = Date.now();
			for (const entry of ledger.values()) {
				if (Date.now() - fallbackSliceAt >= FOLD_SLICE_MS) {
					await new Promise((resolve) => {
						setImmediate(resolve);
					});
					fallbackSliceAt = Date.now();
				}
				if (included.has(entry.id)) continue;
				try {
					const stale = (entry.foldVersion ?? 1) < 27 || entry.fingerprint !== foldFingerprint;
					const fold = reconciledFoldOf(entry);
					const hint = titleHints.get(entry.id);
					folds.push({
						id: entry.id,
						...entry.cwd === void 0 ? {} : { cwd: entry.cwd },
						...entry.subOf === void 0 ? {} : { subOf: entry.subOf },
						...stale ? { staleLedger: true } : {},
						fold: hint === void 0 ? fold : {
							...fold,
							title: hint
						}
					});
					included.add(entry.id);
					if (stale) staleLedgerSessions += 1;
				} catch (error) {
					console.warn("[usage-billing] skip invalid durable ledger session", entry.id, error);
				}
			}
			await saveLedger(false);
		}
		if (skipped.length > 0) console.warn(`[usage-billing] aggregated ${folds.length} sessions, skipped ${skipped.length} unreadable:`, skipped);
		lastFolds = folds;
		const total = emptyUsage();
		const byModel = /* @__PURE__ */ new Map();
		const byDay = /* @__PURE__ */ new Map();
		const byDayModels = /* @__PURE__ */ new Map();
		const byDayModelsSite = /* @__PURE__ */ new Map();
		const byTier = /* @__PURE__ */ new Map();
		const byTool = /* @__PURE__ */ new Map();
		const bySite = /* @__PURE__ */ new Map();
		const unpricedModels = /* @__PURE__ */ new Set();
		const planCalls = /* @__PURE__ */ new Map();
		const planSiteCalls = /* @__PURE__ */ new Map();
		const sessionRows = [];
		const turnRows = [];
		const workspaceMap = /* @__PURE__ */ new Map();
		const roles = {
			userChars: 0,
			toolChars: 0,
			inputCost: 0,
			outputCost: 0
		};
		const perfModel = /* @__PURE__ */ new Map();
		const perfHourModel = /* @__PURE__ */ new Map();
		const perfModelDigest = /* @__PURE__ */ new Map();
		const perfHourDigest = /* @__PURE__ */ new Map();
		for (const { id: sessionId, cwd, subOf, fold, staleLedger } of folds) {
			const hidden = hiddenIds?.has(sessionId) === true;
			if (hidden && hideFromTotals) continue;
			mergeUsageInto(total, fold.total);
			roles.userChars += fold.roles.userChars;
			roles.toolChars += fold.roles.toolChars;
			roles.inputCost += fold.roles.inputCost;
			roles.outputCost += fold.roles.outputCost;
			for (const [modelKey, cell] of fold.byModel) mergeUsageInto(usageCell(byModel, modelKey), cell);
			for (const [day, cell] of fold.byDay) mergeUsageInto(usageCell(byDay, day), cell);
			for (const [day, models] of fold.byDayModels) for (const [modelKey, cell] of models) mergeUsageInto(modelDayCell(byDayModels, day, modelKey), cell);
			for (const [day, models] of fold.byDayModelsSite) for (const [modelKey, sites] of models) for (const [siteKey, cell] of sites) mergeUsageInto(modelDaySiteCell(byDayModelsSite, day, modelKey, safeSiteKey(siteKey)), cell);
			for (const [siteKey, cell] of fold.bySite) mergeUsageInto(usageCell(bySite, safeSiteKey(siteKey)), cell);
			for (const [tierKey, cell] of fold.byTier) mergeUsageInto(usageCell(byTier, tierKey), cell);
			for (const [toolName, count] of fold.byTool) byTool.set(toolName, (byTool.get(toolName) ?? 0) + count);
			for (const id of fold.unpricedModels) unpricedModels.add(id);
			for (const [modelKey, count] of fold.planCalls) planCalls.set(modelKey, (planCalls.get(modelKey) ?? 0) + count);
			for (const [key, count] of fold.planSiteCalls) {
				const parts = parsePlanSiteKey(key);
				if (!parts) continue;
				const safeKey = planSiteKey(parts.day, parts.model, safeSiteKey(parts.site));
				planSiteCalls.set(safeKey, (planSiteCalls.get(safeKey) ?? 0) + count);
			}
			for (const sample of fold.perf) {
				let modelAccum = perfModel.get(sample.model);
				if (modelAccum === void 0) {
					modelAccum = {
						ttfts: [],
						tps: [],
						latencies: [],
						estimated: 0
					};
					perfModel.set(sample.model, modelAccum);
				}
				modelAccum.ttfts.push(sample.ttftMs);
				if (sample.tps !== void 0) modelAccum.tps.push(sample.tps);
				if (sample.latencyMs !== void 0) modelAccum.latencies.push(sample.latencyMs);
				if (sample.estimated) modelAccum.estimated += 1;
				let hourModels = perfHourModel.get(sample.hour);
				if (hourModels === void 0) {
					hourModels = /* @__PURE__ */ new Map();
					perfHourModel.set(sample.hour, hourModels);
				}
				let hourAccum = hourModels.get(sample.model);
				if (hourAccum === void 0) {
					hourAccum = {
						ttfts: [],
						tps: []
					};
					hourModels.set(sample.model, hourAccum);
				}
				hourAccum.ttfts.push(sample.ttftMs);
				if (sample.tps !== void 0) hourAccum.tps.push(sample.tps);
			}
			for (const [model, digest] of fold.perfDigest) perfModelDigest.set(model, mergeModelDigest(perfModelDigest.get(model) ?? EMPTY_MODEL_DIGEST, digest));
			for (const [hour, models] of fold.perfHourDigest) {
				let hourModels = perfHourDigest.get(hour);
				if (hourModels === void 0) {
					hourModels = /* @__PURE__ */ new Map();
					perfHourDigest.set(hour, hourModels);
				}
				for (const [model, digest] of models) hourModels.set(model, mergeHourDigest(hourModels.get(model) ?? EMPTY_HOUR_DIGEST, digest));
			}
			for (const row of fold.turns) {
				const { planSite, ...rest } = row;
				const safePlan = typeof planSite === "string" ? safeSiteKey(planSite) : void 0;
				turnRows.push({
					sessionId,
					...rest,
					...row.scheduleSource && { scheduleSource: safeSiteKey(row.scheduleSource) },
					...row.unpricedSource && row.unpricedSource !== "native" && { unpricedSource: safeSiteKey(row.unpricedSource) },
					...safePlan !== void 0 && siteKeyParts(safePlan).kind !== "unknown" ? { planSite: safePlan } : {}
				});
			}
			const wsName = options.resolveWorkspaceTitle !== void 0 && cwd !== void 0 ? options.resolveWorkspaceTitle(cwd) ?? workspaceNameOf(cwd) : workspaceNameOf(cwd);
			const ws = workspaceMap.get(wsName) ?? {
				name: wsName,
				calls: 0,
				cost: 0,
				input: 0,
				output: 0,
				lastActive: 0
			};
			ws.calls += fold.total.calls;
			ws.cost += fold.total.cost;
			ws.input += fold.total.input;
			ws.output += fold.total.output;
			ws.lastActive = Math.max(ws.lastActive, fold.lastActive);
			workspaceMap.set(wsName, ws);
			if (!hidden && fold.total.calls > 0) sessionRows.push({
				id: sessionId,
				...fold.title !== void 0 ? { title: fold.title } : {},
				...cwd !== void 0 ? { cwd } : {},
				...subOf !== void 0 ? { parentId: subOf } : {},
				...staleLedger === true ? { stale: true } : {},
				calls: fold.total.calls,
				cost: fold.total.cost,
				lastActive: fold.lastActive
			});
		}
		foldSubagentFamilies(sessionRows);
		sessionRows.sort((a, b) => b.cost - a.cost || b.lastActive - a.lastActive);
		turnRows.sort((a, b) => b.startedAt - a.startedAt);
		const workspaces = [...workspaceMap.values()].sort((a, b) => b.cost - a.cost || b.lastActive - a.lastActive);
		const toRecord = (map) => modelUsageRecord(map, planCalls);
		const toModelDayRecord = (map) => Object.fromEntries([...map].map(([day, models]) => [day, Object.fromEntries(models)]));
		const toModelDaySiteRecord = (map) => modelSiteUsageRecord(map, planSiteCalls);
		const modelKeys = /* @__PURE__ */ new Set([...perfModel.keys(), ...perfModelDigest.keys()]);
		const hourKeys = /* @__PURE__ */ new Set([...perfHourModel.keys(), ...perfHourDigest.keys()]);
		const perf = modelKeys.size === 0 && hourKeys.size === 0 ? void 0 : {
			byModel: Object.fromEntries([...modelKeys].map((model) => {
				const live = perfModel.get(model);
				const restored = perfModelDigest.get(model);
				const digest = live === void 0 ? restored : mergeModelDigest(accumToModelDigest(live), restored ?? EMPTY_MODEL_DIGEST);
				return digest === void 0 ? null : [model, modelPerfOf(digest)];
			}).filter((entry) => entry !== null)),
			byHourModel: Object.fromEntries([...hourKeys].sort().map((hour) => {
				const liveModels = perfHourModel.get(hour);
				const digestModels = perfHourDigest.get(hour);
				const modelKeysInHour = /* @__PURE__ */ new Set([...liveModels?.keys() ?? [], ...digestModels?.keys() ?? []]);
				return [hour, Object.fromEntries([...modelKeysInHour].map((model) => {
					const live = liveModels?.get(model);
					const restored = digestModels?.get(model);
					const digest = live === void 0 ? restored : mergeHourDigest(accumToHourDigest(live), restored ?? EMPTY_HOUR_DIGEST);
					return digest === void 0 ? null : [model, hourPerfOf(digest)];
				}).filter((entry) => entry !== null))];
			}))
		};
		const unreadableTotal = skipped.length + carriedUnreadable;
		const formatUnreadableTotal = formatUnreadable + carriedFormatUnreadable;
		const document = {
			version: 4,
			updatedAt: now,
			source: "session-logs",
			timezone: hostTimeZone(),
			total,
			byModel: toRecord(byModel),
			byDay: toRecord(byDay),
			byDayModels: toModelDayRecord(byDayModels),
			...byDayModelsSite.size === 0 ? {} : { byDayModelsSite: toModelDaySiteRecord(byDayModelsSite) },
			bySession: sessionRows.slice(0, 100),
			bySessionTotal: sessionRows.length,
			...activeSchedule ? { peakSchedule: activeSchedule } : {},
			byTurn: turnRows.slice(0, 200),
			byWorkspace: workspaces.slice(0, 100),
			...byTier.size === 0 ? {} : { byTier: {
				peak: byTier.get("peak") ?? emptyUsage(),
				offPeak: byTier.get("offPeak") ?? emptyUsage()
			} },
			...byTool.size === 0 ? {} : { byTool: Object.fromEntries([...byTool].sort((a, b) => b[1] - a[1])) },
			...bySite.size === 0 ? {} : {
				bySite: toRecord(bySite),
				channelStatus: historicalChannelStatus(bySite.keys(), roundRoutes, inventory?.settingsComplete ?? configured !== void 0, inventory?.registryComplete ?? registry !== void 0)
			},
			...unpricedModels.size === 0 ? {} : { unpricedModels: [...unpricedModels].sort() },
			...searchEstimate > 0 ? { searchCallEstimateCny: searchEstimate } : {},
			...perf === void 0 ? {} : { perf },
			...staleLedgerSessions > 0 ? { staleLedgerSessions } : {},
			...unreadableTotal > 0 ? { unreadableSessions: unreadableTotal } : {},
			...formatUnreadableTotal > 0 ? { unreadableFormatSessions: formatUnreadableTotal } : {},
			...noLedgerUnreadable > 0 ? { unreadableNoLedgerSessions: noLedgerUnreadable } : {},
			byRole: (() => {
				const chars = roles.userChars + roles.toolChars;
				const userShare = chars > 0 ? roles.userChars / chars : .5;
				return {
					user: roles.inputCost * userShare,
					assistant: roles.outputCost,
					tool: roles.inputCost * (1 - userShare)
				};
			})(),
			...mode === "ledger-only" ? { staleSnapshot: true } : {},
			...sessionListError === void 0 ? {} : { sessionListError }
		};
		if (mode === "full") {
			lastDoc = document;
			lastHistory = history;
			lastAt = Date.now();
			lastDocHiddenRevision = hiddenState?.revision ?? 0;
		}
		return document;
	};
	return {
		aggregate() {
			if (scheduleWrite !== void 0) return scheduleWrite.then(() => this.aggregate(), () => this.aggregate());
			const now = Date.now();
			const currentSchedule = options.resolvePeakSchedule?.();
			const activeSchedule = currentSchedule && Object.keys(currentSchedule.models).length ? currentSchedule : void 0;
			const history = options.resolvePeakHistory?.();
			const hiddenRevision = options.resolveHiddenSessions?.().revision ?? 0;
			if (lastDoc !== void 0 && lastHistory === history && lastDoc.peakSchedule === activeSchedule && lastDocHiddenRevision === hiddenRevision && now - lastAt < 5e3) return Promise.resolve(lastDoc);
			if (now < foldAllowedAt) return inflight ?? aggregateOnce("ledger-only", history, activeSchedule);
			inflight ??= aggregateOnce("full", history, activeSchedule).finally(() => {
				inflight = void 0;
			});
			return inflight;
		},
		withPeakScheduleChange(save) {
			const previous = scheduleWrite ?? inflight;
			const commit = (async () => {
				if (previous !== void 0) await previous.catch(() => void 0);
				await ensureLedgerLoaded();
				return save(latestFoldedEvent);
			})().finally(() => {
				if (scheduleWrite === commit) scheduleWrite = void 0;
			});
			scheduleWrite = commit;
			return commit;
		},
		async sessionUsageOf(sessionId) {
			await this.aggregate();
			const hit = cache.get(sessionId);
			if (hit !== void 0) return {
				calls: hit.fold.total.calls,
				cost: hit.fold.total.cost,
				input: hit.fold.total.input,
				output: hit.fold.total.output
			};
			const row = ledger.get(sessionId);
			if (row === void 0) return void 0;
			try {
				const fold = reconciledFoldOf(row);
				return {
					calls: fold.total.calls,
					cost: fold.total.cost,
					input: fold.total.input,
					output: fold.total.output
				};
			} catch {
				return;
			}
		},
		async sessionUsageSliceOf(sessionId) {
			await this.aggregate();
			const family = sessionFamilyOf(lastFolds ?? [], sessionId);
			if (family === void 0) return void 0;
			return {
				own: usageSliceOf([family.own.fold]),
				...family.family.length === 0 ? {} : { family: usageSliceOf(family.family.map((member) => member.fold)) }
			};
		},
		async flush() {
			if (inflight !== void 0) await inflight.catch(() => {});
			await saveLedger(true);
		},
		lastDocOf() {
			return lastDoc;
		},
		knownSessionIds() {
			const ids = /* @__PURE__ */ new Set();
			for (const fold of lastFolds ?? []) ids.add(fold.id);
			for (const id of ledger.keys()) ids.add(id);
			for (const row of lastDoc?.bySession ?? []) ids.add(row.id);
			return [...ids];
		}
	};
}
//#endregion
//#region lib/types/route-keys.js
/**
* 宿主 llm-pi-ai 新代际的路由 key 约定（订阅额度 / 余额 / 中转站 / 声明端点共用）。
*
* 新版宿主设置页把路由 key 直接存成凭据 refs（命名 = 路由 id 大写下划线 +
* `_API_KEY`），providers 配置里只剩 models 列表；chat 认证走 pi-ai 目录路由的
* ambient 发现，不再需要显式 `apiKeyEnv`。插件侧所有「按路由取 key」的读取口
* 共用本模块的候选名推导与顺序解析——显式引用优先，约定名补后。
*/
/** 候选 ref 名：路由 id 约定名（`<ROUTE 大写下划线>_API_KEY`）优先，其后补宿主
*  pi-ai 目录的 ambient env 名（仅当与约定名不同——目录把 kimi-coding 指到
*  KIMI_API_KEY、opencode-go 与 opencode 同用 OPENCODE_API_KEY）。 */
function routeKeyRefCandidates(route) {
	return [`${route.replaceAll("-", "_").toUpperCase()}_API_KEY`, ...{
		"kimi-coding": ["KIMI_API_KEY"],
		"opencode-go": ["OPENCODE_API_KEY"]
	}[route] ?? []];
}
/** 依次解析候选 ref，返回第一个解析出非空值的 ref 与值；全部落空返回 undefined。 */
async function firstResolvedRef(refs, resolveRef) {
	for (const ref of refs) {
		const value = await resolveRef(ref);
		if (value !== void 0) return {
			ref,
			value
		};
	}
}
//#endregion
//#region lib/types/resilience.js
/**
* 上游网络请求的稳定性工具：有限重试（指数退避）与每平台熔断冷却门。
*
* 计费插件对三类上游做实时请求——pricing（汇率 / OpenRouter / models.dev）、
* balance（各厂商余额）、subscriptions（各订阅额度）。单次失败会被调用方降级，
* 但反复的瞬时失败（网络波动 / 5xx / 429）会让 30 秒轮询每次打满超时。这里提供
* 两个纯工具：`withRetry` 对可重试错误做指数退避，`createCooldownGate` 在单一
* 上游连续失败后短路一段时间，避免把请求打到已不可用的服务上。
*/
/** 是否是可重试的错误：网络性失败（TypeError / Abort / Timeout）或 5xx / 429。
*  401 / 403 鉴权失败与 404 不可重试——重试只放大错误、不会变好。 */
function isRetryableError(error) {
	if (error instanceof Error) {
		if (error.name === "AbortError" || error.name === "TimeoutError") return true;
		if (error instanceof TypeError) return true;
		const status = error.httpStatus;
		if (typeof status === "number") return status === 429 || status >= 500;
	}
	return false;
}
/** 休眠指定毫秒（Promise 化 setTimeout）。 */
function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
/**
* 对一次上游请求做有限重试：可重试错误时按指数退避（+同量级抖动）重试。
* @param fn - 发起请求的异步函数。
* @param options - 重试策略（见 {@link RetryOptions}）。
* @returns fn 的结果；重试耗尽后抛出最后一次错误。
*/
async function withRetry(fn, options = {}) {
	const { retries = 1, baseDelayMs = 250, maxDelayMs = 2e3, shouldRetry = isRetryableError } = options;
	let lastError;
	for (let attempt = 0; attempt <= retries; attempt += 1) try {
		return await fn();
	} catch (error) {
		lastError = error;
		if (attempt >= retries || !shouldRetry(error)) throw error;
		const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
		await sleep(delay / 2 + Math.random() * (delay / 2));
	}
	throw lastError;
}
/** 每平台冷熔断：连续失败达阈值后短路一段真实时间，成功后复位。 */
function createCooldownGate(options = {}) {
	const { failures = 3, cooldownMs = 3e4 } = options;
	const state = /* @__PURE__ */ new Map();
	return {
		check(key) {
			const s = state.get(key);
			if (s === void 0) return true;
			if (s.until > 0 && Date.now() < s.until) return false;
			return true;
		},
		fail(key) {
			const s = state.get(key) ?? {
				count: 0,
				until: 0
			};
			s.count += 1;
			if (s.count >= failures) {
				s.until = Date.now() + cooldownMs;
				s.count = 0;
			}
			state.set(key, s);
		},
		success(key) {
			state.delete(key);
		}
	};
}
//#endregion
//#region lib/types/tc3.js
/**
* Tencent Cloud TokenHub control-plane access (cloud API 3.0, TC3-HMAC-SHA256).
*
* Shared by two surfaces that read the same Token Plan:
* - `balance.ts` — the balance row (absolute remaining quota);
* - `subscriptions.ts` — the subscription card (monthly window + plan name).
*
* Credentials are a cloud API key pair (`<SecretId>:<SecretKey>`), NOT the
* TokenHub inference key. Field names on the control plane are not fully
* stable, so parsing stays defensive (semantic-key scanning).
*/
/** TokenHub 管控面 API 端点（cloud.tencent.cn/document/api/1823/132270）。 */
const TOKENHUB_HOST = "tokenhub.tencentcloudapi.com";
/** 云 API 3.0 产品名与版本（签名的 service 段与请求头都必须一致）。 */
const TOKENHUB_SERVICE = "tokenhub";
const TOKENHUB_VERSION = "2026-03-22";
/** 请求地域：管控面对地域不敏感，取默认国内地域（文档地域列表含 ap-guangzhou）。 */
const TOKENHUB_REGION = "ap-guangzhou";
/** 管控面调用超时（毫秒）：余额与订阅面板共用同一预算。 */
const TOKENHUB_TIMEOUT_MS = 8e3;
/** 腾讯云凭据引用值格式：`<SecretId>:<SecretKey>`（分隔符取首个冒号）。 */
function parseTencentCredential(value) {
	const sep = value.indexOf(":");
	if (sep === -1) return void 0;
	const secretId = value.slice(0, sep).trim();
	const secretKey = value.slice(sep + 1).trim();
	if (secretId === "" || secretKey === "") return void 0;
	return {
		secretId,
		secretKey
	};
}
/**
* 构造云 API 3.0 TC3-HMAC-SHA256 签名（官方签名方法 v3）。导出供测试：纯函数，
* 输入确定则签名确定。Action 不参与签名——它走 `X-TC-Action` 请求头。
* @param secretId - 云 API SecretId。
* @param secretKey - 云 API SecretKey。
* @param payload - 已序列化的请求体（含 Action/Version/Region 公共参数）。
* @param timestamp - 签名时间戳（秒）。
* @returns Authorization 头的值。
*/
function tc3Authorization(secretId, secretKey, payload, timestamp) {
	const date = (/* @__PURE__ */ new Date(timestamp * 1e3)).toISOString().slice(0, 10);
	const canonicalRequest = `POST\n/\n\n${`content-type:application/json; charset=utf-8\nhost:${TOKENHUB_HOST}\n`}\ncontent-type;host\n${createHash("sha256").update(payload).digest("hex")}`;
	const hashedCanonical = createHash("sha256").update(canonicalRequest).digest("hex");
	const stringToSign = `TC3-HMAC-SHA256\n${String(timestamp)}\n${date}/${TOKENHUB_SERVICE}/tc3_request\n${hashedCanonical}`;
	const kDate = createHmac("sha256", date).update(secretKey).digest();
	const kService = createHmac("sha256", kDate).update(TOKENHUB_SERVICE).digest();
	const kSigning = createHmac("sha256", kService).update("tc3_request").digest();
	const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");
	return `TC3-HMAC-SHA256 Credential=${secretId}/${date}/${TOKENHUB_SERVICE}/tc3_request, SignedHeaders=content-type;host, Signature=${signature}`;
}
/**
* 调用一次 TokenHub 管控面接口：TC3 签名 + 超时保护，返回响应 JSON 的 `Response`。
* 业务错误（Response.Error）与 HTTP 层错误都带 `code` 抛出，调用方按
* unauthorized / unreachable / invalid 归类。
*/
async function callTokenHub(secretId, secretKey, action, params) {
	const payload = JSON.stringify({
		Action: action,
		Version: TOKENHUB_VERSION,
		Region: TOKENHUB_REGION,
		...params
	});
	const timestamp = Math.floor(Date.now() / 1e3);
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), TOKENHUB_TIMEOUT_MS);
	try {
		const response = await fetch(`https://${TOKENHUB_HOST}/`, {
			method: "POST",
			headers: {
				"content-type": "application/json; charset=utf-8",
				host: TOKENHUB_HOST,
				"x-tc-action": action.toLowerCase(),
				"x-tc-version": TOKENHUB_VERSION,
				"x-tc-region": TOKENHUB_REGION,
				"x-tc-timestamp": String(timestamp),
				authorization: tc3Authorization(secretId, secretKey, payload, timestamp)
			},
			body: payload,
			signal: controller.signal
		});
		if (response.status === 401 || response.status === 403) throw Object.assign(/* @__PURE__ */ new Error("unauthorized"), { code: "unauthorized" });
		if (!response.ok) throw Object.assign(/* @__PURE__ */ new Error(`HTTP ${String(response.status)}`), {
			httpStatus: response.status,
			code: "unreachable"
		});
		const inner = (await response.json()).Response;
		if (inner === void 0) throw Object.assign(/* @__PURE__ */ new Error("no Response envelope"), { code: "invalid" });
		if (inner.Error !== void 0 && inner.Error !== null) {
			const err = inner.Error;
			const code = err.Code === "AuthFailure.SignatureFailure" || err.Code === "AuthFailure.SecretIdNotFound" ? "unauthorized" : "unreachable";
			throw Object.assign(new Error(String(err.Code ?? "api-error")), { code });
		}
		return inner;
	} finally {
		clearTimeout(timer);
	}
}
/** 数字归一化：上游可能给字符串数字；非有限数返回 undefined。 */
function toNumber$1(value) {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : void 0;
	}
}
/**
* 在套餐余量对象里防御性提取「剩余额度」：官方 SubPackageBalance/PackageInfo
* 的字段名未稳定公开（issue #18 调研期），按语义键名扫描——命中 remaining /
* balance / left 语义键直接用；命中 total 与 used 则相减推导。数字一律经
* {@link toNumber} 归一化（上游可能给字符串）。
* 导出供测试：纯函数。
* @param source - 套餐详情里的余量对象（PackageInfo / SubPackageBalance 等）。
* @returns 剩余额度（上游单位，通常为 token 数或元）；提取不到返回 undefined。
*/
function pickRemainingQuota(source) {
	if (source === null || typeof source !== "object") return void 0;
	const numeric = Object.entries(source).filter(([, v]) => v !== null && toNumber$1(v) !== void 0);
	const byKey = (needles) => {
		for (const [key, value] of numeric) {
			const lower = key.toLowerCase();
			if (needles.some((n) => lower.includes(n))) {
				const num = toNumber$1(value);
				if (num !== void 0 && num >= 0) return num;
			}
		}
	};
	const remaining = byKey([
		"remain",
		"balance",
		"left",
		"available"
	]);
	if (remaining !== void 0) return remaining;
	const total = byKey(["total"]);
	const used = byKey(["used", "consume"]);
	if (total !== void 0 && used !== void 0) return Math.max(0, total - used);
}
/**
* 防御性提取「总额度」：语义键 total / limit / quota。与
* {@link pickRemainingQuota} 配对使用——两者都能取到时订阅卡才能算出
* 已用百分比窗口；只有剩余值时窗口保持为空（绝不猜总额度）。
* 注意排除键名：`RemainingQuota` / `UsedQuota` 这类键同样含 quota 子串，
* 必须先剔除剩余 / 已用语义，否则会把剩余值误当总额度（有单测守卫）。
* @param source - 套餐详情里的额度对象（PackageInfo / SubPackageBalance 等）。
*/
function pickTotalQuota(source) {
	if (source === null || typeof source !== "object") return void 0;
	const forbidden = [
		"remain",
		"used",
		"consume",
		"left",
		"available",
		"balance"
	];
	for (const [key, value] of Object.entries(source)) {
		const lower = key.toLowerCase();
		if (!lower.includes("total") && !lower.includes("limit") && !lower.includes("quota")) continue;
		if (forbidden.some((marker) => lower.includes(marker))) continue;
		const num = toNumber$1(value);
		if (num !== void 0 && num > 0) return num;
	}
}
/** 套餐列表里提取第一个启用套餐的 TeamId：集合字段名做候选兼容。 */
function firstEnabledTeamId(inner) {
	const candidates = inner.TeamSet ?? inner.TokenPlanSet ?? inner.PlanSet;
	if (!Array.isArray(candidates)) return void 0;
	for (const item of candidates) {
		if (item === null || typeof item !== "object") continue;
		const row = item;
		if (row.TeamId === void 0 && row.PlanId === void 0) continue;
		if (row.Status !== void 0 && row.Status !== "enable") continue;
		const id = row.TeamId ?? row.PlanId;
		if (typeof id === "string" && id !== "") return id;
	}
}
//#endregion
//#region lib/types/balance.js
/**
* Account-balance queries for the billing dashboard.
*
* Only providers with a public balance endpoint can report one. Today that is
* DeepSeek, Moonshot/Kimi, StepFun, SiliconFlow, and xAI (Grok) — all Bearer
* 鉴权 with a documented JSON shape; the other mainstream providers expose no
* standard balance API (or require a non-Bearer auth flow), so their rows in
* the model table show an unavailable state. The lookup map below is the
* extension point for future providers.
*
* API keys are read from the `llm-pi-ai` settings namespace (`providers.<id>.apiKeyEnv`),
* the same source the subscription adapter uses, so a deployment configures a
* provider's key once and every surface reuses it.
*/
/** Abort a balance fetch when the upstream hangs beyond this budget. */
const FETCH_TIMEOUT_MS$3 = 8e3;
/**
* 每平台熔断门：单个 provider 连续可重试失败（网络波动 / 5xx / 429）达阈值后
* 短路一段真实时间，避免 30 秒轮询在已不可用的上游上反复打满超时。
* 鉴权失败（unauthorized）是配置问题而非暂时故障，不计入熔断。
*/
const balanceGate = createCooldownGate({
	failures: 3,
	cooldownMs: 6e4
});
/** 自定义 Provider 余额的熔断门：按端点 URL 独立熔断（各配置端点互不干扰）。 */
const customGate = createCooldownGate({
	failures: 3,
	cooldownMs: 6e4
});
/** DeepSeek 官方余额接口（官方文档 api-docs.deepseek.com/api/get-user-balance）。 */
const DEEPSEEK_BALANCE_URL = "https://api.deepseek.com/user/balance";
/**
* 宿主内置平台通道（路由 id `deepseek-official`）的默认凭据 ref——宿主包
* `llm-deepseek-api-key` 的 `apiKeyEnv` 默认值（`0.1.2-alpha.1` ~ `0.2.3-alpha.3`）。
* 内置通道不在 llm-pi-ai 路由表里，只能按这个约定 ref 找回它的 key。
*/
const DEEPSEEK_PLATFORM_KEY_REF = "DEEPSEEK_API_KEY";
/** Moonshot/Kimi 官方余额接口（platform.kimi.com/docs/api/balance）。 */
const MOONSHOT_BALANCE_URL = "https://api.moonshot.cn/v1/users/me/balance";
/** 阶跃星辰 StepFun 官方账户信息接口（platform.stepfun.com/docs/api-reference/accounts/get）。 */
const STEPFUN_BALANCE_URL = "https://api.stepfun.com/v1/accounts";
/** 硅基流动 SiliconFlow 官方用户信息接口（docs.siliconflow.cn/cn/api-reference/user/query-user-info）。 */
const SILICONFLOW_BALANCE_URL = "https://api.siliconflow.cn/v1/user/info";
/** xAI 官方账单接口（docs.x.ai/developers/api/credits）；total.val 为美分。 */
const XAI_CREDITS_URL = "https://api.x.ai/v1/billing/credits";
/** 智谱 GLM（大模型国内域）官方余额接口（open.bigmodel.cn/api/paas/v4/balance）。 */
const ZHIPU_BALANCE_URL = "https://open.bigmodel.cn/api/paas/v4/balance";
/**
* Fetch a Bearer-protected balance endpoint and normalize the HTTP outcome into
* a shared {@link ProviderBalance} row. Each provider supplies its own
* response parser for the success body.
* @param url - the balance endpoint.
* @param key - resolved credential for this query.
* @param provider - the provider id (matches the model-table vendor display name).
* @param displayName - human-readable provider name.
* @param parse - maps a success JSON body to the balance row fields.
* @returns the balance row, or an error row when the key/endpoint misbehaves.
*/
async function queryBearerBalance(url, key, provider, displayName, parse) {
	if (!balanceGate.check(provider)) return {
		provider,
		displayName,
		error: "unreachable"
	};
	const doRequest = async () => {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS$3);
		try {
			const response = await fetch(url, {
				headers: {
					accept: "application/json",
					authorization: `Bearer ${key}`
				},
				signal: controller.signal
			});
			if (response.status === 401 || response.status === 403) return {
				provider,
				displayName,
				error: "unauthorized"
			};
			if (!response.ok) {
				const error = /* @__PURE__ */ new Error(`HTTP ${String(response.status)}`);
				error.httpStatus = response.status;
				throw error;
			}
			const row = parse(await response.json());
			if (row.totalBalance === void 0 && row.grantedBalance === void 0 && row.toppedUpBalance === void 0 && row.isAvailable === void 0) {
				console.warn(`[usage-billing] balance response drifted for ${displayName}: no balance field parsed from ${url}`);
				return {
					...row,
					error: "invalid"
				};
			}
			return row;
		} finally {
			clearTimeout(timer);
		}
	};
	try {
		const row = await withRetry(doRequest, {
			retries: 1,
			baseDelayMs: 250,
			maxDelayMs: 2e3
		});
		balanceGate.success(provider);
		return row;
	} catch {
		balanceGate.fail(provider);
		return {
			provider,
			displayName,
			error: "unreachable"
		};
	}
}
function parseDeepSeekBalance(data) {
	const doc = data;
	const info = (Array.isArray(doc.balance_infos) ? doc.balance_infos : [])[0];
	const currency = typeof info?.currency === "string" ? info.currency : void 0;
	const totalBalance = toNumber$1(info?.total_balance);
	const grantedBalance = toNumber$1(info?.granted_balance);
	const toppedUpBalance = toNumber$1(info?.topped_up_balance);
	const isAvailable = typeof doc.is_available === "boolean" ? doc.is_available : void 0;
	return {
		provider: "deepseek",
		displayName: "DeepSeek",
		...currency !== void 0 ? { currency } : {},
		...totalBalance !== void 0 ? { totalBalance } : {},
		...grantedBalance !== void 0 ? { grantedBalance } : {},
		...toppedUpBalance !== void 0 ? { toppedUpBalance } : {},
		...isAvailable !== void 0 ? { isAvailable } : {}
	};
}
/**
* 登录钱包（宿主 DeepSeek 账号通道）：归属宿主内置的登录通道路由 id
* `deepseek-account`（宿主包 `llm-deepseek-account` 注册）——它供的是登录通道，
* 不是 API key 路由，两只钱包不能共认一条路由（issue #141）。
*/
const ACCOUNT_WALLET = {
	provider: "deepseek",
	displayName: "DeepSeek",
	sourceRoute: "deepseek",
	attributedRoutes: [DEEPSEEK_LOGIN_ROUTE],
	walletKind: "account"
};
const warnedAccountFailures = /* @__PURE__ */ new Set();
const apiSources = /* @__PURE__ */ new WeakMap();
function apiBalanceSource(row) {
	return apiSources.get(row);
}
function accountBalanceRow(details) {
	const doc = details;
	if (doc?.status !== "ready") return void 0;
	const sumsByCurrency = (items) => {
		const sums = /* @__PURE__ */ new Map();
		if (!Array.isArray(items)) return sums;
		for (const item of items) {
			const currency = item?.currency;
			const value = toNumber$1(item?.balance);
			if ((currency === "CNY" || currency === "USD") && value !== void 0) sums.set(currency, (sums.get(currency) ?? 0) + value);
		}
		return sums;
	};
	const toppedUp = sumsByCurrency(doc.value);
	const granted = sumsByCurrency(doc.bonusWallets);
	const has = (currency) => toppedUp.has(currency) || granted.has(currency);
	const currency = has("CNY") ? "CNY" : has("USD") ? "USD" : void 0;
	if (currency === void 0) return void 0;
	const toppedUpBalance = toppedUp.get(currency);
	const grantedBalance = granted.get(currency);
	return {
		...ACCOUNT_WALLET,
		...has("CNY") && has("USD") ? { otherBalances: [{
			currency: "USD",
			totalBalance: (toppedUp.get("USD") ?? 0) + (granted.get("USD") ?? 0)
		}] } : {},
		currency,
		totalBalance: (toppedUpBalance ?? 0) + (grantedBalance ?? 0),
		...toppedUpBalance !== void 0 ? { toppedUpBalance } : {},
		...grantedBalance !== void 0 ? { grantedBalance } : {},
		isAvailable: true
	};
}
function accountWalletFailure(reason, error = "unreachable") {
	if (!warnedAccountFailures.has(reason)) {
		warnedAccountFailures.add(reason);
		console.warn(`[usage-billing] DeepSeek sign-in wallet: ${reason}`);
	}
	return {
		...ACCOUNT_WALLET,
		error
	};
}
async function queryDeepSeekAccount(ctx, client) {
	const unavailable = (accountState) => ({
		...ACCOUNT_WALLET,
		attributedRoutes: [],
		error: "unconfigured",
		accountState
	});
	let account;
	try {
		account = ctx.get?.("deepseekAccount");
	} catch {
		return accountWalletFailure("host service lookup threw");
	}
	if (typeof account?.getBalance !== "function") return unavailable("no-service");
	if (client === void 0) return unavailable("no-metadata");
	try {
		const details = await account.getBalance(client);
		if (details === null) return unavailable("signed-out");
		if (details?.status === "failed") return accountWalletFailure("host returned failed");
		return accountBalanceRow(details) ?? accountWalletFailure("unusable balance response", "invalid");
	} catch {
		return accountWalletFailure("balance query threw");
	}
}
/**
* Query the DeepSeek Platform wallet independently of the sign-in service.
* @param key - resolved credential for this query.
* @returns the balance row, or an error row when the key/endpoint misbehaves.
*/
function queryDeepSeek(url, key) {
	return queryBearerBalance(url, key, "deepseek", "DeepSeek", parseDeepSeekBalance);
}
/**
* Query the Moonshot/Kimi account balance.
* @param key - resolved credential for this query.
* @returns the balance row, or an error row when the key/endpoint misbehaves.
*/
function queryMoonshot(url, key) {
	return queryBearerBalance(url, key, "月之暗面", "月之暗面", (data) => {
		const doc = data;
		const totalBalance = toNumber$1(doc.data?.available_balance);
		const grantedBalance = toNumber$1(doc.data?.voucher_balance);
		const toppedUpBalance = toNumber$1(doc.data?.cash_balance);
		return {
			provider: "月之暗面",
			displayName: "月之暗面",
			currency: "CNY",
			...totalBalance !== void 0 ? { totalBalance } : {},
			...grantedBalance !== void 0 ? { grantedBalance } : {},
			...toppedUpBalance !== void 0 ? { toppedUpBalance } : {}
		};
	});
}
/**
* Query the StepFun (阶跃星辰) account balance.
* @param key - resolved credential for this query.
* @returns the balance row, or an error row when the key/endpoint misbehaves.
*/
function queryStepFun(url, key) {
	return queryBearerBalance(url, key, "阶跃星辰", "阶跃星辰", (data) => {
		const doc = data;
		const totalBalance = toNumber$1(doc.balance);
		const toppedUpBalance = toNumber$1(doc.total_cash_balance);
		const grantedBalance = toNumber$1(doc.total_voucher_balance);
		return {
			provider: "阶跃星辰",
			displayName: "阶跃星辰",
			currency: "CNY",
			...totalBalance !== void 0 ? { totalBalance } : {},
			...toppedUpBalance !== void 0 ? { toppedUpBalance } : {},
			...grantedBalance !== void 0 ? { grantedBalance } : {}
		};
	});
}
/**
* Query the SiliconFlow (硅基流动) account balance.
* @param key - resolved credential for this query.
* @returns the balance row, or an error row when the key/endpoint misbehaves.
*/
function querySiliconFlow(url, key) {
	return queryBearerBalance(url, key, "硅基流动", "硅基流动", (data) => {
		const doc = data;
		const inner = doc.data ?? doc;
		const totalBalance = toNumber$1(inner.balance ?? inner.balance_cny);
		return {
			provider: "硅基流动",
			displayName: "硅基流动",
			currency: "CNY",
			...totalBalance !== void 0 ? { totalBalance } : {}
		};
	});
}
/**
* Query the xAI (Grok) credit balance.
* @param key - resolved credential for this query.
* @returns the balance row, or an error row when the key/endpoint misbehaves.
*/
function queryXai(url, key) {
	return queryBearerBalance(url, key, "xAI", "xAI", (data) => {
		const cents = toNumber$1(data.total?.val);
		const totalBalance = cents === void 0 ? void 0 : Math.abs(cents) / 100;
		return {
			provider: "xAI",
			displayName: "xAI",
			currency: "USD",
			...totalBalance !== void 0 ? { totalBalance } : {}
		};
	});
}
/** TokenDance 钱包端点（issue #27：GET + Bearer，与模型调用同一把 key）。 */
const TOKENDANCE_BALANCE_URL = "https://tokendance.space/portal/api/v1/user/balance";
/** 微元 → 元：TokenDance 全部金额字段以 1 元 = 1,000,000 微元计。 */
const TOKENDANCE_MICRO_PER_YUAN = 1e6;
/**
* 从 TokenDance 余额响应提取剩余余额并换算为元。导出供测试：纯函数。
* 优先用服务端现成的 `balance.balance`（= credits - credits_used）；缺失时
* 按两个明细字段相减推导，字段全部缺失返回 undefined。
* @param data - 余额端点的 JSON 响应（`{ balance: { credits, credits_used, balance } }`，微元）。
* @returns 剩余余额（元）；提取不到返回 undefined。
*/
function pickTokenDanceBalanceCny(data) {
	const doc = data;
	const direct = toNumber$1(doc?.balance?.balance);
	if (direct !== void 0) return direct / TOKENDANCE_MICRO_PER_YUAN;
	const credits = toNumber$1(doc?.balance?.credits);
	const used = toNumber$1(doc?.balance?.credits_used);
	if (credits !== void 0 && used !== void 0) return (credits - used) / TOKENDANCE_MICRO_PER_YUAN;
}
/**
* 查询 TokenDance Space 钱包余额（issue #26/#27）。`queryBearerBalance` 已覆盖
* 认证失败（401 → unauthorized）与熔断/超时/重试，这里只负责微元 → 元换算。
* @param key - resolved credential for this query.
*/
function queryTokenDance(url, key) {
	return queryBearerBalance(url, key, "TokenDance", "TokenDance", (data) => {
		const cny = pickTokenDanceBalanceCny(data);
		return {
			provider: "TokenDance",
			displayName: "TokenDance",
			currency: "CNY",
			...cny !== void 0 ? { totalBalance: cny } : {}
		};
	});
}
/**
* Query the Zhipu GLM / Z.ai (国内 bigmodel-cn 域) account balance.
* 与订阅（zai-coding-cn 的 Coding Plan）互补：一个平台可同时有钱包余额与订阅
* 套餐，两者各读各的（TokenLedger 同款双读姿态）。Z.ai global 域币种为 USD，
* 本函数固定走国内 CNY 域（open.bigmodel.cn），币种不猜，仅覆盖国内域。
* @param key - resolved credential for this query.
* @returns the balance row, or an error row when the key/endpoint misbehaves.
*/
function queryZhipu(url, key) {
	return queryBearerBalance(url, key, "智谱 AI", "智谱 AI", (data) => {
		const doc = data;
		const totalBalance = toNumber$1(doc.balance?.available) ?? toNumber$1(doc.balance?.total);
		return {
			provider: "智谱 AI",
			displayName: "智谱 AI",
			currency: "CNY",
			...totalBalance !== void 0 ? { totalBalance } : {}
		};
	});
}
function bearer(route, displayName, endpoint, query) {
	return {
		route,
		displayName,
		endpoint,
		query: (key) => query(endpoint, key)
	};
}
const QUERIERS = [
	bearer("deepseek", "deepseek", DEEPSEEK_BALANCE_URL, queryDeepSeek),
	{
		route: DEEPSEEK_PLATFORM_ROUTE,
		displayName: "deepseek",
		endpoint: DEEPSEEK_BALANCE_URL,
		keyRefs: [DEEPSEEK_PLATFORM_KEY_REF],
		keyOnly: true,
		query: (key) => queryDeepSeek(DEEPSEEK_BALANCE_URL, key)
	},
	bearer("moonshot", "月之暗面", MOONSHOT_BALANCE_URL, queryMoonshot),
	bearer("stepfun", "阶跃星辰", STEPFUN_BALANCE_URL, queryStepFun),
	bearer("siliconflow", "硅基流动", SILICONFLOW_BALANCE_URL, querySiliconFlow),
	bearer("xai", "xAI", XAI_CREDITS_URL, queryXai),
	bearer("zhipu", "智谱 AI", ZHIPU_BALANCE_URL, queryZhipu),
	bearer("zai-coding-cn", "智谱 AI", ZHIPU_BALANCE_URL, queryZhipu),
	bearer("tokendance", "TokenDance", TOKENDANCE_BALANCE_URL, queryTokenDance),
	bearer("tokendance-space", "TokenDance", TOKENDANCE_BALANCE_URL, queryTokenDance),
	{
		route: "tencent-tokenhub",
		displayName: "腾讯云 TokenHub",
		query: queryTencentTokenPlan
	},
	{
		route: "tokenhub",
		displayName: "腾讯云 TokenHub",
		query: queryTencentTokenPlan
	},
	{
		route: "tencent",
		displayName: "腾讯云 TokenHub",
		query: queryTencentTokenPlan
	},
	{
		route: "tencentcloud",
		displayName: "腾讯云 TokenHub",
		query: queryTencentTokenPlan
	}
];
/**
* Query every configured provider's account balance. A provider is queried only
* when its llm-pi-ai route has a key: an explicit `apiKeyEnv`, or — on hosts
* whose settings UI stores route keys as credentials refs — the route's
* conventional ref (route-keys.ts). Absent routes answer `unconfigured` so the
* dashboard shows a stable state instead of dropping the row.
* @param ctx - host context carrying the credentials seam.
* @param providers - the llm-pi-ai providers dict (`<route> → { apiKeyEnv? }`).
* @param client - UI metadata for the host login wallet service.
* @param options - extra credential candidates per route (plugin config).
* @returns the balance rows (one per provider).
*/
async function queryBalances(ctx, providers, client, options) {
	const resolveRef = async (name) => {
		try {
			const hit = await ctx.credentials.resolve(credentialRef(name));
			return hit?.value !== void 0 && hit.value !== "" ? hit.value : void 0;
		} catch {
			return;
		}
	};
	const originOwners = /* @__PURE__ */ new Map();
	const origins = /* @__PURE__ */ new Map();
	for (const [route, { baseURL }] of Object.entries(providers)) {
		if (baseURL === void 0) continue;
		const origin = URL.parse(baseURL)?.origin ?? "";
		origins.set(route, origin);
		const owners = originOwners.get(origin) ?? [];
		owners.push(route);
		originOwners.set(origin, owners);
	}
	const resolved = await Promise.all(QUERIERS.map(async (spec) => {
		const { route, endpoint } = spec;
		const env = providers[route]?.apiKeyEnv;
		const hit = await firstResolvedRef([
			...env ? [env] : [],
			...spec.keyRefs ?? [],
			...options?.extraKeyRefs?.[route] ?? [],
			...routeKeyRefCandidates(route)
		], resolveRef);
		const expectedOrigin = endpoint && new URL(endpoint).origin;
		const configuredOrigin = origins.get(route);
		const verified = configuredOrigin === void 0 || expectedOrigin !== void 0 && configuredOrigin === expectedOrigin;
		return {
			...spec,
			key: hit?.value,
			expectedOrigin,
			verified
		};
	}));
	const present = (item) => item.key !== void 0 || !item.keyOnly && Object.hasOwn(providers, item.route);
	const presentVendors = new Set(resolved.filter(present).map((item) => item.displayName));
	const targets = [];
	for (const item of resolved) {
		if (!present(item) && (presentVendors.has(item.displayName) || targets.some((other) => other.displayName === item.displayName))) continue;
		const shared = item.key !== void 0 && item.verified && targets.find((other) => other.verified && other.key === item.key && (item.endpoint !== void 0 ? other.endpoint === item.endpoint : other.query === item.query));
		if (shared) shared.aliases.push(item.route);
		else targets.push({
			...item,
			aliases: []
		});
	}
	const apiRows = await Promise.all(targets.map(async ({ route, displayName, query, key, aliases, expectedOrigin, verified }) => {
		const row = key === void 0 ? {
			provider: displayName,
			displayName,
			error: "unconfigured"
		} : await query(key);
		const sourceRoute = row.sourceRoute ?? route;
		const attributed = {
			...row,
			sourceRoute,
			walletKind: row.walletKind ?? "api-key",
			attributedRoutes: row.attributedRoutes ?? (route === "deepseek" && key === void 0 ? [] : verified ? [sourceRoute, ...aliases] : []),
			...aliases.length > 0 ? { sourceRouteAliases: aliases } : {}
		};
		const owners = expectedOrigin && originOwners.get(expectedOrigin);
		if (attributed.walletKind === "api-key" && expectedOrigin && owners && owners.every((provider) => balanceCoversSite(attributed, siteBucketKey({
			kind: "direct",
			provider
		})))) attributed.sourceOrigin = expectedOrigin;
		if ((route === "deepseek" || route === "deepseek-official") && key !== void 0 && verified) apiSources.set(attributed, createHash("sha256").update(key).digest("hex"));
		return attributed;
	}));
	const account = await queryDeepSeekAccount(ctx, client);
	return [...apiRows, account];
}
/**
* 查询腾讯云 TokenHub Token Plan 套餐余量。凭据值格式 `<SecretId>:<SecretKey>`
* （云 API 密钥，非 TokenHub 推理 key）。链路：套餐列表取 TeamId → 套餐详情读
* 主额度包余量。管控面字段名未完全稳定，解析按语义键防御提取。
* @param key - resolved credential for this query.
*/
async function queryTencentTokenPlan(key) {
	const provider = "腾讯云 TokenHub";
	if (!balanceGate.check(provider)) return {
		provider,
		displayName: provider,
		error: "unreachable"
	};
	const credential = parseTencentCredential(key);
	if (credential === void 0) return {
		provider,
		displayName: provider,
		error: "unconfigured"
	};
	const doRequest = async () => {
		const teamId = firstEnabledTeamId(await callTokenHub(credential.secretId, credential.secretKey, "DescribeTokenPlanList", {}));
		if (teamId === void 0) return {
			provider,
			displayName: provider,
			error: "invalid"
		};
		const detail = await callTokenHub(credential.secretId, credential.secretKey, "DescribeTokenPlan", { TeamId: teamId });
		const remaining = pickRemainingQuota(detail.PackageInfo) ?? pickRemainingQuota(detail);
		if (remaining === void 0) {
			console.warn(`[usage-billing] balance response drifted for ${provider}: no remaining-quota field parsed`);
			return {
				provider,
				displayName: provider,
				error: "invalid"
			};
		}
		const plan = typeof detail.Name === "string" ? detail.Name : void 0;
		const exhausted = detail.StopReason === "EXHAUSTED";
		return {
			provider,
			displayName: provider,
			currency: "CNY",
			totalBalance: remaining,
			...plan !== void 0 ? { plan } : {},
			...exhausted ? { isAvailable: false } : {}
		};
	};
	try {
		const row = await withRetry(doRequest, {
			retries: 1,
			baseDelayMs: 250,
			maxDelayMs: 2e3
		});
		balanceGate.success(provider);
		return row;
	} catch (error) {
		balanceGate.fail(provider);
		return {
			provider,
			displayName: provider,
			error: error.code === "unauthorized" ? "unauthorized" : "unreachable"
		};
	}
}
/** 点路径取值：`data.total_available` → 逐层下钻；任一缺失返回 undefined。 */
function getPath(data, path) {
	let cursor = data;
	for (const segment of path.split(".")) {
		if (cursor === null || typeof cursor !== "object") return void 0;
		cursor = cursor[segment];
	}
	return cursor;
}
/**
* 按 extract 规则从响应 JSON 求值。导出供测试：纯函数。
* @param rule - 提取规则（const / path / add / subtract / divide）。
* @param data - 响应 JSON。
* @returns 数值；取不到或结果非有限数返回 undefined。
*/
function evalExtract(rule, data) {
	if (typeof rule.const === "number" && Number.isFinite(rule.const)) return rule.const;
	if (rule.op === "add" || rule.op === "subtract") {
		const paths = rule.paths ?? [];
		if (paths.length === 0) return void 0;
		let total;
		for (const path of paths) {
			const value = toNumber$1(getPath(data, path));
			if (value === void 0) return void 0;
			total = total === void 0 ? value : rule.op === "add" ? total + value : total - value;
		}
		return total;
	}
	const base = typeof rule.path === "string" ? toNumber$1(getPath(data, rule.path)) : void 0;
	if (base === void 0) return void 0;
	if (rule.op === "divide") {
		const by = rule.by;
		if (typeof by !== "number" || !Number.isFinite(by) || by === 0) return void 0;
		return base / by;
	}
	return base;
}
/**
* 请求头占位符解析：值中任意位置的 `{{ENV_NAME}}` 经凭据 seam 替换（如
* `Bearer {{KEY}}`、`token={{KEY}}`、一处多占位符）；被引用的任一凭据缺失
* 或为空 → 返回 null（fail-closed，与完整占位符形态的历史语义一致）。
*/
async function resolveHeaders(ctx, headers) {
	const resolved = {};
	for (const [key, value] of Object.entries(headers)) {
		const matches = [...value.matchAll(/\{\{([A-Z0-9_]+)\}\}/gi)];
		if (matches.length === 0) {
			resolved[key] = value;
			continue;
		}
		const hits = /* @__PURE__ */ new Map();
		for (const m of matches) {
			const name = m[1] ?? "";
			if (hits.has(name)) continue;
			const hit = await ctx.credentials.resolve(credentialRef(name));
			if (hit === void 0 || hit.value === "") return null;
			hits.set(name, hit.value);
		}
		resolved[key] = value.replace(/\{\{([A-Z0-9_]+)\}\}/gi, (raw, name) => hits.get(name) ?? raw);
	}
	return resolved;
}
/**
* 查询自定义 Provider 余额（插件 config 的 `customBalances`）。每个条目独立
* 成败：占位符凭据缺失 → unconfigured；401/403 → unauthorized；网络或提取
* 失败 → unreachable。
* @param ctx - host context carrying the credentials seam.
* @param configs - 自定义余额配置列表。
* @returns 每个配置一行的余额结果。
*/
async function queryCustomBalances(ctx, configs) {
	return await Promise.all(configs.map(async (config) => {
		const provider = `custom:${config.label}`;
		const displayName = config.label;
		if (typeof config.url !== "string" || config.url === "") return {
			provider,
			displayName,
			error: "unconfigured"
		};
		const headers = await resolveHeaders(ctx, config.headers ?? {});
		if (headers === null) return {
			provider,
			displayName,
			error: "unconfigured"
		};
		if (!customGate.check(config.url)) return {
			provider,
			displayName,
			error: "unreachable"
		};
		const doRequest = async () => {
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS$3);
			try {
				const response = await fetch(config.url, {
					method: config.method ?? "GET",
					headers: {
						accept: "application/json",
						...headers
					},
					signal: controller.signal
				});
				if (response.status === 401 || response.status === 403) return {
					provider,
					displayName,
					error: "unauthorized"
				};
				if (!response.ok) {
					const error = /* @__PURE__ */ new Error(`HTTP ${String(response.status)}`);
					error.httpStatus = response.status;
					throw error;
				}
				const remaining = evalExtract(config.extract.remaining, await response.json());
				if (remaining === void 0) return {
					provider,
					displayName,
					error: "invalid"
				};
				return {
					provider,
					displayName,
					currency: config.unit ?? "CNY",
					totalBalance: remaining
				};
			} finally {
				clearTimeout(timer);
			}
		};
		try {
			const row = await withRetry(doRequest, {
				retries: 1,
				baseDelayMs: 250,
				maxDelayMs: 2e3
			});
			customGate.success(config.url);
			return row;
		} catch {
			customGate.fail(config.url);
			return {
				provider,
				displayName,
				error: "unreachable"
			};
		}
	}));
}
//#endregion
//#region lib/types/declarative.js
/**
* 声明端点（declarative endpoints）：让用户为内置表没有的供应商自声明余额/额度接口，
* 不用等插件发版。用户提供「数字在哪儿」的取值路径，而非「怎么取」——没有表达式、
* 没有任何东西被求值，`fields` / `windows` 里写的只是响应 JSON 的点路径，唯一操作是
* 逐层下钻。
*
* ## 为什么把安全边界写在代码里而不是建议里
*
* 这个功能让**配置文件**决定一个携带用户 API key 的请求发往哪里。风险全在此，靠
* 「提醒用户小心」一点都没用：
*
* 1. `origin` 只是查找键：请求 URL 由**匹配到的 provider 的 origin** 构造，绝不由
*    声明的 origin 自己决定。匹配不到任何已配置的 provider 就不发请求。
* 2. `path` 必须单斜杠绝对路径：`//evil.example/x` 是协议相对 URL，`new URL()` 会
*    把它解析到别的主机；构造后还会再校验一次 origin。
* 3. 只发 GET，无请求体，无自定义 method / headers。
* 4. 凭据仍只从匹配 provider 自己的凭据取：显式 `apiKeyEnv` 优先，缺省按路由
*    约定 ref（新版宿主的存放形态，见 route-keys.ts）经同一凭据 seam 解析；声明
*    不能指定任何凭据。
* 5. 跨源重定向直接失败，不跟随——那是绕过第 1 条最省事的办法。
* 6. 响应体有大小上限与共享超时，坏 / 恶意端点拖不住面板。
* 7. 声明不能覆盖内置读法：只在内置表答不上来时它才轮到。
*
* 这类行会标 `declared`，因为数字来自用户自己写的路径——取错是配置问题，界面要让
* 这一点看得出来；全部字段都没取到时给 `reason`，而不是留一张和「上游没返回」无从
* 区分的空卡。
*/
/** Abort a declared fetch when the upstream hangs beyond this budget. */
const FETCH_TIMEOUT_MS$2 = 8e3;
/** 响应体上限（字节）：坏 / 恶意端点不能拖住面板或耗尽内存。 */
const MAX_BODY_BYTES$2 = 1e6;
/** 声明端点查询的熔断门：按（匹配 provider origin + path）独立熔断，各端点互不干扰。 */
const declaredGate = createCooldownGate({
	failures: 3,
	cooldownMs: 6e4
});
/** 会触及原型链的路径段：一律拒绝（读结果不是文档自带字段）。 */
const FORBIDDEN_SEGMENTS = /* @__PURE__ */ new Set([
	"__proto__",
	"constructor",
	"prototype"
]);
/**
* 归一化 baseURL 为可比的 origin：`scheme://host[:port]`，剥掉 scheme 的默认端口，
* host 转小写，忽略路径。无法解析返回 undefined。
* @param baseURL - provider 的端点地址，或声明里的 origin。
*/
function normalizeDeclaredOrigin(baseURL) {
	if (typeof baseURL !== "string" || baseURL.trim() === "") return void 0;
	let url;
	try {
		url = new URL(baseURL.trim());
	} catch {
		return;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return void 0;
	const defaultPort = url.protocol === "https:" ? "443" : "80";
	const port = url.port === "" || url.port === defaultPort ? "" : `:${url.port}`;
	return `${url.protocol}//${url.hostname.toLowerCase()}${port}`;
}
/**
* 沿点路径走进已解析的响应体。
* 任何失败都是同一个答案 `undefined`——路径不匹配是这份响应没有那个字段，是卡片
* 本来就渲染得了的事实，不是错误，而且不该让已解析成功的字段被牵连。
* @param body - 已解析的响应 JSON。
* @param path - 点路径（如 `data.balance`）。
* @returns 路径处的值，或 undefined（路径缺失 / 中途不是对象 / 命中原型链）。
*/
function readDeclaredPath(body, path) {
	if (typeof path !== "string" || path === "") return void 0;
	let cursor = body;
	for (const segment of path.split(".")) {
		if (cursor === null || typeof cursor !== "object") return void 0;
		if (FORBIDDEN_SEGMENTS.has(segment)) return void 0;
		cursor = cursor[segment];
	}
	return cursor;
}
/** 数字常以字符串抵达（如 `"110.00"`），统一转 number；非有限数返回 undefined。 */
function toNumber(value) {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
}
/** 百分比收敛到 0–100。 */
function clampPercent$2(value) {
	return Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
}
/** 解出一个窗口的已用百分比：usedPercent 路径 > usedRatio 路径 > used/limit 组合。 */
function windowUsedPercent(body, input) {
	const ratio = typeof input.usedPercent === "string" ? toNumber(readDeclaredPath(body, input.usedPercent)) : void 0;
	if (ratio !== void 0) return clampPercent$2(ratio);
	const usageRatio = typeof input.usedRatio === "string" ? toNumber(readDeclaredPath(body, input.usedRatio)) : void 0;
	if (usageRatio !== void 0) return clampPercent$2(usageRatio * 100);
	const used = typeof input.used === "string" ? toNumber(readDeclaredPath(body, input.used)) : void 0;
	const total = typeof input.limit === "string" ? toNumber(readDeclaredPath(body, input.limit)) : void 0;
	if (used !== void 0 && total !== void 0 && total > 0) return clampPercent$2(used / total * 100);
	return null;
}
/**
* 解出一个窗口的重置时刻：resetsAt 路径 > resetInSeconds 路径（now + 秒）推算。
* @param body - 已解析的响应 JSON。
* @param input - 窗口配置。
* @param nowMs - 当前时刻（epoch ms）。
* @returns ISO 时刻字符串，或 undefined。
*/
function windowResetsAt(body, input, nowMs) {
	if (typeof input.resetsAt === "string") {
		const value = readDeclaredPath(body, input.resetsAt);
		if (typeof value === "string" && value !== "") return value;
	}
	if (typeof input.resetInSeconds === "string") {
		const seconds = toNumber(readDeclaredPath(body, input.resetInSeconds));
		if (seconds !== void 0 && Number.isFinite(seconds) && seconds >= 0) return new Date(nowMs + seconds * 1e3).toISOString();
	}
}
/** 把一条声明窗口配置解析成面板可渲染的滚动窗口；取不到已用百分比则不产出。 */
function resolveDeclaredWindow(body, input, nowMs) {
	const used = windowUsedPercent(body, input);
	if (used === null) return null;
	const remaining = clampPercent$2(Math.max(0, 100 - used));
	const resetsAt = windowResetsAt(body, input, nowMs);
	const remainingAmount = typeof input.used === "string" && typeof input.limit === "string" ? (() => {
		const u = toNumber(readDeclaredPath(body, input.used));
		const t = toNumber(readDeclaredPath(body, input.limit));
		return u !== void 0 && t !== void 0 ? t - u : void 0;
	})() : void 0;
	return {
		kind: input.kind ?? "weekly",
		usedPercent: used,
		remainingPercent: remaining,
		...resetsAt === void 0 ? {} : { resetsAt },
		...remainingAmount === void 0 ? {} : { remaining: remainingAmount }
	};
}
/**
* 校验并编译一条声明端点：能否安全地给出一条查询方案。
* 返回方案的 `read` 用匹配到 provider 的 origin 构造 URL；路径不合规（非单斜杠绝对）
* 返回 undefined，该账户保持「unsupported」，这是真话，也是它没声明之前的样子。
*/
function compileDeclaredEndpoint(decl) {
	const path = decl?.path;
	if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) return void 0;
	return path;
}
/**
* 查询一组声明端点的余额/额度。每个声明独立成败，互不影响。
* @param ctx - host context carrying the credentials seam.
* @param providers - llm-pi-ai providers dict（`<route> → { baseURL?, apiKeyEnv? }`）。
* @param declarations - 声明端点配置列表。
* @returns 每个匹配到 provider 的声明一行结果；无匹配的声明不上报（不产生请求）。
*/
async function queryDeclaredEndpoints(ctx, providers, declarations) {
	const byOrigin = /* @__PURE__ */ new Map();
	for (const [route, entry] of Object.entries(providers)) {
		const origin = entry.baseURL === void 0 ? void 0 : normalizeDeclaredOrigin(entry.baseURL);
		if (origin !== void 0 && !byOrigin.has(origin)) byOrigin.set(origin, {
			route,
			...entry.apiKeyEnv !== void 0 ? { apiKeyEnv: entry.apiKeyEnv } : {}
		});
	}
	const resolveRef = async (name) => {
		try {
			const hit = await ctx.credentials.resolve(credentialRef(name));
			return hit?.value !== void 0 && hit.value !== "" ? hit.value : void 0;
		} catch {
			return;
		}
	};
	return await Promise.all(declarations.map(async (decl) => {
		const displayName = typeof decl.displayName === "string" && decl.displayName !== "" ? decl.displayName : "已声明";
		const provider = `declared:${displayName}`;
		const declOrigin = normalizeDeclaredOrigin(decl.origin);
		const matched = declOrigin === void 0 ? void 0 : byOrigin.get(declOrigin);
		const identity = {
			provider,
			displayName,
			declared: true,
			walletKind: "relay",
			sourceRoute: matched?.route ?? provider,
			attributedRoutes: matched ? [matched.route] : []
		};
		const requestPath = compileDeclaredEndpoint(decl);
		if (requestPath === void 0) return {
			...identity,
			error: "invalid",
			reason: "path 必须单斜杠绝对路径"
		};
		if (matched === void 0) return {
			...identity,
			error: "unconfigured",
			reason: "未匹配到同源 provider（需先在 llm-pi-ai 配好 baseURL）"
		};
		const gateKey = `${declOrigin}${requestPath}`;
		if (!declaredGate.check(gateKey)) return {
			...identity,
			error: "unreachable"
		};
		const hit = await firstResolvedRef([...matched.apiKeyEnv !== void 0 ? [matched.apiKeyEnv] : [], ...routeKeyRefCandidates(matched.route)], resolveRef);
		if (hit === void 0) return {
			...identity,
			error: "unconfigured"
		};
		const url = new URL(requestPath, declOrigin);
		if (url.origin !== declOrigin) return {
			...identity,
			error: "invalid",
			reason: "跨源路径被拒绝"
		};
		try {
			const body = await fetchDeclaredBody(url, decl.raw === true, hit.value);
			const fields = decl.fields ?? {};
			const total = typeof fields.total === "string" ? toNumber(readDeclaredPath(body, fields.total)) : void 0;
			const granted = typeof fields.granted === "string" ? toNumber(readDeclaredPath(body, fields.granted)) : void 0;
			const used = typeof fields.used === "string" ? toNumber(readDeclaredPath(body, fields.used)) : void 0;
			const currency = typeof fields.currency === "string" ? readDeclaredPath(body, fields.currency) : void 0;
			const plan = typeof fields.plan === "string" ? readDeclaredPath(body, fields.plan) : void 0;
			const windows = (decl.windows ?? []).map((w) => resolveDeclaredWindow(body, w, Date.now())).filter((w) => w !== null);
			declaredGate.success(gateKey);
			const nothingResolved = total === void 0 && granted === void 0 && used === void 0 && windows.length === 0;
			return {
				...identity,
				...total !== void 0 ? { totalBalance: total } : {},
				...granted !== void 0 ? { grantedBalance: granted } : {},
				...typeof currency === "string" && currency !== "" ? { currency } : {},
				...typeof plan === "string" && plan !== "" ? { plan } : {},
				...windows.length === 0 ? {} : { windows },
				...nothingResolved ? {
					error: "invalid",
					reason: "声明路径未命中任何字段"
				} : {}
			};
		} catch {
			declaredGate.fail(gateKey);
			return {
				...identity,
				error: "unreachable"
			};
		}
	}));
}
/**
* 带边界约束的 GET 请求：只 GET、跨源重定向直接失败、响应体上限、共享超时。
* 401/403 → unauthorized（调用方判定）；其余非 2xx / 超限抛错（走 unreachable）。
*/
async function fetchDeclaredBody(url, raw, apiKey) {
	const doRequest = async () => {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS$2);
		try {
			const response = await fetch(url.toString(), {
				method: "GET",
				headers: {
					accept: "application/json",
					...raw ? {} : { authorization: `Bearer ${apiKey}` }
				},
				signal: controller.signal,
				redirect: "manual"
			});
			if (response.type === "opaqueredirect" || response.status >= 300 && response.status < 400) throw new HttpStatusError("redirect", 302);
			if (response.status === 401 || response.status === 403) throw new HttpStatusError("unauthorized", response.status);
			if (!response.ok) throw new HttpStatusError("http-error", response.status);
			const text = await response.text();
			if (text.length > MAX_BODY_BYTES$2) throw new HttpStatusError("body-too-large", 413);
			try {
				return JSON.parse(text);
			} catch (cause) {
				throw new HttpStatusError("parse-error", 0);
			}
		} finally {
			clearTimeout(timer);
		}
	};
	return await withRetry(doRequest, {
		retries: 1,
		baseDelayMs: 250,
		maxDelayMs: 2e3
	});
}
/** HTTP 状态错误：携带 statusCode，供调用方区分 unauthorized / 其它。 */
var HttpStatusError = class extends Error {
	statusCode;
	kind;
	constructor(kind, statusCode) {
		super(`${kind}:${String(statusCode)}`);
		this.kind = kind;
		this.statusCode = statusCode;
	}
};
//#endregion
//#region lib/types/reconcile.js
/**
* 余额差交叉校验（reconcile）：用官方账户余额当日变动反推消费，与本地账本
* 的当日官方费用比对。若二者偏差超阈值，提示用户核对价格表或近期账单——
* 这是让计费数据可信的兜底机制，也是对账的稳定锚点。
*
* 只对官方直连渠道（DeepSeek 官方）对账：订阅 / Coding Plan / 第三方中转的
* 消费不动官方余额，强行用余额差替代今日费用会把订阅用户全天的消费归零。
* 充值、授信、币种变化都会让旧基准失去可比性，此时重置基准而非告警。
*
* 纯函数：输入上一基准与本次余额查询结果，输出新基准与对账事件，可独立单测。
*/
/** The daily official aggregate also includes other deepseek-* routes, the official
* origin (possibly shared), and web search (estimated cost, separate credentials).
* Require complete site coverage and exclude unrelated routes before comparing. */
function platformSpend(doc, day, providers, allowDirect = true, routes = ["deepseek", DEEPSEEK_PLATFORM_ROUTE]) {
	if (doc.staleSnapshot || doc.sessionListError !== void 0 || doc.unreadableSessions) return void 0;
	const owners = Object.entries(providers).filter(([, p]) => p.baseURL !== void 0 && siteOriginOf(p.baseURL) === "https://api.deepseek.com");
	const ownsLegacy = routes.includes("deepseek");
	const ownsPlatform = routes.includes(DEEPSEEK_PLATFORM_ROUTE);
	const uniqueOrigin = owners.length === 1 && owners[0]?.[0] === "deepseek";
	if (!ownsPlatform && !(ownsLegacy && (allowDirect || uniqueOrigin))) return void 0;
	const daily = doc.byDay[day];
	if (daily === void 0) return doc.byDayModelsSite?.[day] === void 0 ? 0 : void 0;
	const models = doc.byDayModelsSite?.[day];
	if (models === void 0) return void 0;
	let coveredCalls = 0, coveredCost = 0, cost = 0;
	for (const sites of Object.values(models)) for (const [site, cell] of Object.entries(sites)) {
		if (siteKeyParts(site).kind === "unknown" && cell.calls > 0) return void 0;
		coveredCalls += cell.officialCalls;
		coveredCost += cell.officialCost;
		if (site === "direct:deepseek" && ownsLegacy) {
			if (!allowDirect) return void 0;
		} else if (site === `site:https://api.deepseek.com`) {
			if (!uniqueOrigin) return void 0;
			if (!ownsLegacy) continue;
		} else if (site !== `direct:deepseek-official` || !ownsPlatform) continue;
		if (cell.searchCalls || cell.officialCalls !== cell.calls || cell.calls && cell.officialCost <= 0) return void 0;
		cost += cell.officialCost;
	}
	return coveredCalls === daily.officialCalls && Math.abs(coveredCost - daily.officialCost) < 1e-6 ? cost : void 0;
}
/** 余额差对账阈值下限（元）：消费低于该值时不值得提示，避免小金额波动刷屏。 */
const MIN_DRIFT_ABS = .3;
/** 余额差相对容忍度：偏差超过较大一方的该比例才判漂移。 */
const DRIFT_RELATIVE = .15;
/**
* 归一化一个余额快照中的数值；非有限/缺失返回 0（对账只用其差值，0 安全）。
* @param value - 待归一化的数值。
*/
function num(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
/**
* 由本次余额查询与上一基准推出一份新的基准快照（用于下一次对账）。
* @param ref - 上一基准片段（date / currency / at）。
* @param balance - 本次余额查询结果。
* @param nowMs - 当前时刻。
*/
function snapOf(ref, balance, nowMs) {
	return {
		date: ref.date,
		total: num(balance.totalBalance),
		granted: num(balance.grantedBalance),
		topped: num(balance.toppedUpBalance),
		currency: typeof balance.currency === "string" ? balance.currency : ref.currency,
		at: nowMs
	};
}
/**
* 对账：用官方余额当日变动反推消费，与本地账本当日官方费用比对。
* @param prevRef - 上一基准（可为 null，表示首次/基准缺失）。
* @param balance - 本次余额查询结果。
* @param todayOfficialCost - 本地账本当日的官方渠道费用（CNY）。
* @param dayKey - 本地日期键（YYYY-MM-DD）。
* @param nowMs - 当前时刻（epoch ms）。
* @returns 新基准与对账事件；余额不可用（无 totalBalance）时返回 `{ ref: null, event: null }`。
*/
function reconcileBalanceDelta(prevRef, balance, todayOfficialCost, dayKey, nowMs, source = "deepseek") {
	const total = balance.totalBalance;
	if (typeof total !== "number" || !Number.isFinite(total)) return {
		ref: null,
		event: null
	};
	const snap = {
		...snapOf({
			date: dayKey,
			currency: ""
		}, balance, nowMs),
		source,
		costAtBaseline: todayOfficialCost
	};
	if (prevRef === null || prevRef.date !== dayKey || prevRef.source !== source || !Number.isFinite(prevRef.costAtBaseline)) return {
		ref: snap,
		event: { kind: "baseline" }
	};
	if (prevRef.currency !== snap.currency || todayOfficialCost < prevRef.costAtBaseline || snap.total > prevRef.total + .009) return {
		ref: snap,
		event: { kind: "structure-reset" }
	};
	if (snap.granted > prevRef.granted + .009 || snap.topped > prevRef.topped + .009) return {
		ref: snap,
		event: { kind: "structure-reset" }
	};
	const spent = prevRef.total - snap.total;
	if (spent <= .009) return {
		ref: prevRef,
		event: { kind: "flat" }
	};
	const cost = todayOfficialCost - prevRef.costAtBaseline;
	if (Math.abs(spent - cost) > Math.max(MIN_DRIFT_ABS, DRIFT_RELATIVE * Math.max(spent, cost))) return {
		ref: prevRef,
		event: {
			kind: "drift",
			spent,
			todayOfficialCost: cost
		}
	};
	return {
		ref: prevRef,
		event: {
			kind: "ok",
			spent,
			todayOfficialCost: cost
		}
	};
}
//#endregion
//#region lib/types/pricing-fetch.js
/**
* One-shot live pricing refresh for the billing dashboard.
*
* Fetches the USD → CNY mid rate and the OpenRouter model price list, maps
* matched models onto the built-in catalog keys, and returns the combined
* LivePricing. Every fetch failure degrades to the built-in values: the node
* half caches whatever succeeded and the browser dashboard falls back to the
* catalog for the rest — a total outage answers `{ source: 'builtin' }`.
*/
/** Abort a fetch when the upstream hangs beyond this budget. */
const FETCH_TIMEOUT_MS$1 = 8e3;
/** 每平台熔断门：单个定价上游连续可重试失败（网络 / 5xx / 429）达阈值后短路，
*  避免 6 小时刷新循环与每次启动在已故障的上游上反复打满超时。按 URL 独立。 */
const pricingGate = createCooldownGate({
	failures: 3,
	cooldownMs: 6e4
});
/**
* 解析 `{ rates: { CNY: number } }` 结构的汇率 JSON（open.er-api.com 与 AllRatesToday 通用）。
* @param text - 响应正文。
* @returns CNY 汇率；结构不符或非正数时 undefined。
*/
function parseRatesJsonCny(text) {
	try {
		const cny = JSON.parse(text).rates?.CNY;
		return typeof cny === "number" && Number.isFinite(cny) && cny > 0 ? cny : void 0;
	} catch {
		return;
	}
}
/**
* USD → CNY 汇率源，按顺序尝试：国内可达的腾讯财经行情（免 key、`~` 分隔
* 第 4 个字段为价格）优先，国外 open.er-api.com 兜底，再退到 AllRatesToday
* 免 key 端点（同结构）。任一源失败自动落到下一个；全部失败由调用方降级内置汇率。
*/
const RATE_SOURCES = [
	{
		url: "https://qt.gtimg.cn/q=whUSDCNY",
		parse: (text) => {
			const price = /"([^"]*)"/.exec(text)?.[1]?.split("~")[3];
			return price !== void 0 && price !== "" ? Number(price) : void 0;
		}
	},
	{
		url: "https://open.er-api.com/v6/latest/USD",
		parse: parseRatesJsonCny
	},
	{
		url: "https://allratestoday.com/api/open/latest/USD",
		parse: parseRatesJsonCny
	}
];
/** OpenRouter's public model list: per-token USD prices, no key needed. */
const ROUTER_URL = "https://openrouter.ai/api/v1/models";
/** models.dev 公开目录：pi-ai 预制提供方的上游数据源（USD / 1M tokens）。
* 接入它即与宿主「系统设置里预制的提供方模型」对齐——预制条目来自同一份数据。 */
const MODELS_DEV_URL = "https://models.dev/api.json";
/**
* models.dev provider id → 仪表盘厂商显示名。探测到的模型若其厂商显示名与此
* 映射命中则用之；未命中的回退为探活模型自带的厂商名（系统配置里的显示名）。
* 不作为过滤条件——只用于给 models.dev 条目补一个可读的厂商名。
*/
const MODELS_DEV_PROVIDERS = {
	deepseek: "DeepSeek",
	zhipu: "智谱 AI",
	zhipuai: "智谱 AI",
	zai: "智谱 AI",
	qwen: "阿里通义",
	alibaba: "阿里通义",
	moonshot: "月之暗面",
	moonshotai: "月之暗面",
	volcengine: "字节豆包",
	doubao: "字节豆包",
	minimax: "MiniMax",
	baidu: "百度文心",
	tencent: "腾讯混元",
	hunyuan: "腾讯混元",
	stepfun: "阶跃星辰",
	iflytek: "科大讯飞",
	sensetime: "商汤",
	baichuan: "百川智能",
	"01.ai": "零一万物",
	openai: "OpenAI",
	google: "Google",
	xai: "xAI",
	meta: "Meta",
	anthropic: "Anthropic",
	mistral: "Mistral"
};
/**
* Built-in catalog key → OpenRouter model-id candidates. Matching prefers an
* exact id, then a single strong substring hit (the router id contains the
* hint); an ambiguous hit is skipped so the built-in price stays
* authoritative. Hints are provider+generation words the router ids carry —
* correct or extend them as the market moves.
*/
const ROUTER_ID_HINTS = {
	"flash": ["deepseek-v4-flash", "deepseek-v4"],
	"pro": ["deepseek-v4-pro"],
	"glm": ["glm-5"],
	"qwen-3.8-max": ["qwen-3.8-max", "qwen3.8-max"],
	"qwen-max": ["qwen-max"],
	"qwen-plus": ["qwen-plus"],
	"gemini-pro": ["gemini-3-pro", "gemini-pro"],
	"gemini-flash": ["gemini-3-flash", "gemini-flash"],
	"gpt-5.6-sol": ["gpt-5.6-sol"],
	"gpt-5.6-terra": ["gpt-5.6-terra"],
	"gpt-5.6-luna": ["gpt-5.6-luna"],
	"grok": ["grok-4"],
	"llama": ["llama-4"],
	"kimi": ["kimi-k2"]
};
/** GET a URL's text body with a hard timeout and retry; null on any failure. */
async function fetchText(url) {
	if (!pricingGate.check(url)) return null;
	const doFetch = async () => {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS$1);
		try {
			const response = await fetch(url, { signal: controller.signal });
			if (!response.ok) {
				const error = /* @__PURE__ */ new Error(`HTTP ${String(response.status)}`);
				error.httpStatus = response.status;
				throw error;
			}
			return await response.text();
		} finally {
			clearTimeout(timer);
		}
	};
	try {
		const text = await withRetry(doFetch, {
			retries: 1,
			baseDelayMs: 250,
			maxDelayMs: 2e3
		});
		pricingGate.success(url);
		return text;
	} catch {
		pricingGate.fail(url);
		return null;
	}
}
/** GET a JSON endpoint with a hard timeout; null on any failure. */
async function fetchJson(url) {
	const text = await fetchText(url);
	if (text === null) return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}
/** Latest USD → CNY rate from the first working source, or undefined when none respond. */
/**
* EUR → CNY 汇率源。与 USD 同一套降级约定：腾讯行情优先（免 key、国内可达），
* open.er-api.com 兑底，AllRatesToday 再兜底；全部失败由调用方降级内置汇率，不阻塞其他价格拉取。
*/
const EUR_RATE_SOURCES = [
	{
		url: "https://qt.gtimg.cn/q=whEURCNY",
		parse: (text) => {
			const price = /"([^"]*)"/.exec(text)?.[1]?.split("~")[3];
			return price !== void 0 && price !== "" ? Number(price) : void 0;
		}
	},
	{
		url: "https://open.er-api.com/v6/latest/EUR",
		parse: parseRatesJsonCny
	},
	{
		url: "https://allratestoday.com/api/open/latest/EUR",
		parse: parseRatesJsonCny
	}
];
/**
* 按顺序尝试汇率源，返回第一个合法正数。
* @param sources - 待尝试的汇率源。
* @returns 汇率；全部失败时 undefined。
*/
async function fetchRateFrom(sources) {
	for (const source of sources) {
		const text = await fetchText(source.url);
		if (text === null) continue;
		const value = source.parse(text);
		if (value !== void 0 && Number.isFinite(value) && value > 0) return value;
	}
}
async function fetchRate() {
	return fetchRateFrom(RATE_SOURCES);
}
/** OpenRouter model rows with usable USD unit prices, or undefined on failure. */
async function fetchRouterModels() {
	const data = await fetchJson(ROUTER_URL);
	if (data === null || typeof data !== "object") return void 0;
	const list = data.data;
	if (!Array.isArray(list)) {
		console.warn("[usage-billing] openrouter models response drifted: expected a `data` array");
		return;
	}
	const models = [];
	for (const item of list) {
		if (item === null || typeof item !== "object") continue;
		const { id, pricing } = item;
		if (typeof id !== "string" || pricing === null || typeof pricing !== "object") continue;
		const { prompt, completion } = pricing;
		if (typeof prompt !== "number" || typeof completion !== "number") continue;
		if (!Number.isFinite(prompt) || !Number.isFinite(completion)) continue;
		models.push({
			id,
			input: prompt * 1e6,
			output: completion * 1e6
		});
	}
	return models;
}
/** Match one catalog key's candidates: exact id first, then per-hint unique strong substring. */
function matchRouterModel(hints, models) {
	const exact = models.find((model) => hints.some((hint) => model.id === hint));
	if (exact !== void 0) return exact;
	for (const hint of hints) {
		if (hint.length < 8) continue;
		const strong = models.filter((model) => model.id.includes(hint));
		if (strong.length === 1) return strong[0];
	}
}
/** Map router matches onto catalog keys; undefined when nothing matched. */
function buildPrices(models) {
	const result = {};
	for (const [key, hints] of Object.entries(ROUTER_ID_HINTS)) {
		const hit = matchRouterModel(hints, models);
		if (hit === void 0) continue;
		result[key] = {
			input: hit.input,
			cacheHit: hit.input * .1,
			output: hit.output
		};
	}
	return Object.keys(result).length > 0 ? result : void 0;
}
/** 有限正数收窄（models.dev cost 字段的 durable 边界）。 */
function asPrice(value) {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
/** models.dev 常把同一模型收录在多个 provider 下（厂商 + 转售）。这些 id 是模型
*  自身的厂商，其报价视为权威：转售可能加价，也可能省略 cache_read 而落到下方
*  `input * 0.1` 的猜测值。去重时优先采用。 */
const FIRST_PARTY_PRICE_SOURCES = /* @__PURE__ */ new Set([
	"anthropic",
	"openai",
	"google",
	"mistral",
	"deepseek",
	"moonshotai",
	"zhipuai",
	"alibaba",
	"alibaba-cn",
	"xai",
	"meta",
	"cohere",
	"ai21",
	"minimax",
	"stepfun",
	"upstage",
	"perplexity",
	"morph"
]);
/**
* models.dev 响应 → 目录外补充条目。不再按厂商白名单过滤：凡是有有效
* cost 的模型都纳入（探活模型可能来自任何预制厂商，白名单会漏掉）。厂商
* 显示名优先取映射，未命中用 provider id。导出供测试：纯函数。
* @param data - `https://models.dev/api.json` 的响应体。
* @returns 补充条目（按 provider 顺序稳定；仅含可计价的模型）。
*/
function buildExtraModels(data) {
	if (data === null || typeof data !== "object") return [];
	const catalogKeys = /* @__PURE__ */ new Set([...BUILTIN_MODEL_CATALOG.map((entry) => entry.key.toLowerCase()), ...Object.keys(BUILTIN_MODEL_KEY_ALIASES).map((key) => BUILTIN_MODEL_KEY_ALIASES[key]?.toLowerCase() ?? key.toLowerCase())]);
	const offers = /* @__PURE__ */ new Map();
	const familyVendorVotes = /* @__PURE__ */ new Map();
	for (const [providerId, providerDoc] of Object.entries(data)) {
		if (providerDoc === null || typeof providerDoc !== "object") continue;
		const models = providerDoc.models;
		if (models === null || typeof models !== "object") continue;
		const providerKey = providerId.toLowerCase();
		const providerName = providerDoc.name;
		const providerDisplay = MODELS_DEV_PROVIDERS[providerKey] ?? (typeof providerName === "string" && providerName !== "" ? providerName : providerId);
		for (const [modelId, modelDoc] of Object.entries(models)) {
			const catalogKey = (BUILTIN_MODEL_KEY_ALIASES[modelId] ?? modelId).toLowerCase();
			if (catalogKeys.has(catalogKey)) continue;
			const key = catalogKey;
			if (modelDoc === null || typeof modelDoc !== "object") continue;
			const cost = modelDoc.cost;
			if (cost === null || typeof cost !== "object") continue;
			const input = asPrice(cost.input);
			const output = asPrice(cost.output);
			if (input === void 0 || output === void 0) continue;
			const declaredCacheRead = asPrice(cost.cache_read);
			const cacheRead = declaredCacheRead ?? input * .1;
			const declaredCacheWrite = asPrice(cost.cache_write);
			const name = modelDoc.name;
			const familyValue = modelDoc.family;
			const family = typeof familyValue === "string" && familyValue !== "" ? familyValue : void 0;
			const slash = modelId.indexOf("/");
			const namespace = slash > 0 ? modelId.slice(0, slash).toLowerCase() : "";
			const firstParty = FIRST_PARTY_PRICE_SOURCES.has(providerKey) || namespace !== "" && namespace === providerKey;
			if (firstParty && family !== void 0) {
				let votes = familyVendorVotes.get(family);
				if (votes === void 0) {
					votes = /* @__PURE__ */ new Map();
					familyVendorVotes.set(family, votes);
				}
				votes.set(providerDisplay, (votes.get(providerDisplay) ?? 0) + 1);
			}
			let list = offers.get(key);
			if (list === void 0) {
				list = [];
				offers.set(key, list);
			}
			list.push({
				entry: {
					key,
					name: typeof name === "string" && name !== "" ? name : modelId,
					provider: providerDisplay,
					price: {
						input,
						cacheHit: cacheRead,
						output,
						...declaredCacheWrite !== void 0 ? { cacheWrite: declaredCacheWrite } : {}
					}
				},
				input,
				output,
				pair: `${input}/${output}`,
				firstParty,
				declared: declaredCacheRead !== void 0,
				namespace,
				...family === void 0 ? {} : { family },
				providerDisplay
			});
		}
	}
	const familyVendor = /* @__PURE__ */ new Map();
	for (const [family, votes] of familyVendorVotes) {
		let winner;
		let winnerVotes = 0;
		for (const [vendor, count] of votes) if (count > winnerVotes) {
			winnerVotes = count;
			winner = vendor;
		}
		if (winner !== void 0) familyVendor.set(family, winner);
	}
	const extras = [];
	for (const list of offers.values()) {
		const firstPartyRow = list.find((candidate) => candidate.firstParty);
		let pool;
		if (firstPartyRow !== void 0) pool = list.filter((candidate) => candidate.firstParty);
		else {
			const tally = /* @__PURE__ */ new Map();
			for (const candidate of list) tally.set(candidate.pair, (tally.get(candidate.pair) ?? 0) + 1);
			let consensus;
			let consensusCount = 0;
			for (const [pair, count] of tally) if (count > consensusCount) {
				consensusCount = count;
				consensus = pair;
			}
			if (consensusCount > 1) pool = list.filter((candidate) => candidate.pair === consensus);
			else {
				const sorted = [...list].sort((a, b) => a.input - b.input || a.output - b.output);
				const median = sorted[Math.floor((sorted.length - 1) / 2)];
				pool = median === void 0 ? [] : [median];
			}
		}
		const best = pool.find((candidate) => candidate.declared) ?? pool[0];
		if (best === void 0) continue;
		const familyName = list.find((candidate) => candidate.family !== void 0)?.family;
		const learnedVendor = familyName === void 0 ? void 0 : familyVendor.get(familyName);
		best.entry.provider = learnedVendor ?? (best.firstParty ? best.providerDisplay : best.namespace !== "" ? MODELS_DEV_PROVIDERS[best.namespace] ?? best.namespace : familyName !== void 0 ? familyName.charAt(0).toUpperCase() + familyName.slice(1) : best.providerDisplay);
		extras.push(best.entry);
	}
	return extras;
}
/** 支持从 models.dev 拉取实时基准单价的外部平台 id（不含原厂内置目录）。 */
const BENCHMARK_PROVIDER_IDS = [
	"opencode-go",
	"opencode",
	"alibaba-cn"
];
/**
* 归一化 models.dev 基准模型键，优先命中内置目录别名（如 `deepseek-v4.1-flash` → `flash`），
* 其次剥离命名空间后再查别名（如 `ZHIPU/GLM-5.3-Flash` → `glm-5.3-flash`）。
*/
function normalizeBenchmarkModelKey(modelId) {
	const lower = modelId.toLowerCase();
	const exact = BUILTIN_MODEL_KEY_ALIASES[modelId] ?? BUILTIN_MODEL_KEY_ALIASES[lower];
	if (exact !== void 0) return exact.toLowerCase();
	const slash = modelId.indexOf("/");
	if (slash > 0) {
		const tail = modelId.slice(slash + 1);
		const tailLower = tail.toLowerCase();
		return (BUILTIN_MODEL_KEY_ALIASES[tail] ?? BUILTIN_MODEL_KEY_ALIASES[tailLower] ?? tailLower).toLowerCase();
	}
	return lower;
}
/**
* 从 models.dev 响应中提取 OpenCode Go / OpenCode Console / 阿里云百炼的按量价格表
* （USD / 1M tokens），供订阅套餐折算设置做实时横向对照。
*/
function buildBenchmarkPrices(data) {
	if (data === null || typeof data !== "object") return void 0;
	const root = data;
	const result = {};
	for (const providerId of BENCHMARK_PROVIDER_IDS) {
		const providerDoc = root[providerId];
		if (providerDoc === null || typeof providerDoc !== "object") continue;
		const models = providerDoc.models;
		if (models === null || typeof models !== "object") continue;
		const map = {};
		const meta = /* @__PURE__ */ new Map();
		for (const [modelId, modelDoc] of Object.entries(models)) {
			const lowerId = modelId.toLowerCase();
			if (lowerId.endsWith("-free") || lowerId.includes(":free")) continue;
			if (modelDoc === null || typeof modelDoc !== "object") continue;
			const cost = modelDoc.cost;
			if (cost === null || typeof cost !== "object") continue;
			const input = asPrice(cost.input);
			const output = asPrice(cost.output);
			if (input === void 0 || output === void 0) continue;
			const declaredCacheRead = asPrice(cost.cache_read);
			const cacheHit = declaredCacheRead ?? input * .1;
			const declaredCacheWrite = asPrice(cost.cache_write);
			const key = normalizeBenchmarkModelKey(modelId);
			const direct = !modelId.includes("/");
			const declaredCache = declaredCacheRead !== void 0;
			const prev = meta.get(key);
			if (prev !== void 0) {
				if (prev.direct && !direct) continue;
				if (prev.direct === direct && prev.declaredCache && !declaredCache) continue;
			}
			meta.set(key, {
				direct,
				declaredCache
			});
			map[key] = {
				input,
				cacheHit,
				...declaredCacheRead === void 0 ? { cacheHitEstimated: true } : {},
				output,
				...declaredCacheWrite !== void 0 ? { cacheWrite: declaredCacheWrite } : {}
			};
		}
		if (Object.keys(map).length > 0) result[providerId] = map;
	}
	return Object.keys(result).length > 0 ? result : void 0;
}
/**
* Fetch the live pricing once at boot. Both upstreams run in parallel; a
* failure in either degrades independently to the built-in value.
* @returns the live pricing snapshot (builtin when everything failed).
*/
async function fetchLivePricing() {
	const [rate, rateEur, models, modelsDev] = await Promise.all([
		fetchRate(),
		fetchRateFrom(EUR_RATE_SOURCES),
		fetchRouterModels(),
		fetchJson(MODELS_DEV_URL)
	]);
	const prices = models === void 0 ? void 0 : buildPrices(models);
	const extraModels = modelsDev === null ? void 0 : buildExtraModels(modelsDev);
	const benchmarkPrices = modelsDev === null ? void 0 : buildBenchmarkPrices(modelsDev);
	if (rate === void 0 && rateEur === void 0 && prices === void 0 && (extraModels === void 0 || extraModels.length === 0) && benchmarkPrices === void 0) return { source: "builtin" };
	return {
		source: "live",
		...rate !== void 0 ? { rate } : {},
		...rateEur !== void 0 ? { rateEur } : {},
		...prices !== void 0 ? { prices } : {},
		...extraModels !== void 0 && extraModels.length > 0 ? { extraModels } : {},
		...benchmarkPrices !== void 0 ? { benchmarkPrices } : {}
	};
}
const ARK_TARGET = {
	host: "ark.cn-beijing.volcengineapi.com",
	region: "cn-beijing",
	service: "ark"
};
const ARK_TIMEOUT_MS = 8e3;
/**
* 凭据引用值的格式：`<AK>:<SK>` 或 `<AK>:<SK>:<SessionToken>`。AK / SK 都不含
* 冒号，按前两个冒号切；会话令牌取余下整段（它的内容不设限）。
* @returns 解析成功返回凭据；缺段返回 undefined（调用方按未授权处理，不发请求）。
*/
function parseVolcCredential(value) {
	const first = value.indexOf(":");
	if (first === -1) return void 0;
	const accessKeyId = value.slice(0, first).trim();
	const rest = value.slice(first + 1);
	const second = rest.indexOf(":");
	const secretAccessKey = (second === -1 ? rest : rest.slice(0, second)).trim();
	const sessionToken = second === -1 ? "" : rest.slice(second + 1).trim();
	if (accessKeyId === "" || secretAccessKey === "") return void 0;
	return {
		accessKeyId,
		secretAccessKey,
		...sessionToken === "" ? {} : { sessionToken }
	};
}
/** 签名用的请求时间 `YYYYMMDDTHHMMSSZ`（UTC，秒精度）。 */
function volcXDate(nowMs) {
	return new Date(nowMs).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}
/** RFC 3986 编码：encodeURIComponent 之外再把 `!'()*` 编掉（官方要求空格为 %20 等严格形式）。 */
function rfc3986(value) {
	return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}
/** 规范查询串：参数名 ASCII 升序、名与值都做 RFC 3986 编码。 */
function volcCanonicalQuery(params) {
	return Object.keys(params).sort().map((key) => `${rfc3986(key)}=${rfc3986(params[key] ?? "")}`).join("&");
}
const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data, "utf8").digest();
/**
* 构造 `Authorization` 头（火山引擎 Signature V4）。导出供测试：纯函数，输入
* 确定则签名确定。
*
* 规范请求 = 方法、`/`、规范查询串、规范头、签名头名、请求体哈希，逐行以 `\n`
* 相连；每个规范头自带结尾换行，所以头与签名头名之间是一个空行。参与签名的头
* 固定为 `host`、`x-date`，带会话令牌时再加 `x-security-token`（临时凭据的令牌
* 必须计入签名）。派生密钥链是 HMAC(SK, date) → HMAC(region) → HMAC(service) →
* HMAC("request")，**kSecret 就是 SK 本身、没有前缀**，每一步的密钥取上一步的
* 原始字节。
* @param credential - 访问控制凭据。
* @param request - 请求方法 / 查询串 / 请求体。
* @param nowMs - 签名时刻（毫秒）。
* @param target - 签名目标（主机 / 地域 / 服务名）；缺省为方舟 OpenAPI 端点，其余
*  取值只用于对照官方文档里别的产品的示例。
* @returns `HMAC-SHA256 Credential=…, SignedHeaders=…, Signature=…`。
*/
function volcAuthorization(credential, request, nowMs, target = {}) {
	const { host, region, service } = {
		...ARK_TARGET,
		...target
	};
	const xDate = volcXDate(nowMs);
	const date = xDate.slice(0, 8);
	const headers = {
		host,
		"x-date": xDate,
		...credential.sessionToken === void 0 ? {} : { "x-security-token": credential.sessionToken }
	};
	const names = Object.keys(headers).sort();
	const canonicalHeaders = names.map((name) => `${name}:${headers[name].trim()}\n`).join("");
	const signedHeaders = names.join(";");
	const canonical = `${request.method}\n/\n${request.query}\n${canonicalHeaders}\n${signedHeaders}\n${sha256Hex(request.body)}`;
	const scope = `${date}/${region}/${service}/request`;
	const stringToSign = `HMAC-SHA256\n${xDate}\n${scope}\n${sha256Hex(canonical)}`;
	const kDate = hmac(Buffer.from(credential.secretAccessKey, "utf8"), date);
	const kRegion = hmac(kDate, region);
	const kService = hmac(kRegion, service);
	const kSigning = hmac(kService, "request");
	const signature = hmac(kSigning, stringToSign).toString("hex");
	return `HMAC-SHA256 Credential=${credential.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}
/**
* 调用一次方舟 OpenAPI（POST，Action / Version 走查询串，请求体为空）：V4 签名 +
* 超时保护，返回响应里的 `Result`。HTTP 层错误与业务错误（`ResponseMetadata.Error`
* 可能随 HTTP 200 下发）都带 `httpStatus` 抛出，鉴权类错误另带
* `code: 'unauthorized'`，调用方按 unauthorized / unavailable / invalid 归类。
* @param credential - 访问控制凭据。
* @param action - OpenAPI 的 Action 名（如 `GetAFPUsage`）。
* @param version - OpenAPI 的 Version（如 `2024-01-01`）。
* @param options.endpoint - 端点覆盖，仅测试用（本地假服务）；生产恒为官方地址。
* @param options.timeoutMs - 超时（毫秒），默认 8 秒。
* @returns 响应 JSON 的 `Result` 对象。
*/
async function callArkOpenApi(credential, action, version, options = {}) {
	const endpoint = new URL(options.endpoint ?? `https://ark.cn-beijing.volcengineapi.com/`);
	const query = volcCanonicalQuery({
		Action: action,
		Version: version
	});
	const nowMs = Date.now();
	const authorization = volcAuthorization(credential, {
		method: "POST",
		query,
		body: ""
	}, nowMs, { host: endpoint.host });
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? ARK_TIMEOUT_MS);
	try {
		const response = await fetch(`${endpoint.origin}${endpoint.pathname}?${query}`, {
			method: "POST",
			headers: {
				host: endpoint.host,
				"x-date": volcXDate(nowMs),
				...credential.sessionToken === void 0 ? {} : { "x-security-token": credential.sessionToken },
				"content-type": "application/x-www-form-urlencoded",
				authorization
			},
			body: "",
			signal: controller.signal
		});
		const doc = await response.json().catch(() => null);
		const error = doc?.ResponseMetadata?.Error;
		if (!response.ok || error !== void 0 && error !== null) {
			const err = error ?? {};
			const code = typeof err.Code === "string" ? err.Code : `HTTP ${String(response.status)}`;
			const unauthorized = response.status === 401 || response.status === 403 || /AuthFailure|AccessKey|Signature|SecurityToken|Unauthorized|Forbidden|InvalidAuthorization/i.test(code);
			throw Object.assign(new Error(code), {
				httpStatus: response.status,
				...unauthorized ? { code: "unauthorized" } : {}
			});
		}
		if (doc === null || doc.Result === void 0 || doc.Result === null) throw Object.assign(/* @__PURE__ */ new Error("no Result envelope"), { code: "invalid" });
		return doc.Result;
	} finally {
		clearTimeout(timer);
	}
}
//#endregion
//#region lib/types/silent.js
/**
* 静默吞错的结构化记录（S-6）：「缺失=未配置」类 catch 的统一出口。
*
* 本仓 78 处 server 端 catch 多数是有意的静默（文件缺失=首次运行、凭据未
* 配置=跳过该 provider），此前唯一载体是注释——用户报「X 不工作」时只能靠
* 猜。本工具把这些静默升级为**节流的结构化日志**：同 reason 5 分钟最多一条
* info，宿主日志可 grep `swallowed:`，诊断时看得到「哪个环节吞了什么」，
* 而又不把已知常态刷成告警噪音。
*
* 不取代 console.warn——已知异常需要用户行动的（账本损坏、刷新失败）继续
* warn；这里只收「确认无害的静默」。节流状态导出重置仅供测试。
*/
const THROTTLE_MS = 3e5;
const lastLoggedAt = /* @__PURE__ */ new Map();
/**
* 记录一次有意的静默吞错。
* @param reason - 稳定的短横线 reason 键（如 `reconcile-ref-missing`），节流以此为粒度。
* @param error - 可选的原始异常（Error 打 message，其他值原样）。
*/
function swallowed(reason, error) {
	const now = Date.now();
	const last = lastLoggedAt.get(reason);
	if (last !== void 0 && now - last < THROTTLE_MS) return;
	lastLoggedAt.set(reason, now);
	if (error === void 0) {
		console.info(`[usage-billing] swallowed: ${reason}`);
		return;
	}
	console.info(`[usage-billing] swallowed: ${reason}`, error instanceof Error ? error.message : error);
}
//#endregion
//#region lib/types/subscriptions.js
/**
* Subscription-plan quota polling (node half): how much of each coding/token
* plan is left. The billing dashboard already exempts subscription providers
* from per-token cost; this module surfaces the REMAINING quota so the user
* sees plan headroom instead of a blank row.
*
* The panel shows only the plans the user actually configured: adapters with
* a known quota API (Kimi, Z.ai, OpenCode Go) query the remaining amount;
* other subscription providers the harness recognizes (volcengine / baidu /
* qwen / xiaomi token plans, agent plans…) are identified and listed with a
* "no quota API" marker rather than hidden. API keys come from the `llm-pi-ai`
* settings namespace resolved through the credentials seam: the classic
* `apiKeyEnv` refs, or — on hosts whose settings UI stores route keys as
* credentials refs named after the route (`<ROUTE>_API_KEY`, catalog ambient
* names as fallback) — the conventional refs, matched against the same
* subscription-class route ids.
*/
/** 每平台熔断门：某个订阅适配器连续可重试失败（网络 / 5xx / 429）达阈值后
*  短路由不可用，避免 30 秒轮询对已故障的上游反复打满超时。鉴权失败（unauthorized）
*  是配置问题，不计入熔断。 */
const subscriptionGate = createCooldownGate({
	failures: 3,
	cooldownMs: 6e4
});
/**
* 解析 OpenCode 客户端凭据文档（~/.local/share/opencode/auth.json）里的
* OpenCode Go token。两种形态都收：
* - 平铺：`{"token": "..."}` / `{"key": "..."}` / `{"apiKey": "..."}` / 裸字符串；
* - 按 provider 分桶（实测形态）：`{"opencode-go": {"type": "api", "key": "..."}}`，
*   桶序 opencode-go → opencode → zen 即优先序。
* 识别不出返回空串，绝不抛错——这只是一次便利回退。
*/
function parseOpenCodeAuthDocument(document) {
	if (typeof document === "string" && document.trim() !== "") return document.trim();
	if (document === null || typeof document !== "object") return "";
	const record = document;
	const topToken = record["token"] ?? record["key"] ?? record["apiKey"];
	if (typeof topToken === "string" && topToken !== "") return topToken;
	for (const bucket of [
		"opencode-go",
		"opencode",
		"zen"
	]) {
		const entry = record[bucket];
		if (entry === null || typeof entry !== "object") continue;
		const entryRecord = entry;
		const bucketToken = entryRecord["key"] ?? entryRecord["token"] ?? entryRecord["apiKey"];
		if (typeof bucketToken === "string" && bucketToken !== "") return bucketToken;
	}
	return "";
}
/** 空凭据：全部未配置时的初始值。 */
const EMPTY_SUBSCRIPTION_KEYS = {
	kimiApiKey: "",
	zaiApiKey: "",
	zaiCnApiKey: "",
	opencodeApiKey: "",
	minmaxApiKey: "",
	openrouterApiKey: "",
	anthropicApiKey: "",
	commandcodeApiKey: "",
	tencentCloudApi: "",
	volcArkCredential: "",
	zaiRegion: "global"
};
/** 订阅 provider id（llm-pi-ai 设置键）→ SubscriptionKeys 字段的映射。 */
const SUBSCRIPTION_KEY_SOURCES = [
	{
		provider: "kimi-coding",
		key: "kimiApiKey"
	},
	{
		provider: "zai-coding-cn",
		key: "zaiCnApiKey"
	},
	{
		provider: "zai-coding",
		key: "zaiApiKey"
	},
	{
		provider: "opencode",
		key: "opencodeApiKey"
	},
	{
		provider: "dsh-opencode-go",
		key: "opencodeApiKey"
	},
	{
		provider: "opencode-go",
		key: "opencodeApiKey"
	},
	{
		provider: "minimax",
		key: "minmaxApiKey"
	},
	{
		provider: "minimax-token-plan",
		key: "minmaxApiKey"
	},
	{
		provider: "minimax-token-plan-cn",
		key: "minmaxApiKey"
	},
	{
		provider: "minimax-cn",
		key: "minmaxApiKey"
	},
	{
		provider: "openrouter",
		key: "openrouterApiKey"
	},
	{
		provider: "commandcode",
		key: "commandcodeApiKey"
	},
	{
		provider: "tencent-token-plan",
		key: "tencentCloudApi"
	}
];
/**
* key 解析的可测核心（无文件 I/O）：先显式 `apiKeyEnv`（旧口径，优先），key 仍缺
* 时按约定 ref 名解析（新版宿主的存放形态，见 route-keys.ts）。`keyConfigured`
* 回报每条路由的 key 是否解析成功，供识别层作为第三配置信号（refResolved）。
* @param providers - llm-pi-ai 的 providers 视图。
* @param resolveRef - 凭据 seam：ref 名 → 非空 key 值；未配置/失败返回 undefined。
*/
async function resolveSubscriptionAccess(providers, resolveRef) {
	const keys = { ...EMPTY_SUBSCRIPTION_KEYS };
	const keyConfigured = /* @__PURE__ */ new Set();
	for (const { provider, key } of SUBSCRIPTION_KEY_SOURCES) {
		const env = providers[provider]?.apiKeyEnv;
		if (typeof env === "string" && env !== "") {
			const value = await resolveRef(env);
			if (value !== void 0) {
				keys[key] = value;
				keyConfigured.add(provider);
				continue;
			}
		}
		const hit = await firstResolvedRef(routeKeyRefCandidates(provider), resolveRef);
		if (hit !== void 0) {
			keys[key] = hit.value;
			keyConfigured.add(provider);
		}
	}
	return {
		keys,
		keyConfigured
	};
}
/** 订阅类 provider 的显示名（未命中的回退为 id 本身）。 */
const SUBSCRIPTION_DISPLAY_NAMES = {
	"kimi-coding": "Kimi For Coding",
	"zai-coding-cn": "Z.ai Coding Plan（国内）",
	"zai-coding": "Z.ai Coding Plan",
	"opencode": "OpenCode Plan",
	"opencode-go": "OpenCode Go",
	"dsh-opencode-go": "OpenCode Go",
	"qwen-token-plan": "通义 Token Plan",
	"qwen-token-plan-cn": "通义 Token Plan（国内）",
	"xiaomi-token-plan-ams": "小米 Token Plan（海外）",
	"xiaomi-token-plan-cn": "小米 Token Plan（国内）",
	"xiaomi-token-plan-sgp": "小米 Token Plan（新加坡）",
	"volcengine-token-plan": "火山引擎 Token Plan",
	"ark-token-plan": "火山方舟 Token Plan",
	"doubao-token-plan": "豆包 Token Plan",
	"ernie": "百度文心 Plan",
	"baidu": "百度文心 Plan",
	"wenxin": "百度文心 Plan",
	"minimax": "MiniMax Coding Plan",
	"minimax-token-plan": "MiniMax Token Plan",
	"minimax-token-plan-cn": "MiniMax Token Plan（国内）",
	"minimax-cn": "MiniMax Token Plan（国内）",
	"openrouter": "OpenRouter",
	"commandcode": "CommandCode",
	"tencent-token-plan": "腾讯云 Token Plan",
	"volcengine-agent-plan": "火山方舟 Agent Plan",
	"ark-agent-plan": "火山方舟 Agent Plan",
	"arkcli-agent-plan": "火山方舟 Agent Plan",
	"grok": "Grok（X Premium）"
};
/** 订阅类 provider id 判定：带 coding / agent-plan / token-plan 后缀，或已知订阅通道。 */
const SUBSCRIPTION_ID_RE = /* @__PURE__ */ new RegExp("(?:^|-)(?:coding|agent[-_]?plan|token[-_]?plan)(?:$|-|_)|^(?:opencode|opencode-go|kimi-coding|zai-coding|minimax|minimax-cn|minimax-token-plan|minimax-token-plan-cn|openrouter|grok|commandcode)", "i");
/** 是否是订阅类 provider id（如 kimi-coding、xiaomi-token-plan-cn）。 */
function isSubscriptionProviderId(providerId) {
	if (SUBSCRIPTION_ID_RE.test(providerId)) return true;
	return SUBSCRIPTION_DISPLAY_NAMES[providerId] !== void 0;
}
/** 适配器注册表：provider id → 收集器（displayName 同步映射）。 */
const SUBSCRIPTION_ADAPTERS = {
	"kimi-coding": { collect: collectKimi },
	"zai-coding-cn": { collect: collectZai },
	"zai-coding": { collect: collectZai },
	"opencode": { collect: collectOpenCodeGo },
	"opencode-go": { collect: collectOpenCodeGo },
	"dsh-opencode-go": { collect: collectOpenCodeGo },
	"minimax": { collect: collectMiniMax },
	"minimax-cn": { collect: collectMiniMax },
	"minimax-token-plan": { collect: collectMiniMax },
	"minimax-token-plan-cn": { collect: collectMiniMax },
	"openrouter": { collect: collectOpenRouter },
	"anthropic": { collect: collectAnthropic },
	"commandcode": { collect: collectCommandCode },
	"tencent-token-plan": { collect: collectTencentTokenPlan },
	"volcengine-agent-plan": { collect: collectArkAgentPlan },
	"ark-agent-plan": { collect: collectArkAgentPlan },
	"arkcli-agent-plan": { collect: collectArkAgentPlan }
};
/** 有额度适配器的 provider id 集合（识别用）。 */
const ADAPTER_PROVIDER_IDS = new Set(Object.keys(SUBSCRIPTION_ADAPTERS));
/**
* 从 llm-pi-ai 设置里识别订阅套餐：带订阅类 id 且任一配置信号成立的 provider
* （显式 apiKeyEnv / models 已配置 / 约定 ref 解析出了 key）。
* @param providers - the `providers` map of the llm-pi-ai settings namespace.
* @returns identified plans in configuration order.
*/
function identifySubscriptionPlans(providers) {
	const out = [];
	for (const [id, config] of Object.entries(providers ?? {})) {
		if (!(typeof config?.apiKeyEnv === "string" && config.apiKeyEnv !== "" || config?.hasModels === true || config?.refResolved === true)) continue;
		if (!isSubscriptionProviderId(id)) continue;
		out.push({
			provider: id,
			displayName: SUBSCRIPTION_DISPLAY_NAMES[id] ?? id,
			adapter: ADAPTER_PROVIDER_IDS.has(id),
			...id === "zai-coding-cn" ? { region: "bigmodel-cn" } : {},
			...id === "zai-coding" ? { region: "global" } : {}
		});
	}
	return out;
}
const DEFAULT_TIMEOUT_MS = 15e3;
/** Number, or null when the value is not a finite number (nor numeric string). */
function numberOrNull$1(value) {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return null;
}
/** Clamp a percentage to 0–100. */
function clampPercent$1(value) {
	return value === null ? null : Math.max(0, Math.min(100, value));
}
/** Round to one decimal. */
function round1$1(value) {
	return Math.round(value * 10) / 10;
}
/** Number → ISO string. Real epoch-seconds are far below 1e11 (~year 5138), while
*  epoch-ms for any 1973+ instant is >= 1e11 — so treat < 1e11 as seconds. */
function toIso(value) {
	if (value === null || value === void 0 || value === "") return null;
	if (typeof value === "number" && Number.isFinite(value)) {
		const date = new Date(value < 1e11 ? value * 1e3 : value);
		return Number.isNaN(date.getTime()) ? null : date.toISOString();
	}
	const date = new Date(String(value));
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
/** Map a fetch error to a stable status. */
function statusOf$1(error) {
	if (error instanceof Error) {
		if (error.code === "unauthorized") return "unauthorized";
		if (error.name === "TimeoutError" || error.name === "AbortError") return "unavailable";
		const status = error.httpStatus;
		if (status === 401 || status === 403) return "unauthorized";
		if (status === 429) return "rate-limited";
		if (status === 404) return "unavailable";
	}
	return "unavailable";
}
/** One JSON fetch with a timeout, mapping HTTP failures to typed errors.
*  可重试错误（网络 / 5xx / 429）用指数退避重试一次；401/403/404 不重试。 */
async function requestJson(url, init, timeoutMs) {
	const doFetch = async () => {
		const response = await fetch(url, {
			...init,
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (!response.ok) {
			const error = /* @__PURE__ */ new Error(`HTTP ${String(response.status)}`);
			error.httpStatus = response.status;
			throw error;
		}
		return await response.json();
	};
	return await withRetry(doFetch, {
		retries: 1,
		baseDelayMs: 250,
		maxDelayMs: 2e3
	});
}
/**
* 订阅端点挂在服务 origin 下（/coding、/zen、/api、/alpha 前缀），而用户在
* chat 路由上配置的 baseUrl 通常带路径前缀（如 CommandCode 网关的
* `https://api.commandcode.ai/provider/v1`，issue #75）——整段拼接会把 chat
* 前缀带进订阅端点导致 404。只取 origin；未配置回退官方默认，非法值同样
* 回退（订阅查询走「未读出」兜底而非抛错）。
*/
function subscriptionOrigin(configBaseUrl, fallback) {
	if (configBaseUrl === void 0 || configBaseUrl.trim() === "") return fallback;
	try {
		return new URL(configBaseUrl).origin;
	} catch {
		return fallback;
	}
}
/** Parse one Kimi limit window entry. */
function kimiWindow(value, kind) {
	if (value === null || typeof value !== "object") return null;
	const record = value;
	const limit = numberOrNull$1(record.limit ?? record.total);
	const remaining = numberOrNull$1(record.remaining);
	if (remaining === null && limit === null && numberOrNull$1(record.percentage ?? record.usedPercent ?? record.used_percent) === null) return null;
	const hasLimit = limit !== null && limit > 0;
	let usedPercent;
	if (hasLimit) usedPercent = round1$1(clampPercent$1((limit - (remaining ?? 0)) / limit * 100) ?? 0);
	else {
		const percent = numberOrNull$1(record.percentage ?? record.usedPercent ?? record.used_percent);
		usedPercent = percent !== null ? round1$1(clampPercent$1(percent) ?? 0) : remaining === null || remaining <= 0 ? 100 : 0;
	}
	const resetsAt = toIso(record.resetTime ?? record.reset_time ?? record.resetsAt);
	return {
		kind,
		usedPercent,
		remainingPercent: round1$1(100 - usedPercent),
		...remaining !== null ? { remaining } : {},
		...resetsAt === null ? {} : { resetsAt }
	};
}
/** Parse a Kimi `/coding/v1/usages` body. */
function parseKimi(body) {
	const record = body?.data ?? body ?? {};
	const session = (Array.isArray(record.limits) ? record.limits : []).map((entry) => kimiWindow(entry?.detail ?? entry, "session")).find((hit) => hit !== null) ?? null;
	const weekly = kimiWindow(record.usage, "weekly");
	const plan = typeof record.plan === "string" ? record.plan : typeof record.planName === "string" ? record.planName : void 0;
	return {
		...plan !== void 0 && plan !== "" ? { plan } : {},
		windows: [session, weekly].filter((hit) => hit !== null)
	};
}
/** Collect the Kimi For Coding quota. */
async function collectKimi(keys, config, timeoutMs) {
	const apiKey = keys.kimiApiKey.trim();
	const base = subscriptionOrigin(config.baseUrl, "https://api.kimi.com");
	if (apiKey === "") return {
		provider: config.provider,
		displayName: "Kimi For Coding",
		status: "not-configured",
		windows: []
	};
	try {
		const parsed = parseKimi(await requestJson(`${base}/coding/v1/usages`, { headers: {
			authorization: `Bearer ${apiKey}`,
			accept: "application/json"
		} }, timeoutMs));
		return {
			provider: config.provider,
			displayName: "Kimi For Coding",
			...parsed.plan !== void 0 ? { plan: parsed.plan } : {},
			status: parsed.windows.length > 0 ? "ok" : "invalid-response",
			windows: parsed.windows
		};
	} catch (error) {
		return {
			provider: config.provider,
			displayName: "Kimi For Coding",
			status: statusOf$1(error),
			windows: []
		};
	}
}
/** Window length in minutes for a Z.ai limit row; null when unknown. */
function zaiWindowMinutes(limit) {
	const unit = numberOrNull$1(limit.unit);
	const number = numberOrNull$1(limit.number);
	if (unit === null || number === null || number <= 0) return null;
	if (unit === 5) return number;
	if (unit === 3) return number * 60;
	if (unit === 1) return number * 24 * 60;
	if (unit === 6) return number * 7 * 24 * 60;
	return null;
}
/** Used percent for a Z.ai limit row. */
function zaiUsedPercent(limit) {
	const total = numberOrNull$1(limit.usage);
	const remaining = numberOrNull$1(limit.remaining);
	const current = numberOrNull$1(limit.currentValue ?? limit.current_value);
	if (total !== null && total > 0) {
		const used = remaining === null ? current : current === null ? total - remaining : Math.max(total - remaining, current);
		if (used !== null) return clampPercent$1(Math.max(0, Math.min(total, used)) / total * 100);
	}
	return clampPercent$1(numberOrNull$1(limit.percentage ?? limit.usedPercent ?? limit.used_percent));
}
/** One Z.ai quota window row. */
function zaiWindow(limit, kind, fallbackReset = null) {
	const usedPercent = zaiUsedPercent(limit);
	if (usedPercent === null) return null;
	const resetsAt = toIso(limit.nextResetTime ?? limit.next_reset_time) ?? fallbackReset;
	return {
		kind,
		usedPercent: round1$1(usedPercent),
		remainingPercent: round1$1(100 - usedPercent),
		...resetsAt === null ? {} : { resetsAt }
	};
}
/** Parse Z.ai quota + subscription bodies into windows. */
function parseZai(quotaBody, subscriptionBody) {
	const quota = quotaBody ?? {};
	const limits = Array.isArray(quota.data?.limits) ? quota.data.limits : [];
	const tokenLimits = limits.filter((entry) => {
		const record = entry;
		const type = String(record.type ?? record.limit_type ?? "").toUpperCase();
		return (type === "TOKENS_LIMIT" || type === "CREDIT_LIMIT") && zaiUsedPercent(record) !== null;
	}).sort((a, b) => (zaiWindowMinutes(a) ?? Number.MAX_SAFE_INTEGER) - (zaiWindowMinutes(b) ?? Number.MAX_SAFE_INTEGER));
	const timeLimit = limits.find((entry) => {
		const record = entry;
		return String(record.type ?? record.limit_type ?? "").toUpperCase() === "TIME_LIMIT" && zaiUsedPercent(record) !== null;
	});
	const first = tokenLimits[0];
	const session = tokenLimits.length >= 2 ? first : first !== void 0 && zaiWindowMinutes(first) !== null && (zaiWindowMinutes(first) ?? 0) <= 360 ? first : void 0;
	const weekly = tokenLimits.length >= 2 ? tokenLimits[tokenLimits.length - 1] : session === void 0 ? first : void 0;
	const subscriptionRow = subscriptionBody?.data;
	const renewAt = toIso(Array.isArray(subscriptionRow) ? subscriptionRow[0]?.next_renew_time ?? subscriptionRow[0]?.nextRenewTime : void 0);
	const row = Array.isArray(subscriptionRow) ? subscriptionRow[0] : void 0;
	let plan = "GLM Coding Plan";
	for (const source of [row, quota.data]) {
		if (source === null || typeof source !== "object") continue;
		const record = source;
		for (const key of [
			"product_name",
			"productName",
			"plan_name",
			"planName",
			"package_name",
			"packageName",
			"level"
		]) {
			const value = record[key];
			if (typeof value === "string" && value.trim() !== "") {
				plan = value.trim();
				break;
			}
		}
		if (plan !== "GLM Coding Plan") break;
	}
	return {
		plan,
		windows: [
			session === void 0 ? null : zaiWindow(session, "session"),
			weekly === void 0 ? null : zaiWindow(weekly, "weekly"),
			timeLimit === void 0 ? null : zaiWindow(timeLimit, "billing", renewAt)
		].filter((hit) => hit !== null)
	};
}
/**
* Z.ai 用 HTTP 200 包裹业务错误（实测假 key 回 `{"code":401,"msg":...,"success":false}`），
* 只看 HTTP 层会把鉴权失败误报成 invalid-response。这里识别信封错误并归类；
* 非 success=false 的信封（含缺字段的旧形态）交回常规解析。
*/
function zaiEnvelopeStatus(body) {
	if (body === null || typeof body !== "object") return void 0;
	const record = body;
	if (record["success"] !== false) return void 0;
	const code = numberOrNull$1(record["code"]);
	if (code === 401 || code === 403) return "unauthorized";
	if (code === 429) return "rate-limited";
}
/** Collect the Z.ai Coding Plan quota. */
async function collectZai(keys, config, timeoutMs) {
	const region = config.region ?? keys.zaiRegion ?? "global";
	const apiKey = (region === "bigmodel-cn" ? keys.zaiCnApiKey : keys.zaiApiKey).trim();
	const host = region === "bigmodel-cn" ? "https://open.bigmodel.cn" : "https://api.z.ai";
	const displayName = region === "bigmodel-cn" ? "Z.ai Coding Plan（国内）" : "Z.ai Coding Plan";
	if (apiKey === "") return {
		provider: config.provider,
		displayName,
		status: "not-configured",
		windows: []
	};
	try {
		const init = { headers: {
			authorization: apiKey,
			accept: "application/json"
		} };
		const quota = await requestJson(`${host}/api/monitor/usage/quota/limit`, init, timeoutMs);
		const envelope = zaiEnvelopeStatus(quota);
		if (envelope !== void 0) return {
			provider: config.provider,
			displayName,
			status: envelope,
			windows: []
		};
		let subscription = null;
		try {
			subscription = await requestJson(`${host}/api/biz/subscription/list`, init, timeoutMs);
			if (zaiEnvelopeStatus(subscription) !== void 0) subscription = null;
		} catch {
			swallowed("zai-plan-metadata-missing");
		}
		const parsed = parseZai(quota, subscription);
		return {
			provider: config.provider,
			displayName,
			plan: parsed.plan,
			status: parsed.windows.length > 0 ? "ok" : "invalid-response",
			windows: parsed.windows
		};
	} catch (error) {
		return {
			provider: config.provider,
			displayName,
			status: statusOf$1(error),
			windows: []
		};
	}
}
/** Parse one OpenCode Go window object. */
function goWindow(value, kind) {
	if (value === null || typeof value !== "object") return null;
	const record = value;
	const ratioSource = record.usagePercent ?? record.usedPercent ?? record.percentUsed ?? record.percentage;
	const fromRatioField = ratioSource !== void 0 && ratioSource !== null;
	let usedPercent = clampPercent$1(numberOrNull$1(fromRatioField ? ratioSource : record.percent));
	if (usedPercent === null) {
		const used = numberOrNull$1(record.used ?? record.consumed);
		const limit = numberOrNull$1(record.limit ?? record.total ?? record.quota);
		if (used !== null && limit !== null && limit > 0) usedPercent = clampPercent$1(used / limit * 100);
	}
	if (usedPercent === null) return null;
	if (fromRatioField && usedPercent <= 1 && usedPercent >= 0) usedPercent *= 100;
	const resetSeconds = numberOrNull$1(record.resetInSec ?? record.resetInSeconds ?? record.resetSeconds);
	const resetsAt = resetSeconds === null ? toIso(record.resetAt ?? record.resetsAt ?? record.nextReset) : new Date(Date.now() + Math.max(0, resetSeconds) * 1e3).toISOString();
	return {
		kind,
		usedPercent: round1$1(clampPercent$1(usedPercent) ?? 0),
		remainingPercent: round1$1(100 - (clampPercent$1(usedPercent) ?? 0)),
		...resetsAt === null ? {} : { resetsAt }
	};
}
/** Parse the OpenCode Go Bearer endpoint body. */
function parseOpenCodeGoApi(body) {
	const usage = body?.usage ?? body;
	if (usage === null || typeof usage !== "object") return [];
	const record = usage;
	return [
		goWindow(record.rolling, "session"),
		goWindow(record.weekly, "weekly"),
		goWindow(record.monthly, "monthly")
	].filter((hit) => hit !== null);
}
/** Collect the OpenCode Go quota. */
async function collectOpenCodeGo(keys, config, timeoutMs) {
	const apiKey = keys.opencodeApiKey.trim();
	const base = subscriptionOrigin(config.baseUrl, "https://opencode.ai");
	if (apiKey === "") return {
		provider: config.provider,
		displayName: "OpenCode Go",
		status: "not-configured",
		windows: [],
		hint: "未配置 key；可在 llm-pi-ai 里给 opencode(opencode-go) 配 apiKeyEnv，或让本机 OpenCode 凭据（~/.local/share/opencode/auth.json）可用"
	};
	try {
		const windows = parseOpenCodeGoApi(await requestJson(`${base}/zen/go/v1/usage`, { headers: {
			authorization: `Bearer ${apiKey}`,
			accept: "application/json"
		} }, timeoutMs));
		return {
			provider: config.provider,
			displayName: "OpenCode Go",
			status: windows.length > 0 ? "ok" : "invalid-response",
			windows
		};
	} catch (error) {
		return {
			provider: config.provider,
			displayName: "OpenCode Go",
			status: statusOf$1(error),
			windows: []
		};
	}
}
/**
* 单条 MiniMax 记录抽一个窗口。`remaining_percent` 是剩余%;已用% = 100 - 剩余。
* `status === 3` 表示不限量档,跳过该窗。导出供测试:纯函数。
* @param record - 一条 model_remains 记录。
* @param kind - 窗口类型(session=5h 滚动 / weekly=7d)。
* @param remainPctKey - 剩余百分比字段。
* @param statusKey - 限量状态字段(3=不限量)。
* @param resetKey - 重置时刻字段(epoch 秒/毫秒/ISO)。
*/
function minmaxWindow(record, kind, remainPctKey, statusKey, resetKey) {
	if (record === void 0) return null;
	if (Number(record[statusKey]) === 3) return null;
	const remain = numberOrNull$1(record[remainPctKey]);
	if (remain === null) return null;
	const usedPercent = round1$1(clampPercent$1(100 - (remain <= 1 ? remain * 100 : remain)) ?? 0);
	const resetsAt = toIso(record[resetKey]);
	return {
		kind,
		usedPercent,
		remainingPercent: round1$1(100 - usedPercent),
		...resetsAt === null ? {} : { resetsAt }
	};
}
/**
* 解析 MiniMax Token Plan `/v1/token_plan/remains` 响应。取 general(或 MiniMax-M*)
* 一行抽出 5h/7d 窗口(total_count 常为 0,以 remaining_percent 为准),不按模型拆条。
* 导出供测试:纯函数。
* @param body - 接口响应 JSON。
* @returns 窗口列表;无可用窗口时为空数组。
*/
function parseMiniMaxRemains(body) {
	const doc = body ?? {};
	const payload = doc.data ?? doc;
	const rows = Array.isArray(payload.model_remains) ? payload.model_remains : Array.isArray(doc.model_remains) ? doc.model_remains : [];
	if (rows.length === 0) return [];
	const record = rows.find((row) => {
		const name = String(row.model_name ?? "").toLowerCase();
		return name === "general" || /^minimax-m/i.test(name);
	}) ?? rows[0] ?? void 0;
	return [minmaxWindow(record, "session", "current_interval_remaining_percent", "current_interval_status", "end_time"), minmaxWindow(record, "weekly", "current_weekly_remaining_percent", "current_weekly_status", "weekly_end_time")].filter((hit) => hit !== null);
}
/**
* Resolve the MiniMax API host based on the configured provider id.
*
* 国内开发者走 MiniMax（`api.minimaxi.com`），海外走 MiniMax（`minimaxi.com`）。
* User-explicit `config.baseUrl` wins by origin when set, so deployments in
* either region can still override the auto-pick (e.g. proxies / staging);
* chat path prefixes (e.g. `/v1`) are dropped — `miniMaxEndpoint` re-adds the
* version segment itself.
*/
function resolveMiniMaxBaseUrl(config) {
	const fallback = config.provider === "minimax-cn" || config.provider === "minimax-token-plan-cn" ? "https://api.minimaxi.com" : "https://www.minimaxi.com";
	return subscriptionOrigin(config.baseUrl, fallback);
}
/** Display name for a MiniMax quota row, aligned with the display-name map. */
function minmaxDisplayName(provider) {
	return SUBSCRIPTION_DISPLAY_NAMES[provider] ?? "MiniMax Coding Plan";
}
/** MiniMax Token Plan / Coding Plan 的 key 判别：普通按量 API key 以 `sk-` 开头，
*  Token Plan（订阅套餐）key 以 `sk-cp-` 开头。据此区分一个 key 是订阅还是按量，
*  供查询失败时给出「key 类型 / region」定向提示，避免把按量 key 误当 token-plan
*  查询后只剩一句笼统的「响应异常」；也是聚合层订阅豁免的判定依据（同一路由 id
*  按量/套餐两用，豁免只能按 key）。 */
function isMiniMaxTokenPlanKey(apiKey) {
	return apiKey.startsWith("sk-cp-");
}
/** MiniMax 系路由 id（官方目录 minimax / minimax-cn 与本插件早期命名 minimax-token-plan[-cn]）。 */
function isMiniMaxProviderId(providerId) {
	return /^minimax(?:-cn|-token-plan|-token-plan-cn)?$/i.test(providerId);
}
/**
* 逐路由判定 MiniMax 系路由是否 Coding Plan：按该路由自己的 key（显式 apiKeyEnv
* 优先，缺省按路由约定 ref）解析后看 `sk-cp-` 前缀。同一路由 id（如官方目录的
* minimax-cn）按量用户与套餐用户两用，订阅豁免不能按路由 id 一刀切——此前聚合
* 层默认集合干脆不含 minimax，套餐用户的用量被无条件按量计费。解析不出 key
* 的路由判为 false（保守：不豁免）。导出供测试：无文件 I/O。
* @param providers - llm-pi-ai providers 视图。
* @param resolveRef - 凭据 seam：ref 名 → 非空 key 值。
* @returns MiniMax 系路由 id → 是否 Coding Plan。
*/
async function classifyMiniMaxPlanRoutes(providers, resolveRef) {
	const out = /* @__PURE__ */ new Map();
	for (const [route, view] of Object.entries(providers)) {
		if (!isMiniMaxProviderId(route)) continue;
		const hit = await firstResolvedRef([...typeof view?.apiKeyEnv === "string" && view.apiKeyEnv !== "" ? [view.apiKeyEnv] : [], ...routeKeyRefCandidates(route)], resolveRef);
		out.set(route, hit !== void 0 && isMiniMaxTokenPlanKey(hit.value));
	}
	return out;
}
/** 构造 MiniMax Token Plan 查询端点：避免 base 已含 `/v1` 时拼出 `/v1/v1/...`。 */
function miniMaxEndpoint(base) {
	const trimmed = base.replace(/\/+$/, "");
	return trimmed.endsWith("/v1") ? `${trimmed}/token_plan/remains` : `${trimmed}/v1/token_plan/remains`;
}
/** Collect the MiniMax Token Plan quota (CN + INTL). */
async function collectMiniMax(keys, config, timeoutMs) {
	const apiKey = keys.minmaxApiKey.trim();
	const base = resolveMiniMaxBaseUrl(config);
	const displayName = minmaxDisplayName(config.provider);
	if (apiKey === "") return {
		provider: config.provider,
		displayName,
		status: "not-configured",
		windows: []
	};
	const tokenPlanKey = isMiniMaxTokenPlanKey(apiKey);
	try {
		const windows = parseMiniMaxRemains(await requestJson(miniMaxEndpoint(base), { headers: {
			authorization: `Bearer ${apiKey}`,
			accept: "application/json"
		} }, timeoutMs));
		if (windows.length > 0) return {
			provider: config.provider,
			displayName,
			status: "ok",
			windows,
			...tokenPlanKey ? {} : { hint: "此 key 未以 sk-cp- 开头（可能为按量 API）；但 Token Plan 接口返回了额度，故按 Token Plan 展示" }
		};
		return {
			provider: config.provider,
			displayName,
			status: "invalid-response",
			windows,
			hint: tokenPlanKey ? "Token Plan key 未返回额度：可能是 region 不匹配，请在 provider 的 baseURL 指向国内 api.minimaxi.com 或国际 api.minimax.io" : "此 key 未以 sk-cp- 开头，可能为按量 API 而非 Token Plan；如需订阅额度请用 sk-cp- 开头的 Token Plan key"
		};
	} catch (error) {
		return {
			provider: config.provider,
			displayName,
			status: statusOf$1(error),
			windows: []
		};
	}
}
/**
* 解析 OpenRouter `/api/v1/credits` 响应:已用% = total_usage / total_credits。
* 导出供测试:纯函数。
* @param body - 接口响应 JSON。
* @returns 窗口列表;无有效额度时为 []。
*/
function parseOpenRouterCredits(body) {
	const doc = body ?? {};
	const data = doc.data ?? doc;
	const total = numberOrNull$1(data.total_credits ?? data.credits);
	const used = numberOrNull$1(data.total_usage ?? data.usage);
	if (total === null || total <= 0 || used === null) return [];
	const usedPercent = round1$1(clampPercent$1(used / total * 100) ?? 0);
	const resetsAt = toIso(data.resets_at ?? data.next_reset_time);
	return [{
		kind: "billing",
		usedPercent,
		remainingPercent: round1$1(100 - usedPercent),
		...resetsAt === null ? {} : { resetsAt }
	}];
}
/** Collect the OpenRouter prepaid credits usage. */
async function collectOpenRouter(keys, config, timeoutMs) {
	const apiKey = keys.openrouterApiKey.trim();
	const base = subscriptionOrigin(config.baseUrl, "https://openrouter.ai");
	if (apiKey === "") return {
		provider: config.provider,
		displayName: "OpenRouter",
		status: "not-configured",
		windows: [],
		hint: "未配置 key；OpenRouter 的额度接口只认 Management Key，用推理 key 会 401"
	};
	try {
		const windows = parseOpenRouterCredits(await requestJson(`${base}/api/v1/credits`, { headers: {
			authorization: `Bearer ${apiKey}`,
			accept: "application/json"
		} }, timeoutMs));
		return {
			provider: config.provider,
			displayName: "OpenRouter",
			status: windows.length > 0 ? "ok" : "invalid-response",
			windows
		};
	} catch (error) {
		const status = statusOf$1(error);
		return {
			provider: config.provider,
			displayName: "OpenRouter",
			status,
			windows: [],
			...status === "unauthorized" ? { hint: "OpenRouter 额度接口只认 Management Key；你配的 key 返回了 401，请换成管理密钥（在 openrouter.ai/settings/keys 创建）" } : {}
		};
	}
}
/** Parse one Anthropic usage window (`utilization` is already 0–100). */
function anthropicWindow(value, kind) {
	if (value === null || typeof value !== "object") return null;
	const record = value;
	const utilization = numberOrNull$1(record.utilization ?? record.used_percentage);
	if (utilization === null) return null;
	const usedPercent = round1$1(clampPercent$1(utilization) ?? 0);
	const resetsAt = toIso(record.resets_at ?? record.reset_at);
	return {
		kind,
		usedPercent,
		remainingPercent: round1$1(100 - usedPercent),
		...resetsAt === null ? {} : { resetsAt }
	};
}
/**
* 解析 Anthropic OAuth 用量响应（GET https://api.anthropic.com/api/oauth/usage）。
* 形如 `{ five_hour: { utilization, resets_at }, seven_day: {...}, seven_day_sonnet: {...} }`：
* `utilization` 为 0–100 百分数，`resets_at` 为 unix 秒。子配额窗口
* （`seven_day_sonnet` / `five_hour_opus` 等单模型系列限额）只描述一个模型分支，
* 与主窗口量纲相同但口径更窄，整体丢弃，避免面板百分比被分支配额覆盖。
* 导出供测试：纯函数。
* @param body - 接口响应 JSON。
* @returns 窗口列表（5 小时 → session、7 天 → weekly）；无可用窗口时为 []。
*/
function parseAnthropicUsage(body) {
	const doc = body ?? {};
	return [anthropicWindow(doc.five_hour, "session"), anthropicWindow(doc.seven_day, "weekly")].filter((hit) => hit !== null);
}
/** Collect the Claude Pro/Max subscription usage via the OAuth usage endpoint. */
async function collectAnthropic(keys, config, timeoutMs) {
	const token = keys.anthropicApiKey.trim();
	const base = subscriptionOrigin(config.baseUrl, "https://api.anthropic.com");
	const displayName = "Claude (Anthropic)";
	if (token === "") return {
		provider: config.provider,
		displayName,
		status: "not-configured",
		windows: [],
		hint: "需 Claude Code 登录态（~/.claude/.credentials.json 自动读取）或 OAuth token；普通 sk-ant- 按量 API key 查不了订阅用量"
	};
	try {
		const windows = parseAnthropicUsage(await requestJson(`${base}/api/oauth/usage`, { headers: {
			authorization: `Bearer ${token}`,
			accept: "application/json"
		} }, timeoutMs));
		return {
			provider: config.provider,
			displayName,
			status: windows.length > 0 ? "ok" : "invalid-response",
			windows
		};
	} catch (error) {
		return {
			provider: config.provider,
			displayName,
			status: statusOf$1(error),
			windows: []
		};
	}
}
/** Parse one CommandCode window row (`used/cap`, `resetAt` is epoch ms). */
function commandcodeWindow(value, kind) {
	if (value === null || typeof value !== "object") return null;
	const record = value;
	const used = numberOrNull$1(record.used);
	const cap = numberOrNull$1(record.cap ?? record.limit ?? record.total);
	if (used === null || cap === null || cap <= 0 || used < 0) return null;
	const usedPercent = round1$1(clampPercent$1(used / cap * 100) ?? 0);
	const resetsAt = toIso(record.resetAt ?? record.reset_at ?? record.resetsAt);
	return {
		kind,
		usedPercent,
		remainingPercent: round1$1(100 - usedPercent),
		...resetsAt === null ? {} : { resetsAt }
	};
}
/**
* 解析 CommandCode（commandcode.ai）额度响应
* （GET https://api.commandcode.ai/alpha/billing/credits）。形如
* `{ windowLimits: { fiveHour: { used, cap, resetAt }, weekly: {...} }, credits: { monthlyCredits } }`：
* 窗口按 used/cap 算已用%（resetAt 为 epoch 毫秒）；monthlyCredits 是月度
* Credits 余额池（1 credit ≈ $1 用量），无总量字段、算不出百分比，不产出窗口。
* 导出供测试：纯函数。
* @param body - 接口响应 JSON。
* @returns 窗口列表（5 小时 → session、周 → weekly）；无可用窗口时为 []。
*/
function parseCommandCodeCredits(body) {
	const limits = (body ?? {}).windowLimits;
	if (limits === null || typeof limits !== "object" || Array.isArray(limits)) return [];
	const record = limits;
	return [commandcodeWindow(record.fiveHour ?? record.five_hour, "session"), commandcodeWindow(record.weekly ?? record.week, "weekly")].filter((hit) => hit !== null);
}
/** Collect the CommandCode quota (5h/weekly windows + monthly credits). */
async function collectCommandCode(keys, config, timeoutMs) {
	const apiKey = keys.commandcodeApiKey.trim();
	const base = subscriptionOrigin(config.baseUrl, "https://api.commandcode.ai");
	const displayName = SUBSCRIPTION_DISPLAY_NAMES["commandcode"] ?? "CommandCode";
	if (apiKey === "") return {
		provider: config.provider,
		displayName,
		status: "not-configured",
		windows: [],
		hint: "需 commandcode.ai 的 API key（user_ 前缀）；可在 llm-pi-ai 给 commandcode 路由配 apiKeyEnv"
	};
	try {
		const windows = parseCommandCodeCredits(await requestJson(`${base}/alpha/billing/credits`, { headers: {
			authorization: `Bearer ${apiKey}`,
			accept: "application/json"
		} }, timeoutMs));
		return {
			provider: config.provider,
			displayName,
			status: windows.length > 0 ? "ok" : "invalid-response",
			windows
		};
	} catch (error) {
		return {
			provider: config.provider,
			displayName,
			status: statusOf$1(error),
			windows: []
		};
	}
}
/**
* 腾讯云 Token Plan（TokenHub 管控面）订阅额度。凭据是云 API 密钥对
* `<SecretId>:<SecretKey>`（与余额面板同源、同格式），链路与 balance.ts 的
* TokenHub 查询一致：DescribeTokenPlanList 取 TeamId → DescribeTokenPlan 读
* 主额度包。管控面字段名未完全稳定：剩余与总额度都能取到才产出百分比窗口，
* 只有剩余值时窗口留空（绝不猜总额度），plan 名照常展示。
*/
async function collectTencentTokenPlan(keys, _config, _timeoutMs) {
	const provider = "tencent-token-plan";
	const displayName = SUBSCRIPTION_DISPLAY_NAMES[provider] ?? provider;
	const hint = "凭据需为腾讯云云 API 密钥对（SecretId:SecretKey，控制台访问管理获取），非 TokenHub 推理 key";
	const quota = (partial) => ({
		provider,
		displayName,
		windows: [],
		hint,
		...partial
	});
	if (keys.tencentCloudApi === "") return quota({ status: "not-configured" });
	const credential = parseTencentCredential(keys.tencentCloudApi);
	if (credential === void 0) return quota({ status: "unauthorized" });
	try {
		const teamId = firstEnabledTeamId(await callTokenHub(credential.secretId, credential.secretKey, "DescribeTokenPlanList", {}));
		if (teamId === void 0) return quota({ status: "invalid-response" });
		const detail = await callTokenHub(credential.secretId, credential.secretKey, "DescribeTokenPlan", { TeamId: teamId });
		const remaining = pickRemainingQuota(detail.PackageInfo) ?? pickRemainingQuota(detail);
		const total = pickTotalQuota(detail.PackageInfo) ?? pickTotalQuota(detail);
		const plan = typeof detail.Name === "string" ? detail.Name : void 0;
		return quota({
			status: "ok",
			windows: remaining !== void 0 && total !== void 0 && total > 0 ? [{
				kind: "monthly",
				usedPercent: round1$1(clampPercent$1((1 - remaining / total) * 100) ?? 0),
				remainingPercent: round1$1(clampPercent$1(remaining / total * 100) ?? 0),
				remaining
			}] : [],
			...plan !== void 0 ? { plan } : {}
		});
	} catch (error) {
		return quota({ status: statusOf$1(error) });
	}
}
/** 火山方舟 Agent Plan 额度查询（OpenAPI `GetAFPUsage`）的接口版本。 */
const ARK_AFP_USAGE_VERSION = "2024-01-01";
/** GetAFPUsage 的窗口字段 → 订阅窗口种类（按「最新窗口在前」的展示顺序）。 */
const ARK_AFP_WINDOWS = [
	["afpfivehour", "session"],
	["afpdaily", "daily"],
	["afpweekly", "weekly"],
	["afpmonthly", "billing"]
];
/** 对象的键统一小写后的视图（上游字段名大小写漂移时不至于整卡落空）。 */
function lowerKeys(value) {
	const out = {};
	if (value === null || typeof value !== "object") return out;
	for (const [key, entry] of Object.entries(value)) out[key.toLowerCase()] = entry;
	return out;
}
/** 单个 AFP 窗口 → 订阅窗口：总额度取不到或不大于 0 时跳过（算不出百分比就不猜）。 */
function arkAfpWindow(value, kind) {
	if (value === null || typeof value !== "object") return null;
	const row = lowerKeys(value);
	const quota = numberOrNull$1(row["quota"]);
	const used = numberOrNull$1(row["used"]);
	if (quota === null || quota <= 0 || used === null || used < 0) return null;
	const usedPercent = round1$1(clampPercent$1(used / quota * 100) ?? 0);
	const resetMs = numberOrNull$1(row["resettime"]);
	const resetsAt = resetMs === null ? toIso(row["resettime"]) : toIso(resetMs);
	return {
		kind,
		usedPercent,
		remainingPercent: round1$1(100 - usedPercent),
		...resetsAt === null ? {} : { resetsAt },
		remaining: Math.round(Math.max(0, quota - used) * 1e6) / 1e6
	};
}
/**
* 解析方舟 `GetAFPUsage` 的 `Result`（形状取自官方文档，并与 issue #165 报告者
* 的真实响应逐字段对过）：`PlanType` + 四个窗口 `AFPFiveHour` / `AFPDaily` /
* `AFPWeekly` / `AFPMonthly`，每窗口 `Quota` / `Used`（数字，单位 AFP）/ `ResetTime`
* （毫秒）。字段名按官方是 PascalCase，这里按小写比对——上游改大小写不至于整卡落空；
* 数值同时接受数字与数字字符串（文档写的是字符串，实测是数字）。导出供测试：纯函数。
* @param result - 响应 JSON 的 `Result` 对象。
* @returns 套餐档位（有则带）与窗口列表（最新窗口在前）。
*/
function parseArkAfpUsage(result) {
	if (result === null || typeof result !== "object") return { windows: [] };
	const lower = lowerKeys(result);
	const planType = lower["plantype"];
	const plan = typeof planType === "string" && planType.trim() !== "" ? planType.trim() : void 0;
	return {
		windows: ARK_AFP_WINDOWS.flatMap(([field, kind]) => {
			const window = arkAfpWindow(lower[field], kind);
			return window === null ? [] : [window];
		}),
		...plan !== void 0 ? { plan } : {}
	};
}
/**
* 火山方舟 Agent Plan 订阅额度（issue #165）：OpenAPI `GetAFPUsage`，返回 5 小时 /
* 日 / 周 / 月四个 AFP 窗口。该接口**仅支持 Access Key 鉴权**，推理 API Key 不能
* 用，所以凭据不走路由 key，而是插件配置 `volcArkCredentialRef` 指向的引用
* （`<AK>:<SK>`，STS 临时凭据再加 `:<SessionToken>`）。**未配置不发任何请求**，
* 行显示「未配置」与配置方法。只适用于个人版 Agent Plan：企业席位走
* `GetSeatAFPUsage`、旧版 Token Plan 官方未说明适用性，都不在本适配器范围
*（对应的 token-plan 路由 id 不注册适配器，继续显示「额度接口未接入」）。
*/
async function collectArkAgentPlan(keys, config, timeoutMs) {
	const provider = config.provider;
	const displayName = SUBSCRIPTION_DISPLAY_NAMES[provider] ?? provider;
	const hint = "凭据需为火山引擎访问控制密钥对（AK:SK，控制台「访问控制 → API 访问密钥」获取），仅个人版 Agent Plan 可用；GetAFPUsage 不接受推理 API Key";
	const quota = (partial) => ({
		provider,
		displayName,
		windows: [],
		...partial
	});
	if (keys.volcArkCredential === "") return quota({
		status: "not-configured",
		hint
	});
	const credential = parseVolcCredential(keys.volcArkCredential);
	if (credential === void 0) return quota({
		status: "unauthorized",
		hint
	});
	try {
		const parsed = parseArkAfpUsage(await callArkOpenApi(credential, "GetAFPUsage", ARK_AFP_USAGE_VERSION, { timeoutMs }));
		return quota({
			status: parsed.windows.length > 0 ? "ok" : "invalid-response",
			windows: parsed.windows,
			...parsed.plan === void 0 ? {} : { plan: parsed.plan }
		});
	} catch (error) {
		return quota({ status: statusOf$1(error) });
	}
}
/**
* Collect quota for the given plans concurrently (adapter-backed plans only;
* identified plans without an adapter are surfaced by the caller as "no
* quota API" rows).
* @param keys - the API keys from the llm-pi-ai settings namespace.
* @param plans - adapter-backed plans to poll; empty by default.
* @param timeoutMs - per-request timeout; defaults to 15s.
* @returns the quotas in plan order (unknown providers degrade to `unavailable`).
*/
async function collectSubscriptions(keys, plans = [], timeoutMs = DEFAULT_TIMEOUT_MS) {
	return await Promise.all(plans.map(async (plan) => {
		const adapter = SUBSCRIPTION_ADAPTERS[plan.provider];
		if (adapter === void 0) return {
			provider: plan.provider,
			displayName: plan.provider,
			status: "unavailable",
			windows: []
		};
		if (!subscriptionGate.check(plan.provider)) return {
			provider: plan.provider,
			displayName: plan.provider,
			status: "unavailable",
			windows: []
		};
		const quota = await adapter.collect(keys, plan, timeoutMs);
		if (quota.status === "unavailable" || quota.status === "rate-limited") subscriptionGate.fail(plan.provider);
		else subscriptionGate.success(plan.provider);
		return quota;
	}));
}
//#endregion
//#region lib/types/relay.js
/**
* 中转站额度查询（node 半区）：识别并读取 New API 系与 Sub2API 的「余额 / 额度窗口」。
*
* 适用场景：用户把某条 llm-pi-ai provider 路由的 `baseURL` 指向第三方中转站
* （New API / One API / VoAPI / Sub2API 等）。这类站点不卖官方余额，卖的是
* 按 key 的额度（used/total）或多个滚动窗口。本模块对**配了 baseURL 且 key 可得**
* （显式 `apiKeyEnv`，或新版宿主存进凭据 refs 的路由约定名，见 route-keys.ts）
* 的路由逐个探测两个已知端点，能解析出额度就返回；解析不出的静默标记
* unavailable，绝不臆造金额（与 balance/subscriptions 一致的姿态）。
*
* 探测顺序：先 Sub2API `/v1/usage`（标准化程度高），再 New API `/api/status`；
* 404 = 不是该套程序，继续试下一种；401/403 = 是但 key 不对（unauthorized）；
* 网络/5xx 走熔断门短路一段时间。同一站点多把 key 是独立额度，分别列出。
*/
/** 单个中转站额度请求的熔断门：按 baseURL 独立熔断（各站点互不干扰）。 */
const relayGate = createCooldownGate({
	failures: 3,
	cooldownMs: 6e4
});
/** Abort a relay fetch when the upstream hangs beyond this budget. */
const FETCH_TIMEOUT_MS = 8e3;
/** 指纹识别缓存 TTL（毫秒）：识别结果低频变化，5 分钟内同 origin 不再重复探测。 */
const FINGERPRINT_TTL_MS = 3e5;
/** 每 origin 的识别结果缓存：`kind` 是识别出的中转站程序，`at` 是探测时刻。 */
const fingerprintCache = /* @__PURE__ */ new Map();
/** Number, or null when the value is not a finite number (nor numeric string). */
function numberOrNull(value) {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return null;
}
/** Clamp a percentage to 0–100. */
function clampPercent(value) {
	return value === null ? null : Math.max(0, Math.min(100, value));
}
/** Round to one decimal. */
function round1(value) {
	return Math.round(value * 10) / 10;
}
/** Map a fetch error to a stable status (same taxonomy as subscriptions). */
function statusOf(error) {
	if (error instanceof Error) {
		if (error.name === "TimeoutError" || error.name === "AbortError") return "unavailable";
		const status = error.httpStatus;
		if (status === 401 || status === 403) return "unauthorized";
		if (status === 429) return "rate-limited";
		if (status === 404) return "unavailable";
	}
	return "unavailable";
}
/**
* GET 一个中转站端点并返回 JSON。可重试错误（网络 / 5xx / 429）退避重试一次；
* 401/403/404 不重试。返回 `{ ok, status, data }`，由调用方区分"不是这套程序
* （404）"与"是但读取失败（其他非 2xx）"。
*/
async function fetchRelayJson(url, apiKey) {
	const doFetch = async () => {
		const response = await fetch(url, {
			headers: {
				accept: "application/json",
				authorization: `Bearer ${apiKey}`
			},
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
		});
		if (!response.ok) {
			if (response.status === 404) return {
				ok: false,
				status: 404
			};
			const error = /* @__PURE__ */ new Error(`HTTP ${String(response.status)}`);
			error.httpStatus = response.status;
			throw error;
		}
		return {
			ok: true,
			status: response.status,
			data: await response.json()
		};
	};
	return await withRetry(doFetch, {
		retries: 1,
		baseDelayMs: 250,
		maxDelayMs: 2e3
	});
}
/** 新建一个额度窗口行（未解析出百分比时不产出）。 */
function windowOf(kind, usedPercent, resetsAt) {
	const used = clampPercent(usedPercent);
	if (used === null) return null;
	return {
		kind,
		usedPercent: round1(used),
		remainingPercent: round1(Math.max(0, 100 - used)),
		...resetsAt === void 0 ? {} : { resetsAt }
	};
}
/**
* 解析 Sub2API `/v1/usage` 响应：能取到 balance 或 quota/used 就识别为 sub2api。
* 三种形态（窗口 / 分组 / 钱包余额）都宽容处理：有 `quota/total` 给出窗口，
* 有 `balance` 给出余额，两者可同时存在。
* @param data - `/v1/usage` 的 JSON 响应。
* @returns 解析结果；两者都取不到返回 null（不是 Sub2API 或响应漂移）。
*/
function parseSub2ApiUsage(data) {
	if (data === null || typeof data !== "object") return null;
	const doc = data;
	const balance = numberOrNull(doc.balance);
	const total = numberOrNull(doc.quota ?? doc.total_quota ?? doc.limit);
	const used = numberOrNull(doc.used_quota ?? doc.usage);
	if (balance === null && total === null) return null;
	const windows = [];
	if (total !== null && used !== null) {
		const pct = used / total * 100;
		const window = windowOf("weekly", Number.isFinite(pct) ? pct : null);
		if (window !== null) windows.push(window);
	}
	return {
		...balance !== null ? { balance } : {},
		...windows.length === 0 ? {} : { windows }
	};
}
/**
* 解析 New API `/api/status` 响应：New API 系（One API / VoAPI 分支）的额度是
* 按记录行的 ratio（已用比例）。只给出窗口，不猜金额（币种防猜）。
* @param data - `/api/status` 的 JSON 响应。
* @returns 窗口；取不到比例返回 null（响应漂移）。
*/
function parseNewApiStatus(data) {
	if (data === null || typeof data !== "object") return null;
	const inner = data.data;
	if (inner === null || typeof inner !== "object") return null;
	const ratio = numberOrNull(inner.ratio);
	const used = numberOrNull(inner.used_quota);
	const total = numberOrNull(inner.total_quota ?? inner.quota);
	let pct = null;
	if (ratio !== null) pct = ratio * 100;
	else if (total !== null && used !== null) pct = used / total * 100;
	if (pct === null) return null;
	const window = windowOf("billing", Number.isFinite(pct) ? pct : null);
	return window === null ? null : { windows: [window] };
}
/** 归一化站点 origin（与聚合层 `siteOriginOf` 同口径）。 */
function originOf$1(baseURL) {
	try {
		return new URL(baseURL).origin;
	} catch {
		return baseURL;
	}
}
/**
* 已知官方（非中转站）端点 host 判定：这些域是厂商自己的官方 API，卖的是
* 官方按量余额而非中转站按 key 的额度，探测其 `/v1/usage`、`/api/status`
* 子路径只会得到 404/非中转站格式，因而面板应排除它们，避免误判为
* 「未识别」。中转站面板只列真正的第三方中转程序。
*/
function isOfficialBaseUrl(baseURL) {
	try {
		const url = new URL(baseURL);
		return (url.protocol === "https:" || url.protocol === "http:") && isOfficialApiHostname(url.hostname);
	} catch {
		return false;
	}
}
/** 构造端点 URL：`/v1/usage` 与 `/api/status` 都以 baseURL 为宿主解析。 */
function endpointOf(baseURL, path) {
	return new URL(path, baseURL).toString();
}
/**
* 用已知程序类型查询该路由的额度（用当前 key）。额度按 key 独立，因此即便
* 指纹缓存已识别出站点类型，也仍要实际发一次请求读出本 key 的余额/窗口。
* @param baseURL - 站点端点。
* @param apiKey - 已解析的本路由 key。
* @param kind - 已识别出的程序类型。
* @returns 解析出的余额/窗口；取不到时返回 null（漂移或端点不可用）。
*/
async function readRelayByKind(baseURL, apiKey, kind) {
	const res = await fetchRelayJson(endpointOf(baseURL, kind === "sub2api" ? "/v1/usage" : "/api/status"), apiKey);
	if (!res.ok) return null;
	return kind === "sub2api" ? parseSub2ApiUsage(res.data) : parseNewApiStatus(res.data);
}
/**
* 查询单个中转站路由的额度。先试 Sub2API，再试 New API；任一读出额度即返回。
* @param ctx - host context carrying the credentials seam.
* @param route - 待探测的路由（baseURL + 凭据 ref 候选）。
* @returns 该路由的一行额度结果（status 标记成败）。
*/
async function queryRelayQuota(ctx, route) {
	const base = {
		route: route.route,
		origin: originOf$1(route.baseURL),
		displayName: route.displayName ?? route.route
	};
	const gateKey = `${route.baseURL}::${route.route}`;
	if (!relayGate.check(gateKey)) return {
		...base,
		kind: "unknown",
		status: "unavailable"
	};
	const resolveRef = async (name) => {
		try {
			const hit = await ctx.credentials.resolve(credentialRef(name));
			return hit?.value !== void 0 && hit.value !== "" ? hit.value : void 0;
		} catch {
			return;
		}
	};
	const hit = await firstResolvedRef(route.apiKeyRefs, resolveRef);
	if (hit === void 0) return {
		...base,
		kind: "unknown",
		status: "not-configured"
	};
	const apiKey = hit.value;
	const cached = fingerprintCache.get(base.origin);
	const knownKind = cached !== void 0 && Date.now() - cached.at < FINGERPRINT_TTL_MS ? cached.kind : void 0;
	try {
		if (knownKind === "sub2api" || knownKind === "new-api") {
			const parsed = await readRelayByKind(route.baseURL, apiKey, knownKind);
			if (parsed !== null) {
				relayGate.success(gateKey);
				return {
					...base,
					kind: knownKind,
					status: "ok",
					...parsed.balance !== void 0 ? { balance: parsed.balance } : {},
					...parsed.windows !== void 0 ? { windows: parsed.windows } : {}
				};
			}
			relayGate.fail(gateKey);
			return {
				...base,
				kind: knownKind,
				status: "invalid-response"
			};
		}
		const sub2 = await fetchRelayJson(endpointOf(route.baseURL, "/v1/usage"), apiKey);
		if (sub2.ok) {
			const parsed = parseSub2ApiUsage(sub2.data);
			if (parsed !== null) {
				relayGate.success(gateKey);
				fingerprintCache.set(base.origin, {
					kind: "sub2api",
					at: Date.now()
				});
				return {
					...base,
					kind: "sub2api",
					status: "ok",
					...parsed.balance !== void 0 ? { balance: parsed.balance } : {},
					...parsed.windows !== void 0 ? { windows: parsed.windows } : {}
				};
			}
			relayGate.fail(gateKey);
			return {
				...base,
				kind: "sub2api",
				status: "invalid-response"
			};
		}
		const na = await fetchRelayJson(endpointOf(route.baseURL, "/api/status"), apiKey);
		if (na.ok) {
			const parsed = parseNewApiStatus(na.data);
			if (parsed !== null) {
				relayGate.success(gateKey);
				fingerprintCache.set(base.origin, {
					kind: "new-api",
					at: Date.now()
				});
				return {
					...base,
					kind: "new-api",
					status: "ok",
					...parsed.windows !== void 0 ? { windows: parsed.windows } : {}
				};
			}
			relayGate.fail(gateKey);
			return {
				...base,
				kind: "new-api",
				status: "invalid-response"
			};
		}
		if (sub2.status === 404 && na.status === 404) {
			relayGate.success(gateKey);
			return {
				...base,
				kind: "unknown",
				status: "unavailable",
				unsupported: true
			};
		}
		relayGate.fail(gateKey);
		return {
			...base,
			kind: "unknown",
			status: "unavailable"
		};
	} catch (error) {
		const status = statusOf(error);
		if (status !== "unauthorized") relayGate.fail(gateKey);
		return {
			...base,
			kind: "unknown",
			status
		};
	}
}
/**
* 批量查询多个中转站路由的额度（每个独立成败，互不影响）。
* @param ctx - host context carrying the credentials seam.
* @param routes - 配了 baseURL 且 key 候选可得（显式引用存在或约定 ref 解析出值）的路由列表。
* @returns 每个路由一行的额度结果。
*/
async function queryRelayQuotas(ctx, routes) {
	return await Promise.all(routes.map(async (route) => queryRelayQuota(ctx, route)));
}
//#endregion
//#region lib/types/relay-exclusion.js
/**
* 中转站额度探测的**排除项**（issue #152）。
*
* 背景：报告者的自建网关只实现 OpenAI 兼容的 `/v1/chat/completions`、`/v1/models`，
* 没有余额/额度端点。插件的 `refreshRelay` 把「配了非官方 baseURL + 能解析到 key」
* 的路由一律当疑似中转站探测，两个端点必然 404；而**识别失败不写指纹缓存**
* （`fingerprintCache` 只在解析成功时写），于是每轮都重新探测——网关日志被稳定
* 污染（每 10 分钟两条 404），按 4xx 统计错误率的告警持续误报，面板上却完全
* 无感知。
*
* 熔断挡不住这个场景：`relayGate` 是 3 次失败冷却 60 秒，而轮询周期是 10 分钟，
* 冷却早已过期。
*
* 排除项是**纯增量**：未配置时行为与此前逐字一致（存量中转站用户不受影响）。
* 匹配语义刻意保守——**精确匹配**路由名或 origin，不支持通配/后缀：
* 排除错了会让用户以为额度还在，代价（漏看余额）比多探测一次更大。
* 排除项里的地址与路由的 `baseURL` 做同一种 origin 归一，带路径的地址原样粘贴
* 也命中；不同端口仍是不同 origin，不会互相误伤。
*/
/**
* 取地址的 origin（协议 + 主机 + 端口，丢掉路径与末尾斜杠）。
*
* 解析失败，或协议不是 http(s) 这类特殊协议（此时 `new URL().origin` 是字符串
* `"null"`，两个不相干的地址会撞成同一个键）时原样返回：比较的双方要么都是
* 归一后的 origin，要么都是原串，不会一边归一一边没有。
*/
function originOf(url) {
	try {
		const { origin } = new URL(url);
		return origin === "null" ? url : origin;
	} catch {
		return url;
	}
}
/**
* 该路由是否被排除在额度探测之外。
*
* @param route - llm-pi-ai 路由名（如 `nas`）。
* @param baseURL - 该路由的端点地址。
* @param exclusions - 用户配置的排除项；每项可写路由名或 origin（带路径的地址
*   也行，与 `baseURL` 做同一种归一后再比）。
* @returns 命中排除项返回 true。
*/
function isRelayQuotaExcluded(route, baseURL, exclusions) {
	if (exclusions === void 0 || exclusions.length === 0) return false;
	const origin = originOf(baseURL);
	for (const raw of exclusions) {
		const text = raw.trim();
		if (text === "") continue;
		const item = originOf(text);
		if (item === route) return true;
		if (item.toLowerCase() === origin.toLowerCase()) return true;
	}
	return false;
}
/**
* 从 provider 路由表里挑出**可探测**的路由（issue #152）。
*
* 三道门，顺序固定：
* 1. 没有 `baseURL` → 不是中转站形态，跳过；
* 2. 官方厂商端点 → 卖的是官方按量余额而非中转站额度，跳过；
* 3. 用户显式排除 → 命中即跳过，**不发任何请求**。
*
* @param providers - llm-pi-ai 的 provider 路由表。
* @param isOfficial - 该 baseURL 是否指向官方厂商端点。
* @param exclusions - 用户配置的排除项。
* @returns 可探测的路由（保持配置里的顺序）。
*/
function selectRelayQuotaCandidates(providers, isOfficial, exclusions) {
	const out = [];
	for (const [route, entry] of Object.entries(providers)) {
		if (entry.baseURL === void 0) continue;
		if (isOfficial(entry.baseURL)) continue;
		if (isRelayQuotaExcluded(route, entry.baseURL, exclusions)) continue;
		out.push({
			route,
			baseURL: entry.baseURL
		});
	}
	return out;
}
/** 仅核对配置。先取排除前的候选，重用探测入口的匹配规则，绝不解析凭据或请求站点。 */
function describeRelayExclusions(providers, isOfficial, exclusions) {
	if (!exclusions?.length) return [];
	const candidates = selectRelayQuotaCandidates(providers, isOfficial, void 0);
	return exclusions.map((item) => item.trim()).filter(Boolean).map((item) => ({
		label: safeSiteOrigin(item) || safeRouteId(item),
		matches: candidates.filter(({ route, baseURL }) => isRelayQuotaExcluded(route, baseURL, [item])).length
	}));
}
//#endregion
//#region lib/types/workspace-directory.js
/**
* 宿主工作区记录 → 插件需要的「工作区目录」视图（`{ id, path, title }`）。
*
* 宿主 `0.4.0` 起工作区记录**不再自带 `path`**（工作区可配多个本地目录，目录改由默认
* 环境给：`registry.environments.mainDirectory(workspace.defaultEnvironmentId)`）；
* `0.3.x` 及之前的记录直接带 `path`。两种形状在这里归一——**任何读宿主工作区的消费方
* 都走这一个入口**：队列的工作区清单、按路径归组（issue #118）、账单的项目归属三处此前
* 各读一遍 `record.path`，`0.4.0` 上一起读空：队列选不到目标工作区，已排任务启动即报
* 「workspace is no longer available」（2026-12-27 真机 A/B：`task-queue` 的 `workspaces`
* 在 rc.5 是 8 项、在 0.4.0 四个版本上都是空）。
*
* 与其它宿主能力一样只做结构探测：形状不认识、环境缺席、记录 malformed 一律跳过，
* 绝不抛错（工作区是可选依赖，缺席只降级、不影响主流程）。
*/
function nonEmptyString(value) {
	return typeof value === "string" && value !== "" ? value : void 0;
}
/** 单条记录归一；读不出目录的按原因分类。 */
function scanRecord(record, environments) {
	if (record === null || typeof record !== "object") return { kind: "no-directory" };
	const workspace = record;
	const directoryOf = (path) => ({
		id: nonEmptyString(workspace.id),
		path,
		title: nonEmptyString(workspace.title) ?? path
	});
	const legacyPath = nonEmptyString(workspace.path);
	if (legacyPath !== void 0) return {
		kind: "readable",
		directory: directoryOf(legacyPath)
	};
	const environmentId = nonEmptyString(workspace.defaultEnvironmentId);
	if (environmentId === void 0) return { kind: "no-directory" };
	if (environments === null || typeof environments !== "object") return { kind: "unresolved" };
	const mainDirectory = environments.mainDirectory;
	if (typeof mainDirectory !== "function") return { kind: "unresolved" };
	let path;
	try {
		path = nonEmptyString(mainDirectory.call(environments, environmentId));
	} catch {
		return { kind: "unresolved" };
	}
	if (path === void 0) return { kind: "unresolved" };
	return {
		kind: "readable",
		directory: directoryOf(path)
	};
}
const EMPTY_SCAN = {
	directories: [],
	unresolved: 0
};
/**
* 扫描宿主当前登记的全部工作区：读得到目录的按宿主登记顺序列出，读不到的计数。
* @param registry - `ctx.get('workspaceRegistry')` 的返回值；缺席 / 形状不认识 → 空结果。
* @returns 可用的工作区目录 + 解析不出目录的记录数。
*/
function scanWorkspaceDirectories(registry) {
	if (registry === null || typeof registry !== "object") return EMPTY_SCAN;
	const reg = registry;
	if (typeof reg.list !== "function") return EMPTY_SCAN;
	let records;
	try {
		records = reg.list();
	} catch {
		return EMPTY_SCAN;
	}
	if (!Array.isArray(records)) return EMPTY_SCAN;
	const directories = [];
	let unresolved = 0;
	for (const record of records) {
		const scanned = scanRecord(record, reg.environments);
		if (scanned.kind === "readable") directories.push(scanned.directory);
		else if (scanned.kind === "unresolved") unresolved += 1;
	}
	return {
		directories,
		unresolved
	};
}
/**
* 列出宿主当前登记的全部工作区（按宿主的登记顺序）。
* @param registry - `ctx.get('workspaceRegistry')` 的返回值；缺席 / 形状不认识 → 空数组。
* @returns 可用的工作区目录；读不出目录的工作区不出现。
*/
function workspaceDirectoriesOf(registry) {
	return scanWorkspaceDirectories(registry).directories;
}
//#endregion
//#region lib/types/guard.js
/**
* 共享 loopback 守卫（v1.5.2 抽自 src/index.ts）。
*
* 端点只供本机浏览器用，局域网/远端请求一律拒绝，避免面板数据（含中转站
* origin 与余额）外泄。三层防御：peer socket（最可信）+ Host 头精确字面量
* （防 `127.0.0.1.evil.com` 这类 DNS rebinding 域名）+ trustedHosts 白名单
* （反向代理场景的精确主机名放行）。Origin 头独立校验（写操作用）。
*
* 设计要点：精确字面量匹配（`startsWith('127.')` 会被 `127.0.0.1.evil.com`
* 穿透，必须正则）。IPv6 字面量带方括号（`[::1]:3080`）单独剥离。
*/
/** Peer 地址是否为回环（本地）。回环防护：本插件的端点只供本机浏览器用，
*  局域网/远端请求一律拒绝，避免面板数据（含中转站 origin 与余额）外泄。 */
function isLoopbackPeer(req) {
	const address = req.socket.remoteAddress;
	if (address === void 0) return false;
	return address === "::1" || address.startsWith("127.") || address.startsWith("::ffff:127.");
}
/** 校验 Host 头是本机回环（精确 127.0.0.0/8 / ::1 / localhost 或空，供 curl 不带 Host 的极简请求）。
*  拒绝 `127.0.0.1.attacker.com` 这类以 `127.` 开头但解析到外部的 DNS rebinding 域名：
*  只用 `startsWith('127.')` 会被它穿透，必须精确匹配回环 IP 的字面量。 */
/**
* Host 头/名单条目的主机名部分：IPv6 字面量带方括号（`[::1]:3080`），整体去括号；
* 裸 IPv6（多个冒号、无方括号）整体是字面量；其余按首个冒号去端口。统一小写。
* （此前一律 `split(':')[0]`：`[::1]:3080` 截成 `[`，IPv6 回环请求被误拒，
* trustedHosts 也配不进去——fail-closed 无安全暴露，但本机 IPv6 场景功能失效。）
*/
function hostNameOf(host) {
	const trimmed = host.trim();
	const bracket = /^\[([0-9a-fA-F:]+)\](?::\d+)?$/.exec(trimmed);
	if (bracket !== null) return (bracket[1] ?? "").toLowerCase();
	if ((trimmed.match(/:/g) ?? []).length > 1) return trimmed.toLowerCase();
	return trimmed.split(":")[0]?.toLowerCase() ?? "";
}
/**
* 信任主机名归一化：去空白、去端口、转小写，丢弃空项（IPv6 经 {@link hostNameOf}
* 去方括号）。与请求侧 Host 头解析同口径，因此匹配忽略大小写与端口。
* @param hosts - 配置里的原始名单。
* @returns 归一化后的主机名集合（空集 = 与历史版本行为一致）。
*/
function normalizeTrustedHosts(hosts) {
	if (hosts === void 0) return /* @__PURE__ */ new Set();
	const names = hosts.filter((host) => typeof host === "string").map((host) => hostNameOf(host)).filter((host) => host !== "");
	return new Set(names);
}
/** 校验 Host 头是本机回环（精确 127.0.0.0/8 / ::1 / localhost 或空，供 curl 不带 Host 的极简请求）。
*  拒绝 `127.0.0.1.attacker.com` 这类以 `127.` 开头但解析到外部的 DNS rebinding 域名：
*  只用 `startsWith('127.')` 会被它穿透，必须精确匹配回环 IP 的字面量。 */
function isLoopbackHost(req, trustedHosts = /* @__PURE__ */ new Set()) {
	const host = req.headers.host;
	if (host === void 0 || host === "") return true;
	const name = hostNameOf(host);
	if (name === "localhost" || name === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name)) return true;
	return name !== "" && trustedHosts.has(name);
}
/** 校验 Origin 头是否可信（写操作用，防止跨站表单/fetch 改写设置）。Origin 缺失
*  （curl 或同源 fetch 不带）视为放行，交给下方的 Content-Type 校验兜底；Origin 存在
*  但主机既非回环、也不在 trustedHosts 里则拒绝——跨站脚本发起的写请求必带攻击者
*  域名的 Origin。
*
*  反向代理场景：浏览器把页面自身的地址写进 Origin（`https://dash.example.com`）。
*  Host 头因为同一域名被 trustedHosts 放行，Origin 却是同一个非回环域名——只认回环
*  字面量会让「已显式信任的主机」在写操作上必然 403（读操作正常），表现为面板能
*  打开、点任何保存/入队都报 `forbidden: loopback only`。因此 Origin 与 Host 共用
*  同一份 trustedHosts：用户显式信任某个主机，就等于接受该主机的同源写请求。
* @param origin - 原始 Origin 头（可能缺失）。
* @param trustedHosts - 已归一化的可信主机名集合，与 {@link isLoopbackHost} 同口径。
*/
function isLoopbackOrigin(origin, trustedHosts = /* @__PURE__ */ new Set()) {
	if (origin === void 0 || origin === "") return true;
	try {
		const raw = new URL(origin).hostname;
		const host = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
		if (host === "localhost" || host === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
		return host !== "" && trustedHosts.has(host.toLowerCase());
	} catch {
		return false;
	}
}
/**
* 路由准入声明（宿主 0.2.3-alpha.1 起必需）。
*
* 宿主把 Web 路由的 `auth` 默认值从「无鉴权」改成了 `'required'`：未通过宿主
* 连接层鉴权的请求在进入 handler **之前**就被拒（401/503），插件自带的守卫
* 根本没机会执行——面板会静默变成一片 0。本插件的端点只服务本机浏览器，安全
* 边界是 {@link guardLoopback}（peer 回环 socket + Host 头精确字面量 +
* trustedHosts 白名单 + Origin 校验），因此显式声明匿名准入。
*
* 宿主的可信主机栅栏仍然生效（Host 必须是回环/可信主机、Origin 必须同源），
* 这里只放宽「需要 peer 凭据」这一层，不放宽来源校验。
*
* 老宿主（≤0.2.2-rc.5）没有 `auth` 字段，多余字段被忽略，行为与从前一致。
*/
const ANONYMOUS_ROUTE_AUTH = { auth: "anonymous" };
/**
* 回环防护守卫：仅接受回环 GET 请求（peer socket 地址 + Host 头同时校验）。
* 不满足时返回 403 并结束响应；调用方在 handler 顶部调用，返回 false 即已拒绝。
* @param req - 当前请求。
* @param res - 当前响应。
* @returns 是否放行；false = 已拒绝并结束响应。
*/
function guardLoopback(req, res, trustedHosts = /* @__PURE__ */ new Set()) {
	const methodOk = req.method === "GET" || req.method === "POST";
	const peerOk = isLoopbackPeer(req);
	const hostOk = isLoopbackHost(req, trustedHosts);
	if (!methodOk || !peerOk || !hostOk) {
		res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
		const host = req.headers.host;
		const hint = methodOk && peerOk && typeof host === "string" && host !== "" ? ` (host "${host.slice(0, 80)}" not in trustedHosts)` : "";
		res.end(JSON.stringify({ error: `forbidden: loopback only${hint}` }));
		return false;
	}
	return true;
}
//#endregion
//#region lib/types/peak-schedule-store.js
const emptyHistory = () => ({
	version: 3,
	revisions: []
});
var ScheduleClockConflict = class extends Error {};
function readSaved$1(path) {
	let bytes;
	try {
		bytes = readFileSync(path);
	} catch (error) {
		return {
			history: emptyHistory(),
			notices: error.code === "ENOENT" ? [] : [{ code: "unreadableSchedule" }]
		};
	}
	try {
		return {
			...readScheduleHistory(JSON.parse(bytes.toString("utf8"))),
			bytes
		};
	} catch {
		return {
			history: emptyHistory(),
			notices: [{ code: "malformedSchedule" }],
			bytes
		};
	}
}
/** Drop only writes that repeat the immediately preceding state of that key.
* A→B→A and deletions after a real override remain distinct historical intervals. */
function compact(history) {
	const state = /* @__PURE__ */ new Map();
	return {
		version: 3,
		revisions: history.revisions.flatMap((row) => {
			const changes = Object.fromEntries(Object.entries(row.changes).filter(([key, rule]) => {
				const value = JSON.stringify(rule);
				if ((state.get(key) ?? "null") === value) return false;
				state.set(key, value);
				return true;
			}));
			return Object.keys(changes).length ? [{
				...row,
				changes
			}] : [];
		})
	};
}
function openScheduleStore(path, eligible, now = Date.now) {
	let saved = readSaved$1(path);
	function project() {
		const config = emptySchedule();
		const skipped = /* @__PURE__ */ new Set();
		for (const { changes } of saved.history.revisions) for (const [key, rule] of Object.entries(changes)) if (rule === null) {
			delete config.models[key];
			skipped.delete(key);
		} else if (eligible(modelFromScheduleKey(key))) config.models[key] = rule;
		else skipped.add(key);
		return {
			config,
			notices: [...saved.notices, ...Array.from(skipped, (detail) => ({
				code: "ineligibleModel",
				detail
			}))]
		};
	}
	let active = project();
	let queue = Promise.resolve();
	return {
		current: () => active.config,
		history: () => saved.history,
		notices: () => active.notices,
		save(edit, latestEventTime = -1) {
			const commit = queue.then(async () => {
				const { changes } = parseScheduleEdit(edit);
				mkdirSync(dirname(path), {
					recursive: true,
					mode: 448
				});
				await withFileLock(path, async () => {
					const previous = readSaved$1(path);
					if (previous.notices.some((n) => n.code === "unreadableSchedule")) throw Error("Schedule unavailable");
					const revisions = previous.history.revisions;
					const delta = Object.fromEntries(Object.entries(changes).filter(([key, rule]) => {
						const latest = revisions.findLast((row) => Object.hasOwn(row.changes, key))?.changes[key] ?? null;
						return JSON.stringify(latest) !== JSON.stringify(rule);
					}));
					if (!Object.keys(delta).length) {
						if (previous.bytes?.equals(saved.bytes ?? Buffer.alloc(0)) === false) {
							saved = previous;
							active = project();
						}
						return;
					}
					if (previous.bytes !== void 0) {
						await writeFileAtomic(`${path}.bak`, previous.bytes, {
							mode: 384,
							dirMode: 448
						});
						if (previous.notices.length) {
							const hash = createHash("sha256").update(previous.bytes).digest("hex");
							await writeFileAtomic(`${path}.recovery-${hash}`, previous.bytes, {
								mode: 384,
								dirMode: 448
							});
						}
					}
					const savedAt = now();
					const lastRevision = revisions.at(-1)?.effectiveFromMs ?? -1;
					if (savedAt < lastRevision || savedAt <= latestEventTime) throw new ScheduleClockConflict("scheduleClockConflict");
					const effectiveFromMs = Math.max(savedAt, lastRevision + 1);
					if (!Number.isSafeInteger(effectiveFromMs) || effectiveFromMs < 0 || effectiveFromMs > 864e13) throw Error("Invalid schedule clock");
					const history = compact({
						version: 3,
						revisions: [...revisions, {
							effectiveFromMs,
							changes: delta,
							audit: {
								source: "local-api",
								actor: "unidentified"
							}
						}]
					});
					const json = JSON.stringify(history);
					await writeFileAtomic(path, json, {
						mode: 384,
						dirMode: 448
					});
					saved = {
						history,
						notices: [],
						bytes: Buffer.from(json)
					};
					active = project();
				}, { waitMs: 2e3 });
			});
			queue = commit.catch(() => {});
			return commit;
		}
	};
}
//#endregion
//#region lib/types/routes/peak-schedule.js
/** Domain validation failures are distinct from storage failures. */
var PeakScheduleInputError = class extends Error {};
const MAX_BODY_BYTES$1 = 1048576;
function reply$1(res, status, value) {
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store"
	});
	res.end(JSON.stringify(value));
}
function registerPeakScheduleRoute(ctx, deps) {
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/api/billing/peak-schedule",
		...ANONYMOUS_ROUTE_AUTH,
		handler: async (req, res) => {
			if (!guardLoopback(req, res, deps.trustedHosts)) return;
			let raw;
			if (req.method === "POST") {
				if (!isLoopbackOrigin(req.headers.origin, deps.trustedHosts)) return reply$1(res, 403, {
					error: "forbidden: loopback only",
					message: "仅限本机请求"
				});
				if (req.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") return reply$1(res, 415, {
					error: "unsupported content-type",
					message: "请使用 application/json"
				});
				const chunks = [];
				let bytes = 0;
				try {
					for await (const chunk of req.iterator({ destroyOnReturn: false })) {
						const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
						bytes += buf.length;
						if (bytes > MAX_BODY_BYTES$1) {
							req.resume();
							return reply$1(res, 413, {
								error: "body too large",
								message: "请求体过大"
							});
						}
						chunks.push(buf);
					}
					raw = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
				} catch {
					return reply$1(res, 400, {
						error: "invalid json body",
						message: "请求 JSON 无效"
					});
				}
			}
			let snapshot;
			try {
				snapshot = req.method === "POST" ? await deps.save(raw) : await deps.read();
			} catch (error) {
				if (req.method === "POST" && error instanceof PeakScheduleInputError) return reply$1(res, 400, {
					error: error.message,
					message: "峰谷设置格式无效 / Invalid schedule format"
				});
				if (req.method === "POST" && error instanceof ScheduleClockConflict) return reply$1(res, 409, {
					error: "scheduleClockConflict",
					message: "生效时刻早于已记录的调用或修订 / Schedule clock conflict"
				});
				return reply$1(res, 503, {
					error: "peak schedule unavailable",
					message: "峰谷设置暂不可用"
				});
			}
			reply$1(res, 200, snapshot);
		}
	}), "usage-billing: peak-schedule route");
}
//#endregion
//#region lib/types/peak-schedule-models.js
async function discover$1(llm, route) {
	if (!llm?.listModels) throw Error("Model registry unavailable");
	let timer;
	try {
		const models = await Promise.race([llm.listModels(route), new Promise((_, reject) => {
			timer = setTimeout(() => reject(Error("Model discovery timed out")), 5e3);
		})]);
		if (!Array.isArray(models)) throw Error("Invalid model registry response");
		return models;
	} finally {
		clearTimeout(timer);
	}
}
function eligibleScheduleModel(key) {
	const entry = modelOf(key);
	return key === entry.key && entry.provider === "DeepSeek" && entry.price.offPeak !== void 0 && entry.tierSemantics !== "latency";
}
/** Cache only remote discovery. Route identity and locally declared models are refreshed every request. */
function createScheduleModelDiscovery(now = Date.now, ttlMs = 6e4) {
	const cache = /* @__PURE__ */ new Map();
	let service;
	function listModels(llm, id, baseURL) {
		const key = JSON.stringify([id, baseURL]);
		const hit = cache.get(key);
		if (hit && hit.expires > now()) return hit.result;
		const entry = {
			expires: Infinity,
			result: discover$1(llm, id)
		};
		cache.set(key, entry);
		entry.result.then(() => {
			entry.expires = now() + ttlMs;
		}, () => {
			entry.expires = now() + Math.min(ttlMs, 15e3);
		});
		return entry.result;
	}
	return async (llm, profiles, aliases) => {
		if (service !== llm) {
			cache.clear();
			service = llm;
		}
		const routes = /* @__PURE__ */ new Map();
		const notices = [];
		try {
			if (!llm?.listProviders) throw Error();
			for (const p of llm.listProviders()) if (typeof p.id === "string") routes.set(p.id, p.name || p.id);
		} catch {
			notices.push({ code: "discoveryFailed" });
		}
		const views = { ...profiles };
		for (const id of routes.keys()) if (!Object.hasOwn(views, id)) views[id] = {};
		for (const [id, profile] of Object.entries(profiles)) if (profile.models) routes.set(id, profile.displayName || id);
		const liveCacheKeys = new Set([...routes.keys()].map((id) => JSON.stringify([id, profiles[id]?.baseURL])));
		for (const key of cache.keys()) if (!liveCacheKeys.has(key)) cache.delete(key);
		const rows = /* @__PURE__ */ new Map();
		await Promise.all([...routes].map(async ([id, label]) => {
			const mapped = aliases[id] ?? id;
			if (accountRoute(id) || accountRoute(mapped)) return;
			const source = siteBucketKey(siteRefOf(mapped, views));
			if (!validSource(source)) return;
			let models;
			try {
				models = profiles[id]?.models ?? await listModels(llm, id, profiles[id]?.baseURL);
			} catch {
				notices.push({
					code: "discoveryFailed",
					detail: id
				});
				return;
			}
			for (const item of models) {
				const raw = typeof item === "string" ? item : item?.id;
				if (typeof raw !== "string") continue;
				const model = resolveCatalogKey(raw);
				if (eligibleScheduleModel(model)) rows.set(scheduleKey(source, model), {
					source,
					model,
					label: `${source} / ${modelOf(model).name} (${label})`
				});
			}
		}));
		return {
			models: [...rows.values()].sort((a, b) => a.label.localeCompare(b.label)),
			notices
		};
	};
}
//#endregion
//#region lib/types/routes/notify-claim.js
/**
* 路由：POST /api/billing/notify-claim
*
* 跨实例提醒认领（issue #44）：多实例（CLI + 桌面等）合法共存，各自轮询
* 会重复弹通知。两级去重——进程内 Set 挡同进程的并发/重渲染（trigger 与仪表盘
* 是两个组件实例，effect 同周期并发时本地 store 标记读到的还是旧值）；跨进程走
* 认领端点（先到先得），另一实例刚发过则跳过。端点不可达（旧版本/网络故障）
* 时放行，退化为原有 per-客户端去重。通知构造失败（平台限制）静默。
*
* 路由文件职责：handler + 模块级 `notifyClaims` 单例（与 `loadNotifications`
* 共享内存状态——先到先得认领）。文件持久化（`writeFileAtomic`）由 index.ts 装配
* 器通过 `claimsPath` 注入；handler 拿到路径后自行管理读写。
*/
/** 模块级认领表：loaded 表示是否已从磁盘反序列化；keys 是先到先得序。 */
const notifyClaims = {
	loaded: false,
	keys: []
};
/** 注册路由到 cordis webServer effect；handler 闭包外只读 deps。 */
function registerNotifyClaimRoute(ctx, deps) {
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/api/billing/notify-claim",
		...ANONYMOUS_ROUTE_AUTH,
		handler: async (req, res) => {
			if (!guardLoopback(req, res, deps.trustedHosts)) return;
			if (req.method !== "POST") {
				res.writeHead(405, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ error: "method not allowed" }));
				return;
			}
			if (!isLoopbackOrigin(req.headers.origin, deps.trustedHosts) || !(req.headers["content-type"] ?? "").toLowerCase().includes("application/json")) {
				res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ error: "forbidden: loopback only" }));
				return;
			}
			try {
				let body = "";
				for await (const chunk of req) {
					body += String(chunk);
					if (body.length > 2048) {
						res.writeHead(413, { "content-type": "application/json; charset=utf-8" });
						res.end(JSON.stringify({ error: "body too large" }));
						return;
					}
				}
				const parsed = JSON.parse(body === "" ? "{}" : body);
				if (typeof parsed.key !== "string" || parsed.key === "" || parsed.key.length > 200) {
					res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
					res.end(JSON.stringify({ error: "invalid key" }));
					return;
				}
				if (!notifyClaims.loaded) {
					notifyClaims.loaded = true;
					try {
						const stored = JSON.parse(await readFile(deps.claimsPath, "utf8"));
						if (Array.isArray(stored.keys)) notifyClaims.keys = stored.keys.filter((k) => typeof k === "string");
					} catch {
						swallowed("notify-claims-file-unreadable");
					}
				}
				if (notifyClaims.keys.includes(parsed.key)) {
					res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
					res.end(JSON.stringify({ claimed: false }));
					return;
				}
				notifyClaims.keys.push(parsed.key);
				if (notifyClaims.keys.length > 400) notifyClaims.keys = notifyClaims.keys.slice(-200);
				writeFileAtomic(deps.claimsPath, JSON.stringify({ keys: notifyClaims.keys }), {
					mode: 384,
					dirMode: 448
				}).catch(() => {});
				res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ claimed: true }));
			} catch {
				res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ error: "invalid" }));
			}
		}
	}), "usage-billing: notify-claim route");
}
//#endregion
//#region lib/types/routes/pricing-models.js
const JSON_HEADERS$1 = {
	"content-type": "application/json; charset=utf-8",
	"cache-control": "no-store"
};
const MODEL_CACHE_MS = 6e4;
const PARTIAL_MODEL_CACHE_MS = 15e3;
/** Display names are user/adapter supplied and may contain a pasted endpoint. */
function channelLabel(name, fallback) {
	if (typeof name !== "string" || !name.trim()) return fallback;
	if (/https?:\/\/|[?&](?:key|token|secret)=|\b(?:sk[-_]|AIza|gh[pousr]_|AKIA|Bearer\s)/i.test(name)) return fallback;
	return name;
}
async function discover(registry, route) {
	let timer;
	try {
		return await Promise.race([registry.listModels(route), new Promise((_, reject) => {
			timer = setTimeout(() => reject(/* @__PURE__ */ new Error("Model discovery timed out")), 5e3);
		})]);
	} finally {
		clearTimeout(timer);
	}
}
/** Static settings remain authoritative even when the registry is unavailable. */
async function configuredPricingModels(ctx) {
	const routes = /* @__PURE__ */ new Map();
	let partial = false;
	let registry;
	const profiles = /* @__PURE__ */ new Map();
	try {
		const value = ctx.settings.describe({ redactSecrets: true }).find((item) => item.ns === "llm-pi-ai")?.value;
		if (!value?.providers || typeof value.providers !== "object" || Array.isArray(value.providers)) partial = true;
		for (const [id, profile] of Object.entries(partial ? {} : value.providers)) {
			if (!safeRouteId(id) || !profile || typeof profile !== "object" || Array.isArray(profile)) {
				partial = true;
				continue;
			}
			profiles.set(id, profile);
			routes.set(id, channelLabel(profile.displayName, id));
		}
	} catch {
		partial = true;
	}
	try {
		registry = ctx.get("llm");
		const providers = registry?.listProviders();
		if (!Array.isArray(providers)) partial = true;
		for (const p of Array.isArray(providers) ? providers : []) {
			if (!safeRouteId(p?.id)) {
				partial = true;
				continue;
			}
			const displayName = profiles.get(p.id)?.displayName;
			routes.set(p.id, channelLabel(displayName, channelLabel(p.name, p.id)));
		}
	} catch {
		partial = true;
	}
	const unlistedSources = /* @__PURE__ */ new Set();
	return {
		models: (await Promise.all([...routes].map(async ([route, channel]) => {
			if (route === "deepseek-account") {
				unlistedSources.add("direct:deepseek-account");
				return [];
			}
			const profile = profiles.get(route);
			const endpoint = safeSiteOrigin(profile?.baseURL ?? "");
			if (profile?.baseURL !== void 0 && profile.baseURL !== "" && !endpoint) {
				partial = true;
				return [];
			}
			const origin = endpoint && !isOfficialBaseUrl(endpoint) ? endpoint : "";
			function parse(list) {
				if (!Array.isArray(list)) {
					partial = true;
					return [];
				}
				const models = [];
				for (const m of list) {
					if (typeof m?.id !== "string" || !m.id.trim() || m.name !== void 0 && typeof m.name !== "string") {
						partial = true;
						continue;
					}
					const statsKey = resolveCatalogKey(m.id);
					models.push({
						key: m.id,
						...statsKey !== m.id && { statsKey },
						name: m.name ?? m.id,
						route,
						channel,
						origin
					});
				}
				return models;
			}
			const declared = parse(profile?.models === void 0 ? [] : profile.models);
			if (declared.length) return declared;
			const source = origin ? `site:${origin}` : `direct:${route}`;
			if (!registry) {
				unlistedSources.add(source);
				return [];
			}
			try {
				const models = parse(await discover(registry, route));
				if (!models.length) unlistedSources.add(source);
				return models;
			} catch (error) {
				if (error && typeof error === "object" && "code" in error && error.code === "NO_ADAPTER" || error instanceof Error && error.message === `no adapter registered for provider "${route}"`) unlistedSources.add(origin ? `site:${origin}` : `direct:${route}`);
				else partial = true;
				return [];
			}
		}))).flat(),
		partial,
		unlistedSources: [...unlistedSources].sort()
	};
}
function registerPricingModelsRoute(ctx, trustedHosts) {
	ctx.effect(() => {
		let cached;
		let expiresAt = 0;
		let inFlight;
		function load() {
			if (cached && Date.now() < expiresAt) return Promise.resolve(cached);
			return inFlight ??= configuredPricingModels(ctx).then((result) => {
				cached = result;
				expiresAt = Date.now() + (result.partial ? PARTIAL_MODEL_CACHE_MS : MODEL_CACHE_MS);
				return result;
			}).finally(() => {
				inFlight = void 0;
			});
		}
		return ctx.webServer.register({
			kind: "exact",
			path: "/api/billing/pricing-models",
			...ANONYMOUS_ROUTE_AUTH,
			async handler(req, res) {
				if (!guardLoopback(req, res, trustedHosts)) return;
				if (req.method !== "GET") {
					res.writeHead(405, {
						...JSON_HEADERS$1,
						allow: "GET"
					});
					res.end(JSON.stringify({ error: "method not allowed" }));
					return;
				}
				const body = await load();
				res.writeHead(200, JSON_HEADERS$1);
				res.end(JSON.stringify(body));
			}
		});
	}, "usage-billing: pricing models route");
}
//#endregion
//#region lib/types/routes/pricing.js
/**
* 路由：GET /api/billing/pricing + POST /api/billing/pricing/refresh
*
* 实时定价（汇率 + OpenRouter 模型价 + models.dev 目录外补充）的 GET/POST 同
* concern，合一个文件：
* - GET 由前端 30s 轮询 + 弹窗初始拉取触发，返回完整价目表文档（live + 内置
*   目录 + 别名表 + syncedAt）。
* - POST 是费率条「立即同步」按钮触发，强制服务端重新拉取一次；写操作额外
*   校验 Origin 与 Content-Type。
*
* 路由文件只关心 HTTP 层：响应体序列化与缓存（pricingBodyCache）由 index.ts
* 装配器通过 `body()` 闭包注入；服务端重拉逻辑（refreshPricing + 价格目录代际
* 变化触发 reprice）也在装配器里，路由只通过 `refresh()` 触发。
*/
/** GET /api/billing/pricing。 */
function registerGetRoute(ctx, deps) {
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/api/billing/pricing",
		...ANONYMOUS_ROUTE_AUTH,
		handler: async (req, res) => {
			if (!guardLoopback(req, res, deps.trustedHosts)) return;
			res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
			res.end(deps.body());
		}
	}), "usage-billing: pricing route");
}
/** POST /api/billing/pricing/refresh。 */
function registerRefreshRoute(ctx, deps) {
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/api/billing/pricing/refresh",
		...ANONYMOUS_ROUTE_AUTH,
		handler: async (req, res) => {
			if (!guardLoopback(req, res, deps.trustedHosts)) return;
			if (req.method !== "POST") {
				res.writeHead(405, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ error: "method not allowed" }));
				return;
			}
			if (!isLoopbackOrigin(req.headers.origin, deps.trustedHosts)) {
				res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ error: "forbidden: loopback only" }));
				return;
			}
			if (!(req.headers["content-type"] ?? "").toLowerCase().includes("application/json")) {
				res.writeHead(415, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ error: "unsupported content-type" }));
				return;
			}
			await deps.refresh();
			res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
			res.end(deps.body());
		}
	}), "usage-billing: pricing refresh route");
}
/** 一次性注册两条同 concern 路由。 */
function registerPricingRoutes(ctx, deps) {
	registerGetRoute(ctx, deps);
	registerRefreshRoute(ctx, deps);
}
//#endregion
//#region lib/types/routes/balance.js
/**
* 路由：GET /api/billing/balance
*
* 多平台余额（DeepSeek / Kimi / StepFun / SiliconFlow / xAI / 智谱 / 腾讯云
* TokenHub 等）+ 用户自定义余额 + 声明端点 + 余额差对账。5 分钟缓存（避免
* 每 30s 后台轮询打上游），in-flight 去重（并发请求共享同一次进行中的刷新）。
*
* 路由文件只关心 HTTP 缓存逻辑：5 分钟过期判定 + 刷新预算（超预算回旧
* 缓存并标 stale，不把响应挂在长查询上）+ 失败时仍发旧缓存（不挂起已
* writeHead 的响应）。上游查询（queryBalances / queryCustomBalances /
* queryDeclaredEndpoints / reconcileBalanceDelta）在装配器里跑，路由只通过
* `cached()` 与 `refreshOnce()` 拿到结果。
*/
/** Loopback callers can supply these advisory UI headers. */
function readClientMetadata(headers) {
	const version = headers[BALANCE_CLIENT_HEADERS.version];
	const locale = headers[BALANCE_CLIENT_HEADERS.locale];
	const offset = headers[BALANCE_CLIENT_HEADERS.timezone];
	if (typeof version !== "string" || !/^[\w.+-]{1,64}$/.test(version) || typeof locale !== "string" || !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,8}$/.test(locale) || typeof offset !== "string" || !/^-?\d{1,5}$/.test(offset)) return void 0;
	const timezoneOffsetSeconds = Number(offset);
	if (Math.abs(timezoneOffsetSeconds) > 50400) return void 0;
	return {
		version,
		locale,
		timezoneOffsetSeconds
	};
}
function registerBalanceRoute(ctx, deps) {
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/api/billing/balance",
		...ANONYMOUS_ROUTE_AUTH,
		handler: async (req, res) => {
			if (!guardLoopback(req, res, deps.trustedHosts)) return;
			res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
			const client = readClientMetadata(req.headers);
			const cached = deps.cached(client);
			if (Date.now() - cached.at < deps.cacheMs) {
				res.end(JSON.stringify(cached.doc));
				return;
			}
			let timedOut = false;
			let failed = false;
			const onFailure = (error) => {
				failed = true;
				console.warn("[usage-billing] refreshBalances failed; serving cached balances:", error);
			};
			await Promise.race([deps.refreshOnce(client).then(() => void 0, onFailure), new Promise((resolve) => {
				setTimeout(() => {
					timedOut = true;
					resolve();
				}, deps.responseBudgetMs).unref();
			})]);
			const doc = deps.cached(client).doc;
			res.end(JSON.stringify(timedOut || failed ? {
				...doc,
				stale: true
			} : doc));
		}
	}), "usage-billing: balance route");
}
//#endregion
//#region lib/types/routes/usage-tool.js
/**
* 路由：GET/POST /api/billing/usage-tool
*
* usage_stats 工具开关：插件自带的读/写接口（不依赖宿主浏览器设置白名单）。
* GET 返回当前是否注入；POST 写设置命名空间（重启应用后工具注入随新值生效）。
* 写回失败回 503 + 宿主错误文案（issue #98：此前 200 + 笼统 invalid，开关无声
* 弹回且无任何诊断线索）；body 非 JSON 回 400。
*
* 双世代宿主（issue #19 + #28 + v1.4.19）的接线在装配器里完成：
* - 旧宿主 ≤0.1.6 走 `settings.register` 命名空间 scope。
* - 宿主 0.1.7+ 注册面已移除，走 volatile config 投影。
* 装配器提供 `read` / `write` 闭包，路由文件不感知双世代——`read()` 已内部分支
* （scope 存在时读 scope，否则读 volatile + config base），`write(next)` 同理。
* 工具注入由装配器的 `syncUsageTool` 驱动：写回后路由通过 `syncTool()` 显式调用一次
* （幂等），覆盖「写回成功但引用未即时可见」的组合（测试替身不提交）。
*/
function registerUsageToolRoute(ctx, deps) {
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/api/billing/usage-tool",
		...ANONYMOUS_ROUTE_AUTH,
		handler: async (req, res) => {
			if (!guardLoopback(req, res, deps.trustedHosts)) return;
			if (req.method !== "GET" && req.method !== "POST") {
				res.writeHead(405, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ error: "method not allowed" }));
				return;
			}
			if (req.method === "POST") {
				if (!isLoopbackOrigin(req.headers.origin, deps.trustedHosts)) {
					res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
					res.end(JSON.stringify({ error: "forbidden: loopback only" }));
					return;
				}
				if (!(req.headers["content-type"] ?? "").toLowerCase().includes("application/json")) {
					res.writeHead(415, { "content-type": "application/json; charset=utf-8" });
					res.end(JSON.stringify({ error: "unsupported content-type" }));
					return;
				}
			}
			if (req.method === "GET") {
				res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ enabled: deps.read() }));
				return;
			}
			let body = "";
			for await (const chunk of req) {
				body += String(chunk);
				if (body.length > 512) {
					res.writeHead(413, { "content-type": "application/json; charset=utf-8" });
					res.end(JSON.stringify({ error: "body too large" }));
					return;
				}
			}
			let next;
			try {
				next = JSON.parse(body === "" ? "{}" : body).enabled === true;
			} catch {
				res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ error: "invalid json body" }));
				return;
			}
			try {
				await deps.write(next);
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error);
				console.warn("[usage-billing] usage-tool toggle write-back failed:", error);
				res.writeHead(503, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ error: `write failed: ${detail}` }));
				return;
			}
			deps.syncTool();
			res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
			res.end(JSON.stringify({
				ok: true,
				enabled: next
			}));
		}
	}), "usage-billing: usage-tool route");
}
//#endregion
//#region lib/types/routes/subscriptions.js
/**
* 路由：GET /api/billing/subscriptions
*
* 订阅套餐额度（Kimi / Z.ai Coding / OpenCode / MiniMax / OpenRouter / Claude /
* CommandCode / 腾讯云 TokenHub 等）。5 分钟缓存 + in-flight 去重（与 balance
* 同模式——并发请求共享同一次进行中的刷新）。
*
* 路由文件只关心 HTTP 缓存逻辑：超时或未命中时触发 refreshOnce，失败时仍用
* 旧缓存（不挂起已 writeHead 的响应）。上游查询（collectSubscriptions +
* resolveSubscriptionKeys + 适配器 + 套餐知识库）在装配器里跑。
*/
function registerSubscriptionsRoute(ctx, deps) {
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/api/billing/subscriptions",
		...ANONYMOUS_ROUTE_AUTH,
		handler: async (req, res) => {
			if (!guardLoopback(req, res, deps.trustedHosts)) return;
			res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
			let stale = false;
			if (Date.now() - deps.cached().at >= deps.cacheMs) await Promise.race([deps.refreshOnce().then(() => void 0, (error) => {
				stale = true;
				console.warn("[usage-billing] refreshQuotas failed; serving cached quotas:", error);
			}), new Promise((resolve) => {
				setTimeout(() => {
					stale = true;
					resolve();
				}, deps.responseBudgetMs).unref();
			})]);
			res.end(JSON.stringify({
				quotas: deps.cached().quotas,
				...stale ? { stale: true } : {}
			}));
		}
	}), "usage-billing: subscriptions route");
}
//#endregion
//#region lib/types/routes/relay-quotas.js
/**
* 路由：GET /api/billing/relay-quotas
*
* 中转站额度（New API / Sub2API 余额 + 滚动窗口）。5 分钟缓存 + in-flight
* 去重。诊断（每条路由的 origin / kind）随响应下发，供「我的中转站为什么不显
* 示」自查。
*
* 路由文件只关心 HTTP 缓存 + 诊断序列化。上游查询（queryRelayQuotas +
* 路由筛选 + isOfficialBaseUrl 排除）在装配器里跑。
*/
function registerRelayQuotasRoute(ctx, deps) {
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/api/billing/relay-quotas",
		...ANONYMOUS_ROUTE_AUTH,
		handler: async (req, res) => {
			if (!guardLoopback(req, res, deps.trustedHosts)) return;
			res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
			let stale = false;
			if (Date.now() - deps.cached().at >= deps.cacheMs) await Promise.race([deps.refreshOnce().then(() => void 0, (error) => {
				stale = true;
				console.warn("[usage-billing] refreshRelay failed; serving cached relay quotas:", error);
			}), new Promise((resolve) => {
				setTimeout(() => {
					stale = true;
					resolve();
				}, deps.responseBudgetMs).unref();
			})]);
			const { quotas, exclusions } = deps.cached();
			const diagnostics = quotas.map((row) => ({
				route: row.route,
				origin: row.origin,
				kind: row.kind
			}));
			res.end(JSON.stringify({
				quotas,
				exclusions,
				diagnostics,
				...stale ? { stale: true } : {}
			}));
		}
	}), "usage-billing: relay-quotas route");
}
//#endregion
//#region lib/types/routes/usage-stats.js
/**
* 路由：GET /api/billing/usage-stats
*
* 实时用量聚合文档（byDay / byModel / bySession / bySite / byTurn / perf 等）。
* stale-while-revalidate：聚合是全量扫描（重度用户上万条会话的冷启动折叠以
* 分钟计），HTTP 请求绝不全程等它——只给 RESPONSE_BUDGET_MS 的等待预算，超
* 预算立即回最近一次快照；后台折叠完成后快照随之刷新（挂在聚合 promise 上，
* 与响应路径解耦）。宿主是单进程，慢响应期间事件循环被折叠占住，会话/模型
* 列表 RPC 会一起饿死（用户反馈的启动卡顿）。
*
* 路由文件只关心 HTTP 拼装：
* - decorate（注入 PACKAGE_VERSION / 预算 / 阈值）
* - 聚合预算（Promise.race + setTimeout.unref）
* - 响应体缓存（`statsBodyCache`：装饰 + 序列化结果按 doc 引用 + config 字段
*   缓存，30s 轮询期间复用）
* - 失败路径（聚合失败 → 读快照候选 → 仍无则 `{ error }`）
*
* 聚合器（`aggregator.aggregate()` / `sessionUsageOf()`）+ 快照读写 + 配置在
* 装配器里跑，路由只通过 Deps 拿到回调。
*/
/** Old disk snapshots may have used a raw endpoint or provider as their site key.
* Normalize just these source fields, coalescing collisions without losing recorded usage. */
function sanitizeSnapshotSources(doc) {
	const record = (v) => !!v && typeof v === "object" && !Array.isArray(v);
	const amount = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
	let incomplete = false;
	function sourceMap(value) {
		if (record(value)) return value;
		incomplete = true;
		return {};
	}
	function sites(value) {
		const out = Object.create(null);
		for (const [key, raw] of Object.entries(sourceMap(value))) {
			if (!record(raw) || ![
				"calls",
				"input",
				"output",
				"cacheHit",
				"cacheMiss",
				"cost"
			].every((field) => amount(raw[field])) || ![
				"cacheWrite",
				"reasoning",
				"officialCalls",
				"officialCost"
			].every((field) => raw[field] === void 0 || amount(raw[field])) || ![
				"planCalls",
				"searchCalls",
				"zeroCostCalls"
			].every((field) => raw[field] === void 0 || amount(raw[field]) && Number.isSafeInteger(raw[field]) && raw[field] <= Number(raw.calls)) || raw.plan !== void 0 && typeof raw.plan !== "boolean") {
				incomplete = true;
				continue;
			}
			const safe = safeSiteKey(key);
			const cell = raw;
			const prev = out[safe];
			const result = prev ?? { ...cell };
			if (cell.searchCalls || cell.searchCostCny !== void 0 || cell.cost > 0 && !hasTokenUsage(cell)) {
				const fee = storedNonTokenCost(cell);
				result.searchCostCny = fee === null || prev?.searchCostCny === null ? null : (prev?.searchCostCny ?? 0) + fee;
			}
			if (prev) {
				const plans = (prev.plan ? prev.calls : prev.planCalls ?? 0) + (cell.plan ? cell.calls : cell.planCalls ?? 0);
				for (const field of [
					"calls",
					...tokenFields,
					"cost",
					"reasoning",
					"officialCalls",
					"officialCost",
					"searchCalls",
					"zeroCostCalls"
				]) {
					const n = raw[field];
					if (n === void 0) continue;
					if (amount(n)) result[field] = (result[field] ?? 0) + n;
					else incomplete = true;
				}
				delete result.plan;
				if (plans === result.calls && plans > 0) result.plan = true;
				if (plans > 0) result.planCalls = plans;
			} else {
				delete result.pendingPrice;
				delete result.planTierTokens;
			}
			if (raw.pendingPrice !== void 0) {
				const pending = result.pendingPrice ??= {};
				const parts = sourceMap(raw.pendingPrice);
				for (const kind of ["scheduled", "native"]) {
					const tokens = parts[kind];
					if (tokens === void 0) continue;
					if (!record(tokens) || !tokenFields.every((field) => amount(tokens[field]) || field === "cacheWrite" && tokens[field] === void 0)) {
						incomplete = true;
						continue;
					}
					addTokens(pending[kind] ??= emptyTokens(), tokens);
				}
			}
			if (raw.planTierTokens !== void 0) {
				if (!record(raw.planTierTokens)) incomplete = true;
				else {
					const parts = raw.planTierTokens;
					const tierTarget = result.planTierTokens ?? {};
					for (const tier of ["peak", "offPeak"]) {
						const buckets = parts[tier];
						if (buckets === void 0) continue;
						if (!record(buckets) || !tokenFields.every((field) => amount(buckets[field]) || field === "cacheWrite" && buckets[field] === void 0)) {
							incomplete = true;
							continue;
						}
						const dst = tierTarget[tier];
						const write = Number(buckets.cacheWrite ?? 0);
						if (dst === void 0) tierTarget[tier] = {
							input: Number(buckets.input),
							output: Number(buckets.output),
							cacheHit: Number(buckets.cacheHit),
							cacheMiss: Number(buckets.cacheMiss),
							...write > 0 ? { cacheWrite: write } : {}
						};
						else {
							dst.input += Number(buckets.input);
							dst.output += Number(buckets.output);
							dst.cacheHit += Number(buckets.cacheHit);
							dst.cacheMiss += Number(buckets.cacheMiss);
							const nextWrite = (dst.cacheWrite ?? 0) + write;
							if (nextWrite > 0) dst.cacheWrite = nextWrite;
						}
					}
					if (parts.source === "session-ratio") tierTarget.source = "session-ratio";
					else if (parts.source !== void 0 && parts.source !== "exact") incomplete = true;
					if (tierTarget.peak !== void 0 || tierTarget.offPeak !== void 0) result.planTierTokens = tierTarget;
				}
			}
			out[safe] = result;
		}
		return out;
	}
	const out = { ...doc };
	if (doc.bySite !== void 0) out.bySite = sites(doc.bySite);
	if (doc.byDayModelsSite !== void 0) {
		const knownDays = record(doc.byDayModels) ? doc.byDayModels : {};
		const grid = sourceMap(doc.byDayModelsSite);
		const days = record(doc.byDayModelsSite) ? Object.keys(grid) : Object.keys(knownDays);
		out.byDayModelsSite = Object.fromEntries(days.map((day) => {
			const models = sourceMap(grid[day]);
			const knownModels = knownDays[day];
			const keys = record(grid[day]) || !record(knownModels) ? Object.keys(models) : Object.keys(knownModels);
			return [day, Object.fromEntries(keys.map((model) => [model, sites(models[model])]))];
		}));
	}
	if (record(doc.channelStatus)) out.channelStatus = Object.fromEntries(Object.entries(doc.channelStatus).flatMap(([key, status]) => status === "missing" || status === "unverified" || status === "broken" ? [[safeSiteKey(key), status]] : []));
	if (Array.isArray(doc.byTurn)) out.byTurn = doc.byTurn.map((row) => {
		if (!record(row)) return row;
		const { planSite, ...rest } = row;
		const safePlan = typeof planSite === "string" ? safeSiteKey(planSite) : void 0;
		if (planSite !== void 0 && typeof planSite !== "string") incomplete = true;
		return {
			...rest,
			...typeof row.scheduleSource === "string" && { scheduleSource: safeSiteKey(row.scheduleSource) },
			...typeof row.unpricedSource === "string" && row.unpricedSource !== "native" && { unpricedSource: safeSiteKey(row.unpricedSource) },
			...safePlan !== void 0 && siteKeyParts(safePlan).kind !== "unknown" ? { planSite: safePlan } : {}
		};
	});
	if (incomplete) out.snapshotSourceIncomplete = true;
	return out;
}
/** 聚合文档核心结构的 wire 校验（S-7 可观察性金丝雀）。
*
*  客户端 loadUsageStats 已有逐字段 typeof 守卫（渲染层兜底），本校验是
*  服务端边界的漂移告警：聚合器字段改名/类型漂移时，30s 轮询的第一轮就在
*  宿主日志留下 `[usage-billing]` 告警，而不是等用户面板渲染崩了报 issue。
*
*  语义是「告警不拦截」：校验失败仍照常下发（客户端自行兜底），绝不因
*  schema 漂移把仪表盘整个 500——与「degrade, never fabricate」同一姿态。
*
*  只校验 fresh 聚合路径（快照兜底路径不校验：旧快照本就可能缺新字段，
*  校验它们只会产生永久的假阳性告警）。
*
*  实现说明：刻意手写 typeof 检查而不用 schemastery——schemastery 是 config
*  库，object schema 对 null / 数组 / 标量输入走宽容强转（补默认值）而非抛错，
*  无法表达「形状必须精确」的校验语义。手写检查只认精确类型，缺字段即漂移。
*  导出供测试。 */
const NUM = (v) => typeof v === "number" && Number.isFinite(v);
/** 一个 ModelUsage 桶的核心数字字段（客户端渲染硬依赖）。
*  `withReasoning`：byModel / byDay / total 的桶含 reasoning；byDayModels 的
*  三维格接口只有 6 个数字字段（无 reasoning），复用同一检查会产生假阳性。 */
function modelUsageError(value, path, withReasoning = true) {
	if (value === null || typeof value !== "object") return `${path} 不是对象`;
	const keys = withReasoning ? [
		"calls",
		"input",
		"output",
		"cacheHit",
		"cacheMiss",
		"cost",
		"reasoning"
	] : [
		"calls",
		"input",
		"output",
		"cacheHit",
		"cacheMiss",
		"cost"
	];
	for (const key of keys) if (!NUM(value[key])) return `${path}.${key} 不是有限数字`;
	return null;
}
/** 校验一份聚合文档；返回漂移原因（null = 形状正常）。纯只读，不改 doc。 */
function usageStatsShapeError(doc) {
	if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return "文档不是对象";
	const d = doc;
	if (!NUM(d.version)) return "version 不是有限数字";
	if (!NUM(d.updatedAt)) return "updatedAt 不是有限数字";
	const total = modelUsageError(d.total, "total");
	if (total !== null) return total;
	for (const [field, cellCheck] of [
		["byModel", (cell, p) => modelUsageError(cell, p)],
		["byDay", (cell, p) => modelUsageError(cell, p)],
		["byDayModels", (cell, p) => {
			if (cell === null || typeof cell !== "object") return `${p} 不是对象`;
			for (const [modelKey, usage] of Object.entries(cell)) {
				const err = modelUsageError(usage, `${p}.${modelKey}`, false);
				if (err !== null) return err;
			}
			return null;
		}]
	]) {
		const bucket = d[field];
		if (bucket === void 0) return `${field} 缺失（聚合路径恒带；快照兜底才允许缺）`;
		if (bucket === null || typeof bucket !== "object") return `${field} 不是对象`;
		for (const [key, cell] of Object.entries(bucket)) {
			const err = cellCheck(cell, `${field}.${key}`);
			if (err !== null) return err;
		}
	}
	const bySession = d.bySession;
	if (!Array.isArray(bySession)) return "bySession 不是数组";
	for (const [index, row] of bySession.entries()) {
		if (row === null || typeof row !== "object") return `bySession[${index}] 不是对象`;
		const r = row;
		if (typeof r.id !== "string" || r.id === "") return `bySession[${index}].id 不是非空字符串`;
		if (!NUM(r.calls)) return `bySession[${index}].calls 不是有限数字`;
		if (!NUM(r.cost)) return `bySession[${index}].cost 不是有限数字`;
		if (!NUM(r.lastActive)) return `bySession[${index}].lastActive 不是有限数字`;
	}
	return null;
}
/** 解析请求查询参数：仅 `plan=1` 时下发订阅折算明细（`planTierTokens` / `planSite`）。 */
function wantsPlanBreakdown(url) {
	if (url === void 0) return false;
	try {
		return new URL(url, "http://127.0.0.1").searchParams.get("plan") === "1";
	} catch {
		return false;
	}
}
/**
* 在响应出口剥除仅订阅折算功能消费的大体积明细字段（`byDayModelsSite[*][*][*].planTierTokens`
* 与 `byTurn[*].planSite`），保留 `plan` / `planCalls` 等核心标识不变；纯函数不改动输入文档，
* 未含目标字段时尽可能复用原引用。
*/
function stripPlanBreakdownFields(doc) {
	let nextByDayModelsSite;
	const rawSite = doc.byDayModelsSite;
	if (rawSite !== null && typeof rawSite === "object" && !Array.isArray(rawSite)) {
		const siteDays = rawSite;
		let daysChanged = false;
		const clonedDays = {};
		for (const [day, modelsVal] of Object.entries(siteDays)) {
			if (modelsVal === null || typeof modelsVal !== "object" || Array.isArray(modelsVal)) {
				clonedDays[day] = modelsVal;
				continue;
			}
			const models = modelsVal;
			let modelsChanged = false;
			const clonedModels = {};
			for (const [modelKey, sitesVal] of Object.entries(models)) {
				if (sitesVal === null || typeof sitesVal !== "object" || Array.isArray(sitesVal)) {
					clonedModels[modelKey] = sitesVal;
					continue;
				}
				const sites = sitesVal;
				let sitesChanged = false;
				const clonedSites = {};
				for (const [siteKey, cellVal] of Object.entries(sites)) if (cellVal !== null && typeof cellVal === "object" && !Array.isArray(cellVal) && "planTierTokens" in cellVal) {
					const { planTierTokens: _omitted, ...rest } = cellVal;
					clonedSites[siteKey] = rest;
					sitesChanged = true;
				} else clonedSites[siteKey] = cellVal;
				clonedModels[modelKey] = sitesChanged ? clonedSites : sitesVal;
				if (sitesChanged) modelsChanged = true;
			}
			clonedDays[day] = modelsChanged ? clonedModels : modelsVal;
			if (modelsChanged) daysChanged = true;
		}
		if (daysChanged) nextByDayModelsSite = clonedDays;
	}
	let nextByTurn;
	const rawTurns = doc.byTurn;
	if (Array.isArray(rawTurns)) {
		let turnsChanged = false;
		const clonedTurns = rawTurns.map((row) => {
			if (row !== null && typeof row === "object" && !Array.isArray(row) && "planSite" in row) {
				const { planSite: _omitted, ...rest } = row;
				turnsChanged = true;
				return rest;
			}
			return row;
		});
		if (turnsChanged) nextByTurn = clonedTurns;
	}
	if (nextByDayModelsSite === void 0 && nextByTurn === void 0) return doc;
	return {
		...doc,
		...nextByDayModelsSite !== void 0 ? { byDayModelsSite: nextByDayModelsSite } : {},
		...nextByTurn !== void 0 ? { byTurn: nextByTurn } : {}
	};
}
function registerUsageStatsRoute(ctx, deps) {
	let statsBodyCacheFull;
	let statsBodyCacheStripped;
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/api/billing/usage-stats",
		...ANONYMOUS_ROUTE_AUTH,
		handler: async (req, res) => {
			if (!guardLoopback(req, res, deps.trustedHosts)) return;
			const includePlan = wantsPlanBreakdown(req.url);
			res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
			const decorate = (doc) => ({
				...doc,
				pluginVersion: deps.packageVersion,
				...deps.config.monthlyBudget === void 0 ? {} : { budget: deps.config.monthlyBudget },
				...deps.config.lowBalanceThreshold === void 0 ? {} : { lowBalanceThreshold: deps.config.lowBalanceThreshold }
			});
			const project = (doc) => includePlan ? doc : stripPlanBreakdownFields(doc);
			const statsBodyOf = (doc) => {
				const budget = deps.config.monthlyBudget;
				const threshold = deps.config.lowBalanceThreshold;
				const cache = includePlan ? statsBodyCacheFull : statsBodyCacheStripped;
				if (cache !== void 0 && cache.doc === doc && cache.budget === budget && cache.threshold === threshold) return cache.body;
				const shapeError = usageStatsShapeError(doc);
				if (shapeError !== null) console.warn("[usage-billing] usage-stats document shape drift (serving anyway):", shapeError);
				const body = JSON.stringify(decorate(project(doc)));
				const entry = {
					doc,
					budget,
					threshold,
					body
				};
				if (includePlan) statsBodyCacheFull = entry;
				else statsBodyCacheStripped = entry;
				return body;
			};
			const aggregating = deps.aggregator.aggregate();
			aggregating.then((stats) => {
				deps.persistSnapshot(decorate(stats));
			}, () => {});
			let fresh;
			let sessionListError;
			try {
				fresh = await Promise.race([aggregating.then((stats) => stats), new Promise((resolve) => {
					setTimeout(() => {
						resolve(void 0);
					}, deps.responseBudgetMs).unref();
				})]);
			} catch (error) {
				console.error("[usage-billing] usage-stats aggregate failed, falling back to snapshot:", error);
				if (error instanceof SessionListUnavailableError) sessionListError = error.reason;
			}
			if (fresh !== void 0) {
				res.end(statsBodyOf(fresh));
				return;
			}
			const degraded = sessionListError === void 0 ? {} : { sessionListError };
			const recent = deps.lastDoc?.();
			if (recent !== void 0) {
				res.end(JSON.stringify({
					...decorate(project(recent)),
					staleSnapshot: true,
					...degraded
				}));
				return;
			}
			for (const candidate of deps.candidates) {
				const doc = await deps.readSnapshot(candidate);
				if (doc === null) continue;
				res.end(JSON.stringify({
					...decorate(project(sanitizeSnapshotSources(doc))),
					staleSnapshot: true,
					...degraded
				}));
				return;
			}
			res.end(JSON.stringify({
				error: "usage stats unavailable",
				...degraded
			}));
		}
	}), "usage-billing: usage-stats route");
}
//#endregion
//#region lib/types/routes/session-usage.js
/**
* 路由：GET /api/billing/session-usage?session=<id>
*
* 单会话用量切片（issue #157）：输入框旁的即时代费条按会话显示「本轮 / 会话」
* 费用，此前直接读聚合文档的 `bySession` / `byTurn`——这两张表只有宿主按内置
* 目录算好的 cost，而用户在设置里填的自定义单价只存在浏览器 localStorage，
* 于是自定义价模型的会话在代费条上恒为 0。更糟的是 `bySession` 按费用倒序只
* 下发前 100 行：这类会话在宿主侧费用为 0、排在末尾，会话数一多连行都被挤掉。
*
* 本端点按会话 id 现取该会话（含全部后代子会话）的 token 桶，形状与聚合文档的
* byModel / byDayModels / byDayModelsSite 同形，客户端直接喂给仪表盘同一个
* `recostWithUserPrices` 重估——不另写一套计价。只读、回环限定、响应体很小
* （桶数 = 天数 × 模型 × 站点），与 usage-stats 同频（30s）轮询可负担。
*
* 状态码：200 有切片；400 缺 `session` 或形态非法；404 该会话没有任何已计入的
* 调用（新会话 / 不存在的 id）；503 聚合器抛错。客户端对非 200 一律回落到
* 聚合文档的 bySession 行（即本端点出现之前的数字）。
*/
/** 会话 id 长度上限：真实 id 远短于此；超长串直接拒绝，不进聚合器的条目索引。 */
const SESSION_ID_MAX_LENGTH = 200;
/**
* 从请求 URL 里取 `session` 查询参数。导出供测试：纯函数。
* @param url - 请求的原始 URL（含查询串）。
* @returns 合法的会话 id；缺失 / 空串 / 超长 / 含控制字符时 undefined。
*/
function sessionParamOf(url) {
	if (url === void 0) return void 0;
	let raw;
	try {
		raw = new URL(url, "http://127.0.0.1").searchParams.get("session");
	} catch {
		return;
	}
	if (raw === null || raw === "" || raw.length > SESSION_ID_MAX_LENGTH) return void 0;
	if (/[\u0000-\u001f\u007f]/.test(raw)) return void 0;
	return raw;
}
function registerSessionUsageRoute(ctx, deps) {
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/api/billing/session-usage",
		...ANONYMOUS_ROUTE_AUTH,
		handler: async (req, res) => {
			if (!guardLoopback(req, res, deps.trustedHosts)) return;
			if (req.method !== "GET") {
				res.writeHead(405, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ error: "method not allowed" }));
				return;
			}
			const sessionId = sessionParamOf(req.url);
			if (sessionId === void 0) {
				res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ error: "invalid session" }));
				return;
			}
			let slice;
			try {
				slice = await deps.aggregator.sessionUsageSliceOf(sessionId);
			} catch (error) {
				console.warn("[usage-billing] session-usage slice failed:", error);
				res.writeHead(503, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ error: "usage stats unavailable" }));
				return;
			}
			if (slice === void 0) {
				res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({
					error: "session not found",
					session: sessionId
				}));
				return;
			}
			res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
			res.end(JSON.stringify({
				session: sessionId,
				...slice
			}));
		}
	}), "usage-billing: session-usage route");
}
function emptyDocument() {
	return {
		version: 1,
		ids: [],
		excludeFromTotals: false
	};
}
/** 读磁盘上的清理文档；缺失 / 损坏 / 形状不符一律按空名单（清理失败可恢复）。 */
function readSaved(path) {
	let raw;
	try {
		raw = readFileSync(path, "utf8");
	} catch (error) {
		if (error.code !== "ENOENT") console.warn("[usage-billing] session cleanup file unreadable; starting empty:", error);
		return emptyDocument();
	}
	try {
		const parsed = JSON.parse(raw);
		if (parsed === null || typeof parsed !== "object" || parsed.version !== 1 || !Array.isArray(parsed.ids)) {
			console.warn("[usage-billing] session cleanup file has unexpected shape; starting empty");
			return emptyDocument();
		}
		const ids = parsed.ids.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 512);
		return {
			version: 1,
			ids: [...new Set(ids)],
			excludeFromTotals: parsed.excludeFromTotals === true
		};
	} catch {
		console.warn("[usage-billing] session cleanup file is not valid JSON; starting empty");
		return emptyDocument();
	}
}
/** Open the durable session-cleanup store (single writer per process, file-locked). */
function openHiddenSessionsStore(path) {
	let saved = readSaved(path);
	let revision = 0;
	let snapshot = {
		ids: new Set(saved.ids),
		excludeFromTotals: saved.excludeFromTotals,
		revision
	};
	let queue = Promise.resolve();
	const publish = (doc) => {
		saved = doc;
		revision += 1;
		snapshot = {
			ids: new Set(doc.ids),
			excludeFromTotals: doc.excludeFromTotals,
			revision
		};
	};
	const summary = () => ({
		count: saved.ids.length,
		excludeFromTotals: saved.excludeFromTotals
	});
	/** 串行化写：锁内重读磁盘（多实例合并），mutate 返回 undefined = 内容无变化不落盘。 */
	const write = (mutate) => {
		const commit = queue.then(async () => {
			mkdirSync(dirname(path), {
				recursive: true,
				mode: 448
			});
			await withFileLock(path, async () => {
				const previous = readSaved(path);
				const next = mutate(previous);
				if (next === void 0) {
					if (previous.ids.length !== saved.ids.length || previous.excludeFromTotals !== saved.excludeFromTotals || previous.ids.some((id, index) => id !== saved.ids[index])) publish(previous);
					return;
				}
				await writeFileAtomic(path, JSON.stringify(next), {
					mode: 384,
					dirMode: 448
				});
				publish(next);
			}, { waitMs: 2e3 });
			return summary();
		});
		queue = commit.catch(() => {});
		return commit;
	};
	return {
		snapshot: () => snapshot,
		summary,
		/** 把给定会话 id 加入清理名单（幂等；空名单是 no-op）。 */
		hide(ids) {
			const clean = [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 512))];
			if (clean.length === 0) return Promise.resolve(summary());
			return write((doc) => {
				const merged = [.../* @__PURE__ */ new Set([...doc.ids, ...clean])];
				if (merged.length === doc.ids.length) return void 0;
				return {
					...doc,
					ids: merged
				};
			});
		},
		/** 恢复全部已清理会话（只清名单，不动「从总额扣除」开关）。 */
		restore() {
			return write((doc) => doc.ids.length === 0 ? void 0 : {
				...doc,
				ids: []
			});
		},
		/** 切换「清理的会话从总额扣除」。 */
		setExcludeFromTotals(on) {
			return write((doc) => doc.excludeFromTotals === on ? void 0 : {
				...doc,
				excludeFromTotals: on
			});
		}
	};
}
//#endregion
//#region lib/types/routes/session-cleanup.js
/**
* 路由：GET/POST /api/billing/session-cleanup（issue #172）
*
* GET 读会话清理状态（已清理数量 + 是否从总额扣除）；POST 执行清理动作：
* - `{ action: 'hide', ids: string[] }`：把指定会话从「会话明细」移除；
* - `{ action: 'clearAll' }`：清空当前全部已知会话；
* - `{ action: 'restore' }`：恢复全部已清理会话；
* - `{ action: 'setExcludeFromTotals', excludeFromTotals: boolean }`：切换
*   「清理的会话是否同时从总额扣除」（缺省关）。
*
* 写操作与其它写路由同姿态：只接受回环来源的 JSON 请求；清理状态由服务端
* 持久化，因为扣减总额发生在聚合层（客户端 localStorage 到不了那里）。
*/
/** 请求体校验失败（与存储失败分开，便于回 400 / 503）。 */
var SessionCleanupInputError = class extends Error {};
const MAX_BODY_BYTES = 262144;
/** 单个请求一次最多提交的会话 id 数（防止超长名单撑爆请求体 / 清理文件）。 */
const MAX_IDS_PER_REQUEST = 1e4;
function parseCleanupRequest(raw) {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new SessionCleanupInputError("invalid body");
	const body = raw;
	switch (body.action) {
		case "hide": {
			const ids = body.ids;
			if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_IDS_PER_REQUEST || ids.some((id) => typeof id !== "string" || id.length === 0 || id.length > 512)) throw new SessionCleanupInputError("invalid ids");
			return {
				action: "hide",
				ids
			};
		}
		case "clearAll": return { action: "clearAll" };
		case "restore": return { action: "restore" };
		case "setExcludeFromTotals":
			if (typeof body.excludeFromTotals !== "boolean") throw new SessionCleanupInputError("invalid excludeFromTotals");
			return {
				action: "setExcludeFromTotals",
				excludeFromTotals: body.excludeFromTotals
			};
		default: throw new SessionCleanupInputError("unknown action");
	}
}
function reply(res, status, value) {
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store"
	});
	res.end(JSON.stringify(value));
}
function registerSessionCleanupRoute(ctx, deps) {
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/api/billing/session-cleanup",
		...ANONYMOUS_ROUTE_AUTH,
		handler: async (req, res) => {
			if (!guardLoopback(req, res, deps.trustedHosts)) return;
			let request;
			if (req.method === "POST") {
				if (!isLoopbackOrigin(req.headers.origin, deps.trustedHosts)) return reply(res, 403, {
					error: "forbidden: loopback only",
					message: "仅限本机请求"
				});
				if (req.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") return reply(res, 415, {
					error: "unsupported content-type",
					message: "请使用 application/json"
				});
				const chunks = [];
				let bytes = 0;
				let raw;
				try {
					for await (const chunk of req.iterator({ destroyOnReturn: false })) {
						const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
						bytes += buf.length;
						if (bytes > MAX_BODY_BYTES) {
							req.resume();
							return reply(res, 413, {
								error: "body too large",
								message: "请求体过大"
							});
						}
						chunks.push(buf);
					}
					raw = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
				} catch {
					return reply(res, 400, {
						error: "invalid json body",
						message: "请求 JSON 无效"
					});
				}
				try {
					request = parseCleanupRequest(raw);
				} catch (error) {
					if (error instanceof SessionCleanupInputError) return reply(res, 400, {
						error: error.message,
						message: "会话清理请求格式无效"
					});
					throw error;
				}
			} else if (req.method !== "GET") return reply(res, 405, { error: "method not allowed" });
			try {
				reply(res, 200, request === void 0 ? deps.read() : request.action === "hide" ? await deps.hide(request.ids) : request.action === "clearAll" ? await deps.clearAll() : request.action === "restore" ? await deps.restore() : await deps.setExcludeFromTotals(request.excludeFromTotals));
			} catch {
				reply(res, 503, {
					error: "session cleanup unavailable",
					message: "会话清理状态暂不可用"
				});
			}
		}
	}), "usage-billing: session-cleanup route");
}
//#endregion
//#region lib/types/client/scheduled-band.js
const MINUTE = 6e4;
const DAY = 1440 * MINUTE;
/** Only wall-clock boundaries can change a band. Infinity means no future transition. */
function scheduledCountdown(now, channel, rule) {
	if (!rule || channel !== "deepseek-metered") return channelCountdown(now, channel);
	const tier = customTier(now, rule);
	const offset = rule.utcOffsetMinutes * MINUTE;
	const midnight = Math.floor((now + offset) / DAY) * DAY - offset;
	const boundaries = [.../* @__PURE__ */ new Set([0, ...rule.windows.filter((m) => m < 1440)])];
	const days = /* @__PURE__ */ new Set([
		0,
		1,
		2,
		3,
		4,
		5,
		6,
		7
	]);
	for (const date of rule.holidays) {
		const day = (Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T00:00Z`) - offset - midnight) / DAY;
		if (day < 0) continue;
		for (let i = 0; i <= 7; i++) days.add(day + i);
	}
	for (const day of [...days].sort((a, b) => a - b)) for (const m of boundaries) {
		const at = midnight + day * DAY + m * MINUTE;
		if (at > now && customTier(at, rule) !== tier) return {
			tier,
			nextSwitchInMs: at - now
		};
	}
	return {
		tier,
		nextSwitchInMs: Infinity
	};
}
//#endregion
//#region lib/types/task-queue-band.js
/**
* 低谷队列的**按来源判档**（issue #143）。
*
* 背景：报告者实测发现两件事——①订阅通道（如 `dsh-opencode-go`）确实有峰谷
* 倍率（其模型目录里 `deepseek-v4.1-flash` / `deepseek-v4-pro` 在 UTC 周一至
* 周五 01:00–04:00 / 06:00–10:00 时 `factor: 2`，其余为 1，即北京时间
* 09:00–12:00 / 14:00–18:00 倍率 2）；②插件的「按模型配峰谷时段」已经能让
* 订阅通道的模型进入配置（`eligibleScheduleModel` 只要求目录里有 offPeak 价），
* 但低谷队列此前**硬过滤官方路由**且用全局 `tierAt` 判档——用户配了、计费认了、
* 队列不认。
*
* 本模块把「某个来源 × 某个模型此刻处于哪一档」收敛成一处判定，供队列的
* 候选筛选、启动闸门与展示共用（**同一件事不许两处各写一套**）。
*
* 两条纪律：
* 1. **来源桶与聚合层同源**——`site:` / `direct:` 的映射由调用方注入（用
*    `siteRefOf` + `siteBucketKey`），本模块不自己猜，避免队列与计费对同一
*    条路由得出两个来源桶。
* 2. **窗口语义分列**——官方按量通道的谷档省**现金**，订阅通道的谷段省**套餐
*    额度**（倍率 2→1）。两者窗口数值可能相同，但省的东西不同；界面必须分开
*    表述，混说就是假声明。
*/
/**
* 官方按量通道的来源桶前缀。宿主内置的 DeepSeek API Key 通道
* （路由 id `deepseek-official`）不在 llm-pi-ai 路由表里，按直连归位。
*/
const OFFICIAL_SOURCE_RE = /^direct:deepseek(?:-|$)|^site:https:\/\/api\.deepseek\.com$/i;
/**
* 用户为该来源 × 模型配置的规则（未配置则 undefined）。
*
* @param facts - 判档事实。
* @returns 命中的规则，未命中时 undefined。
*/
function ruleOf(facts) {
	if (facts.channel === void 0 || facts.schedule === void 0) return void 0;
	return facts.schedule.models[scheduleKey(facts.channel.source, facts.catalogKey)];
}
/**
* 某来源 × 某模型此刻处于哪一档。
*
* 判定顺序：
* 1. 用户配了该来源 × 模型的时段 → 用它（`effectiveRule` 补齐该来源的缺省：
*    窗口、周末、时区；官方来源另补中国法定节假日）；
* 2. 未配 → 官方来源走全局 `tierAt`（含节假日），订阅来源走**同一组官方窗口
*    但不含中国节假日**——订阅厂商的倍率表里没有中国节假日这一项，套上去会
*    把本该计倍率的时段误判成低谷。
*
* @param facts - 判档事实。
* @param at - 判定时刻（epoch ms）。
* @returns `peak` / `offPeak`。
*/
function tierOf(facts, at) {
	const channel = facts.channel;
	if (channel === void 0) return tierAt(at);
	const rule = ruleOf(facts);
	if (rule !== void 0) return customTier(at, effectiveRule(channel.source, rule));
	if (OFFICIAL_SOURCE_RE.test(channel.source)) return tierAt(at);
	return customTier(at, effectiveRule(channel.source, {}));
}
/**
* 该来源 × 模型距离下一次档位切换还有多久（毫秒）。
*
* 复用客户端同源的倒计时实现（`scheduledCountdown`）——它已按「自定义规则」
* 算切换点（含周末与节假日例外），与面板里显示的倒计时是同一份逻辑，不会
* 出现「面板说还有 5 分钟、队列说还有 1 小时」的分裂。
*
* @param facts - 判档事实。
* @param at - 判定时刻（epoch ms）。
* @returns 距下次切换的毫秒数；无未来切换点时为 `Infinity`。
*/
function nextSwitchMsOf(facts, at) {
	const channel = facts.channel;
	if (channel === void 0) return switchMsOf(scheduledCountdown(at, "deepseek-metered"));
	const rule = ruleOf(facts);
	if (rule !== void 0) return switchMsOf(scheduledCountdown(at, "deepseek-metered", effectiveRule(channel.source, rule)));
	if (OFFICIAL_SOURCE_RE.test(channel.source)) return switchMsOf(scheduledCountdown(at, "deepseek-metered"));
	return switchMsOf(scheduledCountdown(at, "deepseek-metered", effectiveRule(channel.source, {})));
}
/** 倒计时可能缺席（通道无窗口）——缺席时按「无切换点」处理（Infinity）。 */
function switchMsOf(countdown) {
	return countdown?.nextSwitchInMs ?? Infinity;
}
//#endregion
//#region lib/types/task-queue.js
/**
* Durable off-peak FIFO task queue (issue #106, new-host capability preview).
*
* Safety contract: tasks START only in the DeepSeek off-peak window; an admitted
* turn is never cancelled at the next peak. Failed/unknown outcomes never auto-
* retry. A file lock + owner lease prevents two DSH instances sharing DSH_HOME
* from submitting the same task. Prompts are persisted with mode 0600.
*/
const QUEUE_VERSION = 1;
const MAX_TASKS = 100;
const MAX_QUEUED = 50;
const MAX_PROMPT_LENGTH = 32e3;
/** 会话 id 长度上限（宿主的 id 是 uuid；超长的入参一律当作没有来源会话）。 */
const MAX_SESSION_ID_LENGTH = 200;
/** 会话列表读面的超时（毫秒）：拿不到就降级新建会话，不让队列卡住。 */
const SESSION_LIST_TIMEOUT_MS = 1e4;
/** 目录是否落在某个项目内（相等或为其子目录）。 */
function isInsideDirectory(cwd, project) {
	if (project === "") return false;
	return cwd === project || cwd.startsWith(`${project}/`);
}
const LOCK_WAIT_MS = 5e3;
/**
* 锁年龄超过该值判为崩溃残留的孤儿锁。队列锁持锁期间只做本地
* read-mutate-write，毫秒级；没有活跃 writer 会合法持有 60s。
*/
const STALE_QUEUE_LOCK_MS = 6e4;
/**
* 锁等待超时判定（issue #163）。宿主 0.3.0 起抛 `FileLockError`（code
* `FILE_LOCK_TIMEOUT`）；0.1.2 ~ 0.2.x 只抛普通 Error，只能退回消息匹配
* （所有受支持版本的消息都含 `timed out waiting for the writer lock`）。
*/
function isLockTimeoutError(error) {
	if (!(error instanceof Error)) return false;
	if (error.code === "FILE_LOCK_TIMEOUT") return true;
	return error.message.includes("timed out waiting for the writer lock");
}
/**
* 队列锁等待超时后的孤儿锁自愈（issue #163）：仅当锁文件年龄超过
* STALE_QUEUE_LOCK_MS 才清理，避免误删慢 writer 的活跃锁。
* @param queuePath - 队列文件路径（锁为其 `.lock` 兄弟文件）。
* @returns 是否清理了孤儿锁；false = 锁已消失或太新鲜，调用方上抛原错误。
*/
async function reclaimStaleQueueLock(queuePath) {
	const lockPath = `${queuePath}.lock`;
	let ageMs;
	try {
		ageMs = Date.now() - (await lstat(lockPath)).mtimeMs;
	} catch {
		return false;
	}
	if (ageMs < STALE_QUEUE_LOCK_MS) return false;
	console.warn(`[usage-billing] 队列锁已存在 ${Math.round(ageMs / 1e3)}s（崩溃残留），清理后重试：${lockPath}`);
	await rm(lockPath, { force: true });
	return true;
}
const LEASE_MS = 45e3;
const HEARTBEAT_MS = 15e3;
const OPTIONS_CACHE_MS = 6e4;
var TaskQueueError = class extends Error {
	status;
	constructor(message, status = 400) {
		super(message);
		this.status = status;
		this.name = "TaskQueueError";
	}
};
function messageOf(error) {
	return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}
function isTerminal(status) {
	return status === "completed" || status === "failed";
}
function validStoredTask(value) {
	if (value === null || typeof value !== "object") return false;
	const task = value;
	return typeof task.id === "string" && task.id !== "" && typeof task.prompt === "string" && task.prompt.trim() !== "" && task.prompt.length <= MAX_PROMPT_LENGTH && typeof task.cwd === "string" && isAbsolute(task.cwd) && typeof task.provider === "string" && task.provider !== "" && typeof task.model === "string" && task.model !== "" && typeof task.createdAt === "number" && Number.isFinite(task.createdAt) && [
		"queued",
		"starting",
		"running",
		"completed",
		"failed"
	].includes(task.status ?? "") && (task.sessionId === void 0 || typeof task.sessionId === "string") && (task.sourceSessionId === void 0 || typeof task.sourceSessionId === "string") && (task.reuseSource === void 0 || typeof task.reuseSource === "boolean") && (task.fallbackReason === void 0 || typeof task.fallbackReason === "string") && (task.owner === void 0 || typeof task.owner === "string") && (task.leaseUntil === void 0 || typeof task.leaseUntil === "number");
}
function publicTask(task) {
	const { owner: _owner, leaseUntil: _leaseUntil, ...pub } = task;
	return pub;
}
/** The host API is an optional capability; absence never blocks plugin startup. */
function usableController(value, hasCatalogFallback) {
	if (value === void 0) return void 0;
	if (![
		"create",
		"selectModel",
		"prompt",
		"follow"
	].every((key) => typeof value[key] === "function")) return;
	return typeof value.modelCatalog === "function" || hasCatalogFallback ? value : void 0;
}
var TaskQueueEngine = class {
	options;
	now;
	createId;
	ownerId;
	pollMs;
	timer;
	heartbeat;
	taskAbort;
	stopped = true;
	pumping = false;
	/**
	* 模型目录缓存（issue #143）。
	*
	* 只缓存**目录事实**（候选清单与根因），**不缓存档位**——档位随时间变化，
	* 缓存 60 秒会让面板显示过期的「距高峰还有 N 分钟」。每次快照现算档位。
	*/
	modelCache;
	constructor(options) {
		this.options = options;
		this.now = options.now ?? Date.now;
		this.createId = options.createId ?? randomUUID;
		this.ownerId = options.ownerId ?? randomUUID();
		this.pollMs = options.pollMs ?? 15e3;
	}
	start() {
		if (!this.stopped) return;
		this.stopped = false;
		this.timer = setInterval(() => {
			this.pump();
		}, this.pollMs);
		this.timer.unref();
		this.pump();
	}
	stop() {
		this.stopped = true;
		if (this.timer !== void 0) clearInterval(this.timer);
		if (this.heartbeat !== void 0) clearInterval(this.heartbeat);
		this.timer = void 0;
		this.heartbeat = void 0;
		this.taskAbort?.abort();
	}
	async snapshot(refreshModels = false) {
		const controller = usableController(this.options.getController(), this.options.resolveModelCatalog !== void 0);
		const workspaces = this.options.getWorkspaces();
		const unresolved = workspaces.length === 0 ? this.options.getUnresolvedWorkspaces?.() ?? 0 : 0;
		const base = {
			supported: controller !== void 0,
			tasks: (await this.readDocument()).tasks.map(publicTask),
			workspaces,
			...unresolved > 0 ? { unresolvedWorkspaces: unresolved } : {}
		};
		if (controller === void 0) return {
			...base,
			...this.officialBand(),
			models: []
		};
		try {
			const options = await this.modelOptions(controller, refreshModels);
			return {
				...base,
				...this.bandOf(options),
				...options
			};
		} catch (error) {
			return {
				...base,
				...this.officialBand(),
				models: [],
				optionsError: messageOf(error)
			};
		}
	}
	async summary() {
		const document = await this.readDocument();
		return {
			supported: usableController(this.options.getController(), this.options.resolveModelCatalog !== void 0) !== void 0,
			...this.bandOf(this.modelCache === void 0 ? void 0 : this.modelOptionsOf(this.modelCache)),
			queuedCount: document.tasks.filter((task) => task.status === "queued").length
		};
	}
	/** 官方全局档位（无候选时的兜底口径，与旧行为逐字一致）。 */
	officialBand() {
		const countdown = channelCountdown(this.now(), "deepseek-metered");
		return {
			tier: tierAt(this.now()),
			nextSwitchInMs: countdown?.nextSwitchInMs ?? 0
		};
	}
	/**
	* 档位按**默认候选模型**判定（issue #143）。
	*
	* 候选为空 → 回落到官方全局档位（没有可判的来源）；默认模型不在候选内
	* （宿主默认路由未配峰谷价）→ 用第一个候选。摘要接口不探测模型目录，
	* 因此复用已缓存的候选；缓存为空时同样回落到官方全局档位。
	*/
	bandOf(options) {
		const models = options?.models ?? [];
		if (models.length === 0) return this.officialBand();
		const defaultModel = options?.defaultModel;
		const selected = defaultModel !== void 0 && models.some((model) => model.provider === defaultModel.provider && model.id === defaultModel.model) ? defaultModel : {
			provider: models[0].provider,
			model: models[0].id
		};
		const now = this.now();
		return {
			tier: this.tierOfTask(selected.provider, selected.model, now),
			nextSwitchInMs: this.nextSwitchMsOfTask(selected.provider, selected.model, now)
		};
	}
	async enqueue(input) {
		await this.enqueueMany([input]);
	}
	/** Validate the whole batch before one locked append: no partially admitted import. */
	async enqueueMany(inputs) {
		const controller = usableController(this.options.getController(), this.options.resolveModelCatalog !== void 0);
		if (controller === void 0) throw new TaskQueueError("this host does not provide Session task control", 409);
		if (!Array.isArray(inputs) || inputs.length === 0) throw new TaskQueueError("at least one task is required");
		if (inputs.length > MAX_QUEUED) throw new TaskQueueError("too many active queue items", 409);
		const workspaces = this.options.getWorkspaces();
		const { models } = await this.modelOptions(controller, true);
		const validated = inputs.map((input, index) => {
			try {
				if (input === null || typeof input !== "object" || Array.isArray(input)) throw new TaskQueueError("task must be a JSON object");
				const { prompt, cwd, provider, model } = input;
				if (typeof prompt !== "string" || prompt.trim() === "") throw new TaskQueueError("prompt is required");
				if (prompt.length > MAX_PROMPT_LENGTH) throw new TaskQueueError("prompt is too long");
				if (typeof cwd !== "string" || !isAbsolute(cwd)) throw new TaskQueueError("a valid workspace is required");
				if (!workspaces.some((workspace) => workspace.path === cwd)) throw new TaskQueueError("workspace is no longer available", 409);
				if (typeof provider !== "string" || typeof model !== "string") throw new TaskQueueError("model is required");
				if (!models.some((candidate) => candidate.provider === provider && candidate.id === model)) throw new TaskQueueError("select an available DeepSeek time-of-day model", 409);
				const sourceSessionId = typeof input.sourceSessionId === "string" && input.sourceSessionId.trim() !== "" && input.sourceSessionId.length <= MAX_SESSION_ID_LENGTH ? input.sourceSessionId : void 0;
				return {
					prompt,
					cwd,
					provider,
					model,
					sourceSessionId,
					reuseSource: input.reuseSource === true && sourceSessionId !== void 0
				};
			} catch (error) {
				if (inputs.length > 1 && error instanceof TaskQueueError) throw new TaskQueueError(`task ${String(index + 1)}: ${error.message}`, error.status);
				throw error;
			}
		});
		await this.update((tasks) => {
			if (tasks.filter((task) => !isTerminal(task.status)).length + validated.length > MAX_QUEUED) throw new TaskQueueError("too many active queue items", 409);
			const createdAt = this.now();
			for (const input of validated) tasks.push({
				id: this.createId(),
				...input,
				status: "queued",
				createdAt
			});
		});
		this.pump();
	}
	async remove(id) {
		await this.update((tasks) => {
			const index = tasks.findIndex((task) => task.id === id);
			if (index < 0) throw new TaskQueueError("queue item not found", 404);
			const task = tasks[index];
			if (!isTerminal(task.status) && task.status !== "queued") throw new TaskQueueError("an admitted task cannot be removed; open its Session to review it", 409);
			tasks.splice(index, 1);
		});
	}
	async clearFinished() {
		await this.update((tasks) => {
			for (let i = tasks.length - 1; i >= 0; i -= 1) if (isTerminal(tasks[i].status)) tasks.splice(i, 1);
		});
	}
	async modelOptions(controller, refresh = false) {
		if (!refresh && this.modelCache !== void 0 && this.now() - this.modelCache.at < OPTIONS_CACHE_MS) return this.modelOptionsOf(this.modelCache);
		const catalog = controller.modelCatalog !== void 0 ? await controller.modelCatalog() : this.options.resolveModelCatalog !== void 0 ? await this.options.resolveModelCatalog() : {
			groups: [],
			default: void 0
		};
		const candidates = [];
		let officialRoute = false;
		let otherRouteWithPeakModel = false;
		for (const group of catalog.groups) {
			const channel = this.options.resolveRouteChannel?.(group.id);
			const official = group.id === DEEPSEEK_PLATFORM_ROUTE;
			if (official) officialRoute = true;
			if (!official && channel === void 0) continue;
			for (const model of group.models) {
				if (rateChannelOf(model.id, false) !== "deepseek-metered") continue;
				if (!official) otherRouteWithPeakModel = true;
				if (!official && !this.hasPeakRule(channel.source, resolveCatalogKey(model.id))) continue;
				candidates.push({
					provider: group.id,
					providerName: group.name,
					id: model.id,
					name: model.name,
					saving: official ? "cash" : channel.saving
				});
			}
		}
		const blockedReason = candidates.length > 0 ? void 0 : officialRoute && !otherRouteWithPeakModel ? "no-official-model" : otherRouteWithPeakModel ? "no-scheduled-model" : "no-official-route";
		const candidate = catalog.default;
		const defaultModel = candidate === void 0 ? void 0 : {
			provider: candidate.provider,
			model: candidate.model
		};
		this.modelCache = {
			at: this.now(),
			candidates,
			defaultModel,
			blockedReason
		};
		return this.modelOptionsOf(this.modelCache);
	}
	/** 缓存的目录事实 + 现算的档位 → 快照用的候选清单。 */
	modelOptionsOf(cache) {
		return {
			models: cache.candidates.map((entry) => this.decorateModel(entry)),
			defaultModel: cache.defaultModel,
			blockedReason: cache.blockedReason
		};
	}
	/**
	* 候选模型 + 它当前所处的档位（issue #143）。
	*
	* 档位按**该候选自己的来源**判定——不同来源可能同一时刻处于不同档位，
	* 逐候选给出，界面才能对所选模型说准话。
	*/
	decorateModel(entry) {
		const now = this.now();
		return {
			...entry,
			tier: this.tierOfTask(entry.provider, entry.id, now),
			nextSwitchInMs: this.nextSwitchMsOfTask(entry.provider, entry.id, now)
		};
	}
	/**
	* 用户是否为该来源 × 模型配了峰谷时段（issue #143）。
	*
	* 这是**用户显式声明「这个来源有峰谷分时」**的信号——与峰谷设置页同一份
	* 数据。订阅通道（如 `dsh-opencode-go`）的倍率表在厂商侧，插件无从探测；
	* 用户配了时段就说明他知道这个通道的分时规则，队列据此放行并按它排程。
	*
	* 注意判定键与峰谷设置页一致：`scheduleKey(source, 目录键)`——用**目录键**
	* （`resolveCatalogKey` 归一后）而非宿主原始模型 id，否则同一个模型在两处
	* 会对不上（#125 的同类坑）。
	*/
	hasPeakRule(source, catalogKey) {
		const schedule = this.options.resolvePeakSchedule?.();
		if (schedule === void 0) return false;
		return schedule.models[scheduleKey(source, catalogKey)] !== void 0;
	}
	/**
	* 某条路由 × 某个模型此刻处于哪一档（issue #143：按来源判档）。
	*
	* 用户为该来源 × 模型配了时段就用它；没配时官方来源走全局窗口（含中国
	* 节假日），订阅来源走厂商倍率窗口（不含中国节假日——订阅厂商的倍率表里
	* 没有这一项）。
	*/
	tierOfTask(provider, model, at) {
		return tierOf({
			channel: this.options.resolveRouteChannel?.(provider),
			schedule: this.options.resolvePeakSchedule?.(),
			catalogKey: resolveCatalogKey(model)
		}, at);
	}
	/** 某条路由 × 某个模型距下一次档位切换还有多久。 */
	nextSwitchMsOfTask(provider, model, at) {
		return nextSwitchMsOf({
			channel: this.options.resolveRouteChannel?.(provider),
			schedule: this.options.resolvePeakSchedule?.(),
			catalogKey: resolveCatalogKey(model)
		}, at);
	}
	async pump() {
		if (this.stopped || this.pumping) return;
		this.pumping = true;
		try {
			await this.recoverExpired();
			if (this.stopped) return;
			if (usableController(this.options.getController(), this.options.resolveModelCatalog !== void 0) === void 0) return;
			const task = await this.claimNext();
			if (task !== void 0) await this.execute(task);
		} catch (error) {
			if (!this.stopped) console.warn("[usage-billing] task queue pump failed:", error);
		} finally {
			this.pumping = false;
		}
	}
	/**
	* 领取下一个可执行的任务（issue #143：按来源判档）。
	*
	* 档位闸门落在**任务自己**的来源 × 模型上，而不是全局单一窗口——不同来源
	* 可能同一时刻处于不同档位（订阅通道的倍率窗口与官方窗口不一定重合），
	* 逐任务判定才能让「现在能跑的那一路」先跑。全局闸门会让所有任务一起等。
	*
	* FIFO 语义保持不变：按入队顺序找**第一个**当前处于低谷的任务。
	*/
	async claimNext() {
		let claimed;
		const now = this.now();
		await this.update((tasks) => {
			const task = tasks.find((candidate) => candidate.status === "queued" && this.tierOfTask(candidate.provider, candidate.model, now) === "offPeak");
			if (task === void 0) return;
			const next = {
				...task,
				status: "starting",
				owner: this.ownerId,
				leaseUntil: this.now() + LEASE_MS,
				startedAt: this.now(),
				error: void 0
			};
			claimed = next;
			tasks[tasks.indexOf(task)] = next;
		});
		return claimed;
	}
	async recoverExpired() {
		await this.update((tasks) => {
			for (let i = 0; i < tasks.length; i += 1) {
				const task = tasks[i];
				if (task.status !== "starting" && task.status !== "running" || (task.leaseUntil ?? 0) > this.now()) continue;
				tasks[i] = {
					...task,
					status: "failed",
					finishedAt: this.now(),
					owner: void 0,
					leaseUntil: void 0,
					error: "execution result is unconfirmed after the queue owner stopped; review the Session before retrying"
				};
			}
		});
	}
	async execute(claimed) {
		if (this.stopped) {
			await this.requeue(claimed.id);
			return;
		}
		const controller = usableController(this.options.getController(), this.options.resolveModelCatalog !== void 0);
		if (controller === void 0) {
			await this.finish(claimed.id, "failed", "host Session task control disappeared before start");
			return;
		}
		this.taskAbort = new AbortController();
		const heartbeat = setInterval(() => {
			this.renewLease(claimed.id);
		}, HEARTBEAT_MS);
		heartbeat.unref();
		this.heartbeat = heartbeat;
		try {
			if (!this.options.getWorkspaces().some((workspace) => workspace.path === claimed.cwd)) throw new TaskQueueError("workspace is no longer available", 409);
			if (this.tierOfTask(claimed.provider, claimed.model, this.now()) !== "offPeak") {
				await this.requeue(claimed.id);
				return;
			}
			const reuse = await this.resolveSourceSession(claimed, controller);
			let sessionId;
			if (reuse.ok) sessionId = reuse.sessionId;
			else {
				if (reuse.reason !== void 0) {
					if (!await this.patch(claimed.id, { fallbackReason: reuse.reason })) return;
				}
				const { models: availableModels } = await this.modelOptions(controller, true);
				if (!availableModels.some((model) => model.provider === claimed.provider && model.id === claimed.model)) throw new TaskQueueError("the selected DeepSeek model is no longer available", 409);
				sessionId = (await this.createGroupedSession(controller, claimed.cwd)).sessionId;
			}
			const sessionPatch = { sessionId };
			if (reuse.ok) sessionPatch.fallbackReason = void 0;
			if (!await this.patch(claimed.id, sessionPatch)) return;
			if (!reuse.ok) await controller.selectModel({
				sessionId,
				provider: claimed.provider,
				model: claimed.model
			});
			if (this.tierOfTask(claimed.provider, claimed.model, this.now()) !== "offPeak") {
				await this.requeue(claimed.id);
				return;
			}
			if (!await this.patch(claimed.id, { leaseUntil: this.now() + LEASE_MS })) return;
			const frames = controller.follow({ address: {
				kind: "session",
				sessionId
			} }, this.taskAbort.signal);
			const requestId = this.createId();
			await controller.prompt({
				requestId,
				sessionId,
				mode: "queue",
				content: [{
					type: "text",
					text: claimed.prompt
				}]
			}, new AbortController().signal);
			await this.patch(claimed.id, {
				status: "running",
				leaseUntil: this.now() + LEASE_MS
			});
			const outcome = await this.watch(frames, String(requestId));
			if (outcome !== void 0) await this.finish(claimed.id, outcome.status, outcome.error);
		} catch (error) {
			if (!this.stopped) await this.finish(claimed.id, "failed", messageOf(error));
		} finally {
			clearInterval(heartbeat);
			if (this.heartbeat === heartbeat) this.heartbeat = void 0;
			this.taskAbort?.abort();
			this.taskAbort = void 0;
		}
	}
	/**
	* issue #118：判断来源会话能否续跑。不能就给出降级原因（写进卡片）。
	*
	* 判据来自 issue 的安全边界：来源会话已删除 / 正在跑别的轮次 / 工作区变了时，
	* 回退为新建会话，不要往用户正在使用的会话里硬塞一轮。另外子智能体会话与
	* 归档会话也不能复用——前者归属子智能体路由，后者轮次会以 blocked 结束、
	* 看起来跑了其实没跑。
	*/
	async resolveSourceSession(claimed, controller) {
		if (claimed.reuseSource !== true) return { ok: false };
		const sourceSessionId = claimed.sourceSessionId;
		if (sourceSessionId === void 0) return { ok: false };
		const list = controller.list;
		if (typeof list !== "function") return {
			ok: false,
			reason: "this host cannot inspect Sessions"
		};
		let items;
		try {
			items = (await list.call(controller, {}, AbortSignal.timeout(SESSION_LIST_TIMEOUT_MS)))?.items ?? [];
		} catch (error) {
			return {
				ok: false,
				reason: `source session lookup failed: ${messageOf(error)}`
			};
		}
		const summary = items.find((item) => item.sessionId === sourceSessionId);
		if (summary === void 0) return {
			ok: false,
			reason: "source session no longer exists"
		};
		if (summary.origin === "subagent") return {
			ok: false,
			reason: "source session belongs to a subagent"
		};
		const archived = this.options.getWorkspaceContext?.()?.archivedSessionIds;
		if (archived !== void 0 && archived.includes(sourceSessionId)) return {
			ok: false,
			reason: "source session is archived"
		};
		if (summary.running === true) return {
			ok: false,
			reason: "source session is busy"
		};
		const project = typeof summary.cwd === "string" ? summary.cwd : void 0;
		if (project !== void 0 && !isInsideDirectory(claimed.cwd, project)) return {
			ok: false,
			reason: "source session working directory changed"
		};
		return {
			ok: true,
			sessionId: sourceSessionId
		};
	}
	/**
	* 新建会话：cwd 恰好等于某个工作区时用 create({ workspaceId })，让宿主把会话挂进
	* 该工作区——create({ cwd }) 从不归组，这正是队列会话在侧栏里没有分组的原因。
	* 两者互斥：带 workspaceId 时不能再带 cwd。
	*/
	async createGroupedSession(controller, cwd) {
		const workspaceId = this.options.getWorkspaceContext?.()?.workspaceIdOfPath(cwd);
		if (workspaceId !== void 0) try {
			return await controller.create({ workspaceId });
		} catch (error) {
			console.warn("[usage-billing] task queue workspace Session creation failed:", error);
		}
		return await controller.create({ cwd });
	}
	async watch(frames, requestId) {
		let admitted = false;
		for await (const raw of frames) {
			const frame = raw;
			if (frame.type !== "event" || frame.event === void 0) continue;
			if (frame.event.type === "user/message") {
				const data = frame.event.data;
				if (data.source?.kind === "user" && data.source.rpcId === requestId) admitted = true;
				continue;
			}
			if (!admitted || frame.event.type !== "turn/end") continue;
			const data = frame.event.data;
			const kind = data.reason?.kind;
			if (kind === "completed") return { status: "completed" };
			return {
				status: "failed",
				error: data.reason?.error?.message ?? `task turn ended: ${kind ?? "unknown"}`
			};
		}
		return this.stopped ? void 0 : {
			status: "failed",
			error: "execution result is unconfirmed; review the Session"
		};
	}
	async renewLease(id) {
		try {
			await this.patch(id, { leaseUntil: this.now() + LEASE_MS });
		} catch (error) {
			console.warn("[usage-billing] task queue lease renewal failed:", error);
		}
	}
	async requeue(id) {
		await this.patch(id, {
			status: "queued",
			owner: void 0,
			leaseUntil: void 0,
			startedAt: void 0,
			sessionId: void 0,
			fallbackReason: void 0
		});
	}
	async finish(id, status, error) {
		await this.patch(id, {
			status,
			error,
			finishedAt: this.now(),
			owner: void 0,
			leaseUntil: void 0
		});
	}
	async patch(id, patch) {
		let applied = false;
		await this.update((tasks) => {
			const index = tasks.findIndex((task) => task.id === id);
			if (index < 0) return;
			const task = tasks[index];
			if (task.owner !== this.ownerId) return;
			tasks[index] = {
				...task,
				...patch
			};
			applied = true;
		});
		return applied;
	}
	async update(mutate) {
		await mkdir(dirname(this.options.filePath), {
			recursive: true,
			mode: 448
		});
		const commit = async () => {
			const { document, rawMain } = await this.readDocumentWithRaw();
			const tasks = [...document.tasks];
			mutate(tasks);
			while (tasks.length > MAX_TASKS) {
				const index = tasks.findIndex((task) => isTerminal(task.status));
				if (index < 0) break;
				tasks.splice(index, 1);
			}
			if (JSON.stringify(tasks) === JSON.stringify(document.tasks)) return;
			if (rawMain !== void 0) await writeFileAtomic(`${this.options.filePath}.bak`, rawMain, {
				mode: 384,
				dirMode: 448
			});
			const next = {
				version: QUEUE_VERSION,
				tasks
			};
			await writeFileAtomic(this.options.filePath, JSON.stringify(next), {
				mode: 384,
				dirMode: 448
			});
		};
		try {
			await withFileLock(this.options.filePath, commit, { waitMs: LOCK_WAIT_MS });
		} catch (error) {
			if (!isLockTimeoutError(error)) throw error;
			if (!await reclaimStaleQueueLock(this.options.filePath)) throw error;
			await withFileLock(this.options.filePath, commit, { waitMs: LOCK_WAIT_MS });
		}
	}
	async readDocument() {
		return (await this.readDocumentWithRaw()).document;
	}
	async readDocumentWithRaw() {
		let sawFile = false;
		for (const path of [this.options.filePath, `${this.options.filePath}.bak`]) try {
			const raw = await readFile(path, "utf8");
			sawFile = true;
			const parsed = JSON.parse(raw);
			if (parsed.version !== QUEUE_VERSION || !Array.isArray(parsed.tasks) || !parsed.tasks.every(validStoredTask)) continue;
			return {
				document: {
					version: QUEUE_VERSION,
					tasks: parsed.tasks
				},
				...path === this.options.filePath ? { rawMain: raw } : {}
			};
		} catch (error) {
			if (error.code !== "ENOENT") sawFile = true;
		}
		if (sawFile) throw new Error("task queue persistence is unreadable");
		return { document: {
			version: QUEUE_VERSION,
			tasks: []
		} };
	}
};
//#endregion
//#region lib/types/routes/task-queue.js
/** Loopback-only GET/POST /api/billing/task-queue (issue #106). */
const BODY_LIMIT = 10485760;
const JSON_HEADERS = {
	"content-type": "application/json; charset=utf-8",
	"cache-control": "no-store"
};
function send(res, status, body) {
	res.writeHead(status, JSON_HEADERS);
	res.end(JSON.stringify(body));
}
function registerTaskQueueRoute(ctx, deps) {
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/api/billing/task-queue",
		...ANONYMOUS_ROUTE_AUTH,
		handler: async (req, res) => {
			if (!guardLoopback(req, res, deps.trustedHosts)) return;
			if (req.method !== "GET" && req.method !== "POST") {
				send(res, 405, { error: "method not allowed" });
				return;
			}
			if (req.method === "POST") {
				if (!isLoopbackOrigin(req.headers.origin, deps.trustedHosts)) {
					send(res, 403, { error: "forbidden: loopback only" });
					return;
				}
				if (!(req.headers["content-type"] ?? "").toLowerCase().includes("application/json")) {
					send(res, 415, { error: "unsupported content-type" });
					return;
				}
			}
			try {
				if (req.method === "GET") {
					const refresh = new URL(req.url ?? "", "http://127.0.0.1").searchParams.get("refresh") === "1";
					send(res, 200, await deps.engine.snapshot(refresh));
					return;
				}
				const chunks = [];
				let bytes = 0;
				for await (const chunk of req) {
					const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
					bytes += buffer.byteLength;
					if (bytes > BODY_LIMIT) {
						send(res, 413, { error: "body too large" });
						return;
					}
					chunks.push(buffer);
				}
				let input;
				try {
					const body = Buffer.concat(chunks).toString("utf8");
					const parsed = JSON.parse(body === "" ? "{}" : body);
					if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new TaskQueueError("request body must be a JSON object");
					input = parsed;
				} catch (error) {
					if (error instanceof TaskQueueError) throw error;
					throw new TaskQueueError("malformed JSON body");
				}
				switch (input.action) {
					case "enqueue":
						await deps.engine.enqueue(input);
						break;
					case "enqueueMany":
						if (!Array.isArray(input.tasks)) throw new TaskQueueError("tasks must be an array");
						await deps.engine.enqueueMany(input.tasks);
						break;
					case "remove":
						if (typeof input.id !== "string" || input.id === "") throw new TaskQueueError("queue item id is required");
						await deps.engine.remove(input.id);
						break;
					case "clearFinished":
						await deps.engine.clearFinished();
						break;
					default: throw new TaskQueueError("unknown queue action");
				}
				send(res, 200, {
					ok: true,
					snapshot: await deps.engine.snapshot()
				});
			} catch (error) {
				send(res, error instanceof TaskQueueError ? error.status : 503, { error: error instanceof Error ? error.message.slice(0, 300) : "queue operation failed" });
			}
		}
	}), "usage-billing: task queue route");
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/api/billing/task-queue-summary",
		...ANONYMOUS_ROUTE_AUTH,
		handler: async (req, res) => {
			if (!guardLoopback(req, res, deps.trustedHosts)) return;
			if (req.method !== "GET") {
				send(res, 405, { error: "method not allowed" });
				return;
			}
			try {
				send(res, 200, await deps.engine.summary());
			} catch {
				send(res, 503, { error: "queue summary unavailable" });
			}
		}
	}), "usage-billing: task queue summary route");
}
//#endregion
//#region lib/types/queue-route-channel.js
/**
* 低谷队列的路由 → 来源桶 + 「省什么」解析（issue #143 第二轮修复）。
*
* 背景（报告者 2026-12-07 实测）：v1.8.15 的 `resolveRouteChannel` 只读
* `llm-pi-ai` 路由表（`readPiAiProviderRoutes`）——插件注册通道（如
* `dsh-opencode-go`）不在该表里，`siteRefOf` 落 `{kind:'unknown'}`，通道解析
* 返回 undefined，引擎里 `if (!official && channel === undefined) continue`
* 把整条路由跳过：峰谷设置页写下的 `direct:dsh-opencode-go` 规则队列永远查
* 不到 → `blockedReason: 'no-scheduled-model'`，即「配置了、页面上看得到、
* 队列不认」。
*
* 修复口径 = 峰谷发现页同一套（`createScheduleModelDiscovery` 对
* `llm.listProviders()` 的每个 id 补 `views[id] = {}`）：llm-pi-ai 路由表
* 之外，宿主 llm registry 登记（`llm.listProviders()`）的路由按直连归位。
* 这样队列与峰谷设置页对同一条路由必然得出同一个来源桶——**同一件事不许
* 两处各写一套口径**。
*
* 「省什么」三档纪律不变（不猜）：
* - 官方按量通道（`deepseek-official`）省现金；
* - 订阅豁免集合成员省额度（`subscriptionProviders` 显式声明 / 基线正则）；
* - `site:`（中转站按量）省现金；其余（插件注册通道，插件认不出计费性质）
*   只声明「按你配置的时段排程」。
*/
/**
* 队列侧的路由 → 通道解析（issue #143）。
*
* 判定顺序与峰谷发现页逐字同口径：
* 1. 宿主内置官方按量通道（`deepseek-official`）不在 llm-pi-ai，恒按直连归位；
* 2. llm-pi-ai 路由表命中 → 按其 baseURL 归 `site:` / `direct`；
* 3. 表里没有但宿主 llm registry 登记 → 按直连归位（与发现页的 views fill
*    一致）；
* 4. 都不是 → unknown，返回 undefined（引擎 fail-closed 跳过）。
*/
function queueRouteChannel(route, inputs) {
	if (route === "deepseek-official") return {
		source: `direct:${route}`,
		saving: "cash"
	};
	const ref = siteRefOf(route, !Object.hasOwn(inputs.piViews, route) && inputs.registeredIds.has(route) ? {
		...inputs.piViews,
		[route]: {}
	} : inputs.piViews, { subscription: inputs.subscription });
	if (ref.kind === "unknown") return void 0;
	const source = siteBucketKey(ref);
	if (source === "unknown") return void 0;
	if (inputs.subscription) return {
		source,
		saving: "quota"
	};
	return {
		source,
		saving: source.startsWith("site:") ? "cash" : "schedule"
	};
}
//#endregion
//#region lib/types/client/usage-billing-settings.js
/** 设置命名空间 id（小写 kebab-case）。 */
const BILLING_SETTINGS_NAMESPACE = "ui-usage-billing";
/** 该命名空间下用户可编辑的字段名。 */
const ENABLE_USAGE_STATS_TOOL_FIELD = "enableUsageStatsTool";
//#endregion
//#region lib/types/config.js
/**
* Plugin configuration（v1.5.2 抽出）：UsageBillingConfig 原本声明在 src/index.ts
* 顶部，src/index.ts 收缩为装配器后被 src/routes/usage-stats.ts 等路由文件
* 引用（作为 Deps 类型签名），把它单独放这里让 route 文件能从 src/ 根 import。
* 仍由 src/index.ts 的 apply(ctx, config) 消费：路由层只通过 Deps 拿到它，
* 不直接构造。
*
* ⚠️ Config 运行时 schema 必须经 src/index.ts re-export（issue #98）：宿主
* dsh-settings@0.2.1-rc.2 的 settings.update 写回要求本插件条目在 loader fiber
* 上有 `Config` schema（`entry.fiber.runtime.Config` 且带 toJSON），缺失时抛
* `No configurable plugin entry`——v1.6.0 拆分时把 schema 退化成纯类型，「注入
* 用量查询」开关随之失效（#80 方案的回归）。schemastery 非 strict object 会
* merge 未声明键，其余 config 字段（statsPath / routeAliases 等）不受影响。
*/
/**
* 宿主侧条目 config schema（#80 / #98）：宿主 0.1.7+ 的设置系统据此把
* `enableUsageStatsTool` 投影为 volatile 引用（设置写入即时反映 + 写回走
* settings.update）。**必须**经 src/index.ts re-export 给 loader——宿主从插件
* 运行时模块的 `Config` 导出发现它；只声明类型等于没有。schemastery 非 strict
* object 透传未声明键，其余 config 字段不受影响；未导出 Config 的旧宿主直接
* 把原始 config 交给 apply，普通布尔形态由读取端兼容。
*/
const Config = z.object({ [ENABLE_USAGE_STATS_TOOL_FIELD]: z.boolean().default(false).volatile() });
//#endregion
//#region lib/types/index.js
/**
* Usage billing surface plugin, node half.
*
* Serves `/api/billing/usage-stats`: real usage aggregated from every
* persisted session log (see `aggregate.ts`) — the browser dashboard reads it
* instead of showing an empty snapshot. Aggregation is stale-while-revalidate:
* requests get a short wait budget and fall back to the freshest persisted
* snapshot while a slow full fold keeps running in the background (a heavy
* user's first fold takes minutes and must not starve the single-process
* host's RPC). When `sessionPersistence` is unavailable (or aggregation
* fails), the configured `statsPath` / `DSH_USAGE_STATS` / conventional JSON
* file is served as a fallback, and a missing file answers `{ error }` so the
* dashboard shows zeros, never fabricated samples.
*/
const SETTINGS_NAMESPACE_PATTERN = /^[a-z][a-z0-9-]*$/;
/** 校验并透过合法命名空间 id；非法值 fail-loud（与上游原行为一致）。 */
function validateSettingsNamespace(value) {
	if (!SETTINGS_NAMESPACE_PATTERN.test(value)) throw new TypeError(`settings namespace "${value}" must match ${String(SETTINGS_NAMESPACE_PATTERN)}`);
	return value;
}
/** usage_stats 工具开关的设置命名空间 id（下端与 node 共用同一常量）。 */
const usageBillingSettingsNs = validateSettingsNamespace(BILLING_SETTINGS_NAMESPACE);
/** 该命名空间的 wire schema：`enableUsageStatsTool` 布尔，默认关闭（issue 诉求）。 */
const UsageBillingSettingsSchema = z.object({ [ENABLE_USAGE_STATS_TOOL_FIELD]: z.boolean().default(false) });
/** 实时定价的后台刷新间隔（毫秒）：汇率/模型价低频变化，6 小时一次足够。 */
/** 实时定价的后台刷新间隔（毫秒）：汇率/模型价低频变化，6 小时一次足够。 */
const PRICING_REFRESH_INTERVAL_MS = 216e5;
/** 启动后延迟全量折叠的默认时长（毫秒，issue #105）：冷phase内 /api/billing/*
*  只出账本轻文档（不读日志），到点后预热定时器照常完整折叠——UI 一加载的
*  轮询不再把全量折叠拉进启动关键路径。可用 config.replayDelayMs 覆盖；0 = 旧
*  行为（随到随折）。20 秒的取值：小账本用户只损失十几秒新鲜度，重账本用户的
*  启动高峰（插件加载/索引/首批会话写入）已经过去；配合聚合器的墙钟分片让出
*  （FOLD_SLICE_MS），折叠真跑起来时单片阻塞也被压在 ~8ms。
*/
const DEFAULT_REPLAY_DELAY_MS = 2e4;
/** 手写收窄（schemastery 不能当形状校验器，S-7）：非有限非负数字回落默认值。 */
function readReplayDelayMs(value) {
	if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
	return DEFAULT_REPLAY_DELAY_MS;
}
/** 订阅套餐额度缓存时长（毫秒）：上游配额 API 低频变化，5 分钟足够。 */
const SUBSCRIPTION_CACHE_MS = 3e5;
const BALANCE_CACHE_MS = 3e5;
/**
* 余额路由的总等待预算（毫秒）：超预算立刻回上一次成功的余额（stale 标记），
* 刷新在后台继续。取 8s——与上游单次查询超时（FETCH_TIMEOUT_MS）对齐：上游
* 真的不可达时多等没有意义，先把响应还给浏览器，别占着同源连接（issue #104）。
*/
const BALANCE_RESPONSE_BUDGET_MS = 8e3;
/**
* 订阅 / 中转站额度路由的总等待预算（毫秒）：与余额路由同口径（issue #104）。
* 上游额度接口不可达时（8s 超时 × 重试 ≈ 10~16s），响应被长期挂住会占满浏览器
* 的同源连接池——多标签页各挂一条即让宿主自己的资源请求排队，界面整体卡死。
*/
const QUOTA_RESPONSE_BUDGET_MS = 8e3;
/**
* 对账基线的最大可用年龄（毫秒）：超过则「今日官方费用」偏小，用它对账会
* 报假漂移——此时跳过本轮对账，等后台补算完成后再恢复（issue #104）。
* 取 5 分钟：与 usage-stats 的 30s 轮询 + 5 分钟快照节流同一量级。
*/
const RECONCILE_BASIS_MAX_AGE_MS = 3e5;
/** DeepSeek 余额查询的默认凭据引用（与宿主内置平台通道的默认引用一致）。 */
const DEFAULT_BALANCE_API_KEY_ENV = DEEPSEEK_PLATFORM_KEY_REF;
/**
* 本插件版本号：从包自身的 package.json 读取（单一来源），随 usage-stats
* 下发，供「设置 → 插件信息卡」展示。发布版 lib/index.js 相对包根解析。
*/
const PACKAGE_VERSION = createRequire(import.meta.url)("../package.json").version ?? "0.0.0";
/** 统计快照的落盘节流（毫秒）：快照只服务聚合失败回退与重启首屏（展示级
*  新鲜度即可），降到 5 分钟一次——原子写含上一版备份是两次全量 JSON 落盘，
*  重度用户快照上百 KB，跟随前端轮询 30 秒写一次纯属写放大。 */
const SNAPSHOT_INTERVAL_MS = 3e5;
/** usage-stats 响应的等待预算（毫秒）：聚合在此预算内完成就回实时数据，
*  超预算立即回最近快照（stale-while-revalidate），后台折叠继续跑。
*  轻量用户暖缓存下的聚合是毫秒级，预算几乎不会触发。 */
const RESPONSE_BUDGET_MS = 1500;
/** 鉴权失败告警冷却（毫秒）：同一 provider 在窗口内只提示一次，避免 30 秒轮询刷屏。 */
const AUTH_WARN_COOLDOWN_MS = 18e5;
/**
* 鉴权失败分类告警（P1-5）：余额 / 订阅查询返回 unauthorized 时，按
* `source:provider` 去重并冷却告警，提示检查 llm-pi-ai 里该 provider 的 apiKeyEnv。
*/
const authWarnedAt = /* @__PURE__ */ new Map();
function warnAuthOnce(source, provider, displayName) {
	const key = `${source}:${provider}`;
	const now = Date.now();
	const last = authWarnedAt.get(key);
	if (last !== void 0 && now - last < AUTH_WARN_COOLDOWN_MS) return;
	authWarnedAt.set(key, now);
	console.warn(`[usage-billing] ${displayName}（${provider}）鉴权失败：请检查 llm-pi-ai 设置中该 provider 的凭据环境变量是否正确/有效。`);
}
/** 锁等待上限：账本提交是毫秒级 read-render-commit，2s 已数倍于正常持锁时长。 */
const LEDGER_LOCK_WAIT_MS = 2e3;
/**
* 锁年龄超过该值判为崩溃残留的孤儿锁。正常持锁是毫秒级文件提交，没有活跃
* writer 会合法持有 60s；库层刻意不做年龄判定（它无法假设调用方的操作时长），
* 本调用方知道自己操作的上界，可以给出有依据的清理阈值。
*/
const STALE_LEDGER_LOCK_MS = 6e4;
/**
* 锁等待超时后的孤儿锁自愈（issue #48）：仅当锁文件年龄超过
* STALE_LEDGER_LOCK_MS 才清理，避免误删慢 writer 的活跃锁。
* @param ledgerPath - 账本文件路径（锁为其 `.lock` 兄弟文件）。
* @returns 是否清理了孤儿锁；false = 锁已消失或太新鲜，调用方上抛原错误。
*/
async function reclaimStaleLedgerLock(ledgerPath) {
	let ageMs;
	try {
		ageMs = Date.now() - (await lstat(`${ledgerPath}.lock`)).mtimeMs;
	} catch {
		return false;
	}
	if (ageMs < STALE_LEDGER_LOCK_MS) return false;
	console.warn(`[usage-billing] 账本锁已存在 ${Math.round(ageMs / 1e3)}s（崩溃残留），清理后重试：${ledgerPath}.lock`);
	await rm(`${ledgerPath}.lock`, { force: true });
	return true;
}
/**
* Create the atomic file-backed durable-ledger store. The previous complete file
* is retained as `.bak`; a malformed/missing main file falls back to that backup.
*/
function createFileUsageLedgerStore(ledgerPath) {
	return {
		async load() {
			for (const path of [ledgerPath, `${ledgerPath}.bak`]) try {
				const parsed = JSON.parse(await readFile(path, "utf8"));
				if (parsed !== null && typeof parsed === "object") {
					const candidate = parsed;
					if (candidate.version === 1 && Array.isArray(candidate.sessions)) return parsed;
				}
			} catch {
				swallowed("ledger-main-unreadable");
			}
		},
		async save(document) {
			await mkdir(dirname(ledgerPath), {
				recursive: true,
				mode: 448
			});
			const commit = async () => {
				let existing;
				let existingDoc;
				try {
					existing = await readFile(ledgerPath, "utf8");
					const parsed = JSON.parse(existing);
					if (parsed.version === 1 && Array.isArray(parsed.sessions)) existingDoc = parsed;
				} catch {
					existing = void 0;
				}
				if (existing !== void 0) await writeFileAtomic(`${ledgerPath}.bak`, existing, {
					mode: 384,
					dirMode: 448
				});
				const merged = existingDoc === void 0 ? document : mergeUsageLedgerDocuments(document, existingDoc);
				await writeFileAtomic(ledgerPath, JSON.stringify(merged), {
					mode: 384,
					dirMode: 448
				});
			};
			try {
				await withFileLock(ledgerPath, commit, { waitMs: LEDGER_LOCK_WAIT_MS });
			} catch (error) {
				if (!(error instanceof Error) || !error.message.includes("timed out waiting for the writer lock")) throw error;
				if (!await reclaimStaleLedgerLock(ledgerPath)) throw error;
				await withFileLock(ledgerPath, commit, { waitMs: LEDGER_LOCK_WAIT_MS });
			}
		}
	};
}
/** Required services: the web server, the persisted session log store, and user settings. */
const inject = [
	"webServer",
	"sessionPersistence",
	"credentials",
	"settings"
];
/** 读 llm-pi-ai 设置的 `providers` 字典（`<route> → { apiKeyEnv?, baseURL?, displayName? }`）。
*  余额与订阅查询复用同一份来源：部署为某个 provider 配一次，多 surface 共享。
* @param settings - the settings service (reads the llm-pi-ai namespace).
* @returns the providers dict; empty when the namespace is unreadable.
*/
async function readPiAiProviders(settings, requireSettings = false) {
	try {
		const providers = (settings.describe({ redactSecrets: true }).find((descriptor) => descriptor.ns === "llm-pi-ai")?.value)?.providers;
		const out = {};
		for (const [route, entry] of Object.entries(providers ?? {})) {
			if (entry === null || typeof entry !== "object") continue;
			const { apiKeyEnv, baseURL, displayName } = entry;
			const models = entry.models;
			out[route] = {
				...typeof apiKeyEnv === "string" ? { apiKeyEnv } : {},
				...typeof baseURL === "string" ? { baseURL } : {},
				...typeof displayName === "string" ? { displayName } : {},
				...Array.isArray(models) && models.length > 0 ? { hasModels: true } : {}
			};
		}
		return out;
	} catch {
		if (requireSettings) throw new Error("Relay settings unavailable");
		return {};
	}
}
/** Site buckets drop the route ID, so a site match needs a unique configured route. */
function uniqueSiteOrigins(providers) {
	const owners = /* @__PURE__ */ new Map();
	for (const [route, { baseURL }] of Object.entries(providers)) {
		if (!baseURL) continue;
		const origin = siteOriginOf(baseURL);
		if (!origin) continue;
		owners.set(origin, owners.has(origin) ? void 0 : route);
	}
	const origins = /* @__PURE__ */ new Map();
	for (const [origin, route] of owners) if (route !== void 0) origins.set(route, origin);
	return origins;
}
/** 同步读取 provider 路由的 baseURL 视图（中转站零配置发现来源）。
*  `settings.describe` 是同步调用，聚合器每次折叠取最新站点映射，无需缓存/过期。
*  注意：返回**全部可读路由**（baseURL 可选），聚合层据此区分「路由存在但无
*  baseURL=直连」与「路由已删除=未知路由」两种不同归属。
* @param settings - the settings service (reads the llm-pi-ai namespace).
* @returns `<route> → { baseURL? }`；命名空间不可读时返回空。
*/
function readPiAiProviderRoutes(settings) {
	return Object.fromEntries(Object.entries(readProfileInventory(settings).routes).map(([id, { baseURL }]) => [id, baseURL === void 0 ? {} : { baseURL }]));
}
function readScheduleProfiles(settings) {
	return Object.fromEntries(Object.entries(readProfileInventory(settings).routes).filter(([id]) => safeRouteId(id)));
}
function readProfileInventory(settings) {
	const routes = Object.create(null);
	try {
		const providers = (settings.describe({ redactSecrets: true }).find((d) => d.ns === "llm-pi-ai")?.value)?.providers;
		if (!providers || typeof providers !== "object" || Array.isArray(providers)) return {
			routes,
			complete: false
		};
		for (const [route, entry] of Object.entries(providers)) {
			if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
				routes[route] = { baseURL: "invalid" };
				continue;
			}
			const baseURL = entry.baseURL === void 0 || entry.baseURL === "" ? void 0 : typeof entry.baseURL === "string" ? safeSiteOrigin(entry.baseURL) || "invalid" : "invalid";
			routes[route] = {
				...baseURL === void 0 ? {} : { baseURL },
				...typeof entry.displayName === "string" ? { displayName: entry.displayName } : {},
				...Array.isArray(entry.models) ? { models: entry.models } : {}
			};
		}
		return {
			routes,
			complete: true
		};
	} catch {
		return {
			routes,
			complete: false
		};
	}
}
/**
* 读取宿主 llm 注册表里「已注册 adapter」的 provider id（issue #91）。
*
* 必须经 `ctx.get('llm')`，**不能**用属性访问 `ctx.llm`：cordis 的服务代理要求
* 服务名出现在插件 `inject` 里，否则抛 `cannot get property "llm" without inject`
* ——1.4.31 把这个异常吞掉后退化成空集合，结果是「修复发版了但完全不生效」且无任何
* 可观察信号（issue #91 follow-up）。本函数把「读不到」与「读到了空集合」都显式
* 回报给调用方，让上层能告警而不是静默降级。
* @param get - 宿主上下文的 `get(name)` 访问器（cordis 的免 inject 读取口）。
* @returns `ids` = 已注册 provider id 集合（读不到时为空集）；
*  `reason` = 读取失败或结果不可用的原因；成功时缺省。
*/
function readRegisteredProviderIds(get) {
	if (typeof get !== "function") return {
		ids: /* @__PURE__ */ new Set(),
		reason: "the host context exposes no get() accessor"
	};
	try {
		const llm = get("llm");
		if (llm === void 0) return {
			ids: /* @__PURE__ */ new Set(),
			reason: "the host llm service is not registered"
		};
		if (typeof llm.listProviders !== "function") return {
			ids: /* @__PURE__ */ new Set(),
			reason: "the host llm service exposes no listProviders()"
		};
		const providers = llm.listProviders();
		if (!Array.isArray(providers)) return {
			ids: /* @__PURE__ */ new Set(),
			reason: "the host llm registry returned an invalid list"
		};
		if (providers.length === 0) return {
			ids: /* @__PURE__ */ new Set(),
			reason: "the host llm registry reports no registered providers",
			partial: false
		};
		const ids = /* @__PURE__ */ new Set();
		let partial = false;
		for (const provider of providers) if (typeof provider?.id === "string" && provider.id.length > 0) ids.add(provider.id);
		else partial = true;
		if (ids.size === 0) return {
			ids,
			reason: "the host llm registry returned no usable provider ids"
		};
		return partial ? {
			ids,
			partial
		} : { ids };
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		return {
			ids: /* @__PURE__ */ new Set(),
			reason: `the host llm registry could not be read (${detail})`
		};
	}
}
/**
* 构造「cwd → 工作区标题」解析器（host 的 `workspaceRegistry` 为可选依赖）。
* 匹配与 TokenLedger 同口径：会话 cwd 等于某工作区起始目录、或位于其子目录时，用
* 工作区标题命名该项目（子目录的会话也计入）；否则返回 undefined（回退到目录名）。
* registry 缺席/读取失败都返回 undefined，绝不抛错（可选依赖，不影响主流程）。
* @param ctx - host context carrying the optional workspace registry.
* @returns 标题解析函数；registry 不可用时 undefined。
*/
function buildWorkspaceTitleResolver(ctx) {
	let registry;
	try {
		registry = ctx.get("workspaceRegistry");
	} catch {
		return;
	}
	if (registry === null || typeof registry !== "object" || typeof registry.list !== "function") return;
	return (cwd) => {
		if (cwd === "") return void 0;
		try {
			const records = workspaceDirectoriesOf(registry);
			const exact = records.find(({ path }) => path === cwd);
			if (exact !== void 0) return exact.title;
			for (const { path, title } of records) if (cwd.startsWith(`${path}/`)) return title;
			return;
		} catch {
			return;
		}
	};
}
/**
* 构造「会话头 → 宿主侧会话标题」解析器（issue #103，可选依赖）。
*
* 插件的会话标题取自日志里的 `session/title` 事件——**日志读不动**时（宿主拒绝
* 该格式/代际，插件折叠失败），只能吃账本旧行，标题会永远停在重命名前的值。
* 宿主自己的会话投影缓存仍可能记得这个标题（`cachedSnapshot` / 既有能力
* `cachedPredecessorTitle`：格式代际边缘的标题仍能跨边缘存活），用它兜底可让
* 账单明细的标题跟随工作区。
*
* 宿主没有该服务（0.1.x 代际）或读取失败都返回 undefined：绝不抛错，行为与
* 现状一致（可选依赖，不影响主流程）。
* @param ctx - host context carrying the optional session projection cache.
* @returns 标题解析函数；服务不可用时 undefined。
*/
function buildSessionTitleResolver(ctx) {
	let cache;
	try {
		cache = ctx.get("sessionProjectionCache");
	} catch {
		return;
	}
	if (cache === void 0) return void 0;
	const titleOf = (values) => {
		const title = values?.title;
		return typeof title === "string" && title !== "" ? title : void 0;
	};
	const cachedSnapshot = cache.cachedSnapshot;
	const cachedPredecessorTitle = cache.cachedPredecessorTitle;
	if (typeof cachedSnapshot !== "function" && typeof cachedPredecessorTitle !== "function") return void 0;
	return (header) => {
		try {
			if (typeof cachedSnapshot === "function") {
				const title = titleOf(cachedSnapshot(header, ["title"])?.values);
				if (title !== void 0) return title;
			}
			if (typeof cachedPredecessorTitle === "function") return titleOf(cachedPredecessorTitle(header)?.values);
			return;
		} catch {
			return;
		}
	};
}
/**
* 凭据 seam 的宽容解析：ref 名 → 非空值；失败/缺失返回 undefined（多 surface 共用，
* 失败按结构化静默记录）。
*/
function refResolver(credentials) {
	return async (name) => {
		try {
			const resolved = await credentials.resolve(credentialRef(name));
			return resolved?.value !== void 0 && resolved.value !== "" ? resolved.value : void 0;
		} catch (error) {
			swallowed("credential-resolve-failed", error);
			return;
		}
	};
}
/**
* 解析订阅适配器需要的 API Key：经典形态从 llm-pi-ai 设置的 `providers.<id>.apiKeyEnv`
* 读引用（如 kimi-coding → KIMI_CODING_API_KEY）；新版宿主设置页把 key 直接存成
* 凭据 refs（路由约定名 `<ROUTE>_API_KEY`，pi-ai 目录 ambient 名补充），显式引用
* 解析不到时按约定名找回。同时识别出已配置的订阅套餐（供面板只显示已识别的）。
* @param settings - the settings service (reads the llm-pi-ai namespace).
* @param credentials - the credentials service (resolves the env refs).
* @param arkCredentialRef - 火山方舟 Agent Plan 管控面凭据的引用名（插件配置
*  `volcArkCredentialRef`）；缺省不解析，订阅行按「未配置」处理、不发请求。
*/
async function resolveSubscriptionKeys(settings, credentials, arkCredentialRef) {
	const providers = await readPiAiProviders(settings);
	const resolve = refResolver(credentials);
	const { keys, keyConfigured } = await resolveSubscriptionAccess(providers, resolve);
	if (typeof arkCredentialRef === "string" && arkCredentialRef.trim() !== "") {
		const credential = await resolve(arkCredentialRef.trim());
		if (credential !== void 0) keys.volcArkCredential = credential;
	}
	if (keys.zaiCnApiKey !== "") keys.zaiRegion = "bigmodel-cn";
	if (keys.opencodeApiKey === "") keys.opencodeApiKey = await readOpenCodeToken();
	keys.anthropicApiKey = await readClaudeOAuthToken();
	const identified = identifySubscriptionPlans(Object.fromEntries(Object.entries(providers).map(([route, entry]) => [route, {
		...entry.apiKeyEnv !== void 0 ? { apiKeyEnv: entry.apiKeyEnv } : {},
		...entry.hasModels === true ? { hasModels: true } : {},
		...keyConfigured.has(route) ? { refResolved: true } : {}
	}])));
	if (keys.anthropicApiKey !== "" && !identified.some((plan) => plan.provider === "anthropic")) identified.push({
		provider: "anthropic",
		displayName: "Claude (Anthropic)",
		adapter: true
	});
	return {
		keys,
		identified
	};
}
/** 读本机 OpenCode 客户端的凭据 token；取不到返回空串（安静退回）。 */
async function readOpenCodeToken() {
	try {
		return parseOpenCodeAuthDocument(JSON.parse(await readFile(join(homedir(), ".local", "share", "opencode", "auth.json"), "utf8")));
	} catch {
		swallowed("opencode-auth-missing");
	}
	return "";
}
/**
* 从本机 Claude Code 登录态自动发现 Anthropic OAuth access token；取不到返回
* 空串（安静退回）。与 OpenCode auth.json 兜底同款姿态：只是一次便利，绝不报错。
*/
async function readClaudeOAuthToken() {
	try {
		const token = JSON.parse(await readFile(join(homedir(), ".claude", ".credentials.json"), "utf8"))?.claudeAiOauth?.accessToken;
		if (typeof token === "string" && token !== "") return token;
	} catch {}
	return "";
}
/**
* 宿主 persistence 形状适配。宿主 0.1.3 起 SessionPersistence 改为
* SessionHandle 模型（open(id,'read') 后经 handle.read(offset) 读，fork 边界
* 挂在 handle.inheritedEventCount，list 返回 {header, revision} 快照行，
* 0.1.2 的 readFrom/locate 消失；handle.read 自 0.1.3-alpha.2 起返回
* {eventState, events} 包装）。这里按结构探测把两种宿主形状都收敛为
* 聚合层期望的 0.1.2 面貌：0.1.2 直接带 readFrom 的原样直通；0.1.3 的
* 读取转为 open → handle.read，revision 令牌经 stampOf 暴露给增量缓存。
* 候选时刻的运行时对象是宿主注入的外部形状，结构断言即 durable 收窄点。
* 导出供测试：纯函数（不触 ctx）。
*/
function adaptSessionPersistence(raw) {
	if (typeof raw?.readFrom === "function") return raw;
	const host = raw;
	const revisions = /* @__PURE__ */ new Map();
	return {
		list: async () => {
			const snapshots = await host.list();
			revisions.clear();
			for (const snapshot of snapshots) revisions.set(String(snapshot.header.id), String(snapshot.revision));
			return snapshots.map((snapshot) => snapshot.header);
		},
		readFrom: async (id, fromSeq) => {
			const handle = await host.open(id, "read");
			try {
				const slice = await handle.read(fromSeq);
				const events = Array.isArray(slice) ? slice : slice.events;
				return {
					meta: handle.header,
					fromSeq: sessionLogOffsetOf(fromSeq),
					inheritedEventCount: sessionLogOffsetOf(handle.inheritedEventCount),
					events
				};
			} finally {
				await handle[Symbol.asyncDispose]?.();
			}
		},
		stampOf: async (id) => revisions.get(String(id)) ?? null
	};
}
/**
* 读取 usage_stats 工具开关的当前生效值：宿主 0.1.7+ 经 Config 解析后是 volatile
* 引用（.get() 即时反映设置写入，无需重载），直连 apply（测试）与未导出 Config 的
* 旧宿主组合是普通布尔；缺省/非法值一律回 DEFAULT。
* @param config - apply 收到的插件 config。
* @returns 开关当前生效值。
*/
function readUsageStatsToggle(config) {
	const field = config[ENABLE_USAGE_STATS_TOOL_FIELD];
	if (typeof field === "boolean") return field;
	if (typeof field === "object" && field !== null && typeof field.get === "function") {
		const current = field.get();
		return typeof current === "boolean" ? current : false;
	}
	return false;
}
/**
* Host plugin body: serve real aggregated usage to the browser dashboard.
* @param ctx - host context carrying webServer and sessionPersistence.
* @param config - optional statsPath override.
*/
function apply(ctx, config = {}) {
	const trustedHosts = normalizeTrustedHosts(config.trustedHosts);
	let usageSettingsScope;
	let liveSettings;
	const cwd = process.cwd();
	const dshHome = resolveDshHome();
	const snapshotPath = config.snapshotPath ?? join(dshHome, ".dsh-usage-stats.json");
	const ledgerPath = config.ledgerPath ?? join(dshHome, ".dsh-usage-ledger.json");
	const hiddenSessions = openHiddenSessionsStore(config.hiddenSessionsPath ?? join(dshHome, ".dsh-usage-hidden-sessions.json"));
	const ledgerStore = createFileUsageLedgerStore(ledgerPath);
	const reconcilePath = config.reconcilePath ?? join(dshHome, ".dsh-usage-reconcile.json");
	let reconcileRefs = [];
	const reconcileLoaded = (async () => {
		try {
			const doc = JSON.parse(await readFile(reconcilePath, "utf8"));
			for (const ref of [doc.ref, doc.platformRef]) {
				if (!ref || typeof ref !== "object") continue;
				const candidate = ref;
				if (typeof candidate.date === "string" && Number.isFinite(candidate.total) && Number.isFinite(candidate.granted) && Number.isFinite(candidate.topped) && typeof candidate.currency === "string") reconcileRefs.push(candidate);
			}
		} catch {
			swallowed("reconcile-ref-missing");
		}
	})();
	let persistence = Promise.resolve();
	const setReconcileRefs = (next) => {
		if (next.length !== reconcileRefs.length || next.some((ref, i) => ref !== reconcileRefs[i])) {
			reconcileRefs = next;
			const payload = JSON.stringify({
				ref: next[0] ?? null,
				platformRef: next[1]
			});
			persistence = persistence.then(() => writeFileAtomic(reconcilePath, payload, {
				mode: 384,
				dirMode: 448
			})).catch(() => {
				swallowed("reconcile-write-failed");
			});
		}
		return persistence;
	};
	const workspaceTitleResolver = buildWorkspaceTitleResolver(ctx);
	const sessionTitleResolver = buildSessionTitleResolver(ctx);
	applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES);
	applyUserModelAliases(config.modelKeyAliases);
	let llmRegistryWarned = false;
	const registeredProvidersOf = () => {
		const { ids, reason, partial } = readRegisteredProviderIds(ctx.get?.bind(ctx));
		if (reason === void 0) {
			llmRegistryWarned = false;
			return {
				ids,
				complete: !partial
			};
		}
		if (!llmRegistryWarned) {
			llmRegistryWarned = true;
			console.warn(`[usage-billing] ${reason}; plugin-registered adapter channels (e.g. commandcode) stay in the unknown bucket and are billed at 0 (issue #91). Channel grouping falls back to llm-pi-ai routes only.`);
		}
		return {
			ids,
			complete: partial === false
		};
	};
	const subscriptionRoutes = new Set(config.subscriptionProviders ?? DEFAULT_SUBSCRIPTION_PROVIDERS);
	const explicitSubscriptionRoutes = new Set(config.subscriptionProviders ?? []);
	const refreshMiniMaxPlanRoutes = async () => {
		try {
			const classified = await classifyMiniMaxPlanRoutes(await readPiAiProviders(ctx.settings), refResolver(ctx.credentials));
			for (const [route, isPlan] of classified) if (isPlan) subscriptionRoutes.add(route);
			else if (!explicitSubscriptionRoutes.has(route)) subscriptionRoutes.delete(route);
		} catch (error) {
			swallowed("minimax-plan-classify-failed", error);
		}
	};
	const schedules = openScheduleStore(config.peakSchedulePath ?? join(dshHome, ".dsh-usage-peak-schedule.json"), eligibleScheduleModel);
	const discoverScheduleModels = createScheduleModelDiscovery();
	const configuredScheduleModels = async () => {
		const llm = ctx.get?.("llm");
		return discoverScheduleModels(llm, readScheduleProfiles(ctx.settings) ?? {}, config.routeAliases ?? {});
	};
	const scheduleSnapshot = (discovery) => {
		const config = schedules.current();
		const models = new Map(discovery.models.map((row) => [scheduleKey(row.source, row.model), row]));
		for (const key of Object.keys(config.models)) {
			if (models.has(key)) continue;
			const [source, model] = JSON.parse(key);
			models.set(key, {
				source,
				model,
				label: `${source} / ${model}`
			});
		}
		const notices = [...schedules.notices(), ...discovery.notices];
		const effectiveFromMs = schedules.history().revisions.at(-1)?.effectiveFromMs;
		return {
			config,
			...effectiveFromMs !== void 0 && { effectiveFromMs },
			models: [...models.values()],
			...notices.length ? { notices } : {}
		};
	};
	registerPeakScheduleRoute(ctx, {
		trustedHosts,
		read: async () => scheduleSnapshot(await configuredScheduleModels()),
		save: async (raw) => {
			const discovery = await configuredScheduleModels();
			const allowed = new Set(discovery.models.map((row) => scheduleKey(row.source, row.model)));
			let batch;
			try {
				batch = partitionScheduleEdit(raw, (key, model) => allowed.has(key) && eligibleScheduleModel(model));
			} catch {
				throw new PeakScheduleInputError("invalidSchedule");
			}
			if (Object.keys(batch.edit.changes).length) await aggregator.withPeakScheduleChange((latestEventTime) => schedules.save(batch.edit, latestEventTime));
			return {
				...scheduleSnapshot(discovery),
				results: batch.results
			};
		}
	});
	const replayDelayMs = readReplayDelayMs(config.replayDelayMs);
	const aggregator = createUsageAggregator(adaptSessionPersistence(ctx.sessionPersistence), {
		resolvePeakSchedule: schedules.current,
		resolvePeakHistory: schedules.history,
		subscriptionMatcher: subscriptionRoutes,
		...config.routeAliases === void 0 ? {} : { routeAliases: config.routeAliases },
		resolveChannelInventory: () => {
			const settings = readProfileInventory(ctx.settings);
			const registry = registeredProvidersOf();
			return {
				routes: settings.routes,
				registered: registry.ids,
				settingsComplete: settings.complete,
				registryComplete: registry.complete
			};
		},
		...config.modelKeyAliases === void 0 ? {} : { modelKeyAliases: config.modelKeyAliases },
		...workspaceTitleResolver === void 0 ? {} : { resolveWorkspaceTitle: workspaceTitleResolver },
		...sessionTitleResolver === void 0 ? {} : { resolveSessionTitle: sessionTitleResolver },
		...config.searchCallEstimateCny === void 0 ? {} : { searchCallEstimateCny: config.searchCallEstimateCny },
		deferFoldMs: replayDelayMs,
		ledger: ledgerStore,
		resolveHiddenSessions: () => hiddenSessions.snapshot()
	});
	refreshMiniMaxPlanRoutes();
	ctx.effect(() => () => {
		aggregator.flush();
	}, "usage-billing: ledger flush on dispose");
	let pricingReady;
	const warmupTimer = setTimeout(() => {
		Promise.resolve(pricingReady).catch(() => {}).then(() => aggregator.aggregate()).then(() => {
			console.info("[usage-billing] historical replay warmed up; ledger ready");
		}).catch((error) => {
			console.warn("[usage-billing] historical replay warmup failed; will fold on first dashboard request:", error);
		});
	}, replayDelayMs);
	ctx.effect(() => () => {
		clearTimeout(warmupTimer);
	}, "usage-billing: historical replay warmup timer");
	const candidates = [
		config.statsPath,
		process.env.DSH_USAGE_STATS,
		join(cwd, ".dsh-usage-stats.json"),
		snapshotPath
	].filter((path) => typeof path === "string" && path.length > 0);
	let lastSnapshotAt = 0;
	const persistSnapshot = (doc) => {
		const now = Date.now();
		if (now - lastSnapshotAt < SNAPSHOT_INTERVAL_MS) return;
		lastSnapshotAt = now;
		const { sessionListError: _liveError, ...data } = doc;
		const payload = JSON.stringify(data);
		(async () => {
			try {
				const existing = await readFile(snapshotPath, "utf8");
				await writeFileAtomic(`${snapshotPath}.bak`, existing, {
					mode: 384,
					dirMode: 448
				});
			} catch {
				swallowed("snapshot-bak-missing");
			}
			try {
				await writeFileAtomic(snapshotPath, payload, {
					mode: 384,
					dirMode: 448
				});
			} catch {
				swallowed("snapshot-write-failed");
			}
		})();
	};
	/** 读一个快照候选并解析成对象：主文件优先；主文件损坏时回退上一版 `.bak`（P0-3 崩溃恢复）。 */
	const readSnapshot = async (candidate) => {
		for (const path of [candidate, `${candidate}.bak`]) try {
			return JSON.parse(await readFile(path, "utf8"));
		} catch {
			swallowed("snapshot-candidate-unreadable");
		}
		return null;
	};
	registerNotifyClaimRoute(ctx, {
		trustedHosts,
		claimsPath: `${snapshotPath}.notify-claims.json`
	});
	let warnedUnresolvedWorkspaces = false;
	const unresolvedWorkspaces = () => {
		try {
			const unresolved = scanWorkspaceDirectories(ctx.get("workspaceRegistry")).unresolved;
			if (unresolved > 0 && !warnedUnresolvedWorkspaces) {
				warnedUnresolvedWorkspaces = true;
				console.warn(`[usage-billing] 宿主登记了 ${unresolved} 个工作区，但插件解析不出它们的目录（宿主给目录的方式可能尚未适配）；低谷队列暂不可用`);
			}
			return unresolved;
		} catch {
			return 0;
		}
	};
	const taskQueue = new TaskQueueEngine({
		filePath: config.taskQueuePath ?? join(dshHome, ".dsh-usage-task-queue.json"),
		resolveRouteChannel: (route) => queueRouteChannel(route, {
			piViews: readPiAiProviderRoutes(ctx.settings),
			registeredIds: registeredProvidersOf().ids,
			subscription: subscriptionRoutes.has(route)
		}),
		resolveModelCatalog: async () => {
			const llm = ctx.get?.("llm");
			if (typeof llm?.listProviders !== "function" || typeof llm.listModels !== "function") throw new Error("the host llm registry exposes no model enumeration");
			const providers = (llm.listProviders() ?? []).filter((provider) => typeof provider?.id === "string");
			const groups = await Promise.all(providers.map(async (provider) => {
				let models = [];
				try {
					const listed = await Promise.race([llm.listModels(provider.id), new Promise((_, reject) => setTimeout(() => reject(/* @__PURE__ */ new Error("model discovery timed out")), 5e3))]);
					if (Array.isArray(listed)) models = listed.filter((item) => typeof item?.id === "string").map((item) => {
						const info = item;
						return {
							id: info.id,
							name: typeof info.name === "string" && info.name !== "" ? info.name : info.id
						};
					});
				} catch (error) {
					swallowed("queue-model-discovery-failed", error);
				}
				return {
					id: provider.id,
					name: typeof provider.name === "string" && provider.name !== "" ? provider.name : provider.id,
					models
				};
			}));
			let defaultSelection;
			try {
				const selection = (ctx.get?.("agentDefaultModel"))?.currentSelection?.();
				if (typeof selection?.provider === "string" && typeof selection.model === "string") defaultSelection = {
					provider: selection.provider,
					model: selection.model
				};
			} catch {}
			return {
				default: defaultSelection,
				groups
			};
		},
		resolvePeakSchedule: schedules.current,
		getController: () => {
			try {
				return ctx.get("sessionController");
			} catch {
				return;
			}
		},
		getWorkspaces: () => {
			try {
				return workspaceDirectoriesOf(ctx.get("workspaceRegistry")).map(({ path, title }) => ({
					path,
					title
				}));
			} catch {
				return [];
			}
		},
		getUnresolvedWorkspaces: unresolvedWorkspaces,
		getWorkspaceContext: () => {
			try {
				const registry = ctx.get("workspaceRegistry");
				if (registry === void 0) return void 0;
				const byPath = /* @__PURE__ */ new Map();
				for (const { id, path } of workspaceDirectoriesOf(registry)) if (id !== void 0 && !byPath.has(path)) byPath.set(path, id);
				return {
					archivedSessionIds: registry.archivedSessionIds ?? [],
					workspaceIdOfPath: (path) => byPath.get(path)
				};
			} catch {
				return;
			}
		}
	});
	registerTaskQueueRoute(ctx, {
		trustedHosts,
		engine: taskQueue
	});
	taskQueue.start();
	ctx.effect(() => () => {
		taskQueue.stop();
	}, "usage-billing: task queue scheduler");
	let usageToolDisposer;
	let usageToolRegister;
	const syncUsageTool = () => {
		if (usageToolRegister === void 0) return;
		if (readUsageStatsToggle(config)) {
			if (usageToolDisposer === void 0) usageToolDisposer = usageToolRegister();
			return;
		}
		if (usageToolDisposer !== void 0) {
			usageToolDisposer();
			usageToolDisposer = void 0;
		}
	};
	ctx.inject(["tools"], (toolsCtx) => {
		usageToolRegister = () => toolsCtx.tools.register(defineTool({
			name: "usage_stats",
			description: "查询本机 DeepSeek Harness 的模型用量与估算费用（人民币，按官方目录价估算，非账单）。range 取值：today=今天，month=本月，session=当前会话，all=累计。",
			parameters: { range: {
				type: "string",
				enum: [
					"today",
					"month",
					"session",
					"all",
					"bySite",
					"relay"
				],
				required: true,
				description: "统计范围：today / month / session / all / bySite / relay"
			} },
			output: {
				schema: {
					type: "object",
					additionalProperties: false,
					properties: {
						range: {
							type: "string",
							required: true
						},
						cost: {
							type: "number",
							required: true,
							description: "估算费用（人民币元）"
						},
						calls: {
							type: "number",
							required: true
						},
						input: {
							type: "number",
							required: true,
							description: "输入 tokens"
						},
						output: {
							type: "number",
							required: true,
							description: "输出 tokens"
						}
					}
				},
				render: (_args, value) => [{
					type: "text",
					text: `用量（${value.range}）：估算费用 ${formatMoney(value.cost)}，调用 ${value.calls} 次，输入 ${formatTokens(value.input)} tokens，输出 ${formatTokens(value.output)} tokens`
				}]
			},
			async execute(args, exec) {
				const stats = await aggregator.aggregate();
				const zero = {
					range: args.range,
					cost: 0,
					calls: 0,
					input: 0,
					output: 0
				};
				if (args.range === "all") return {
					range: args.range,
					cost: stats.total.cost,
					calls: stats.total.calls,
					input: stats.total.input,
					output: stats.total.output
				};
				if (args.range === "bySite" || args.range === "relay") return {
					range: args.range,
					...sumSiteBuckets(stats.bySite ?? {}, args.range)
				};
				if (args.range === "today") {
					const day = stats.byDay[dayStamp(Date.now())];
					return day === void 0 ? zero : {
						range: args.range,
						cost: day.cost,
						calls: day.calls,
						input: day.input,
						output: day.output
					};
				}
				if (args.range === "month") {
					const prefix = dayStamp(Date.now()).slice(0, 7);
					let cost = 0;
					let calls = 0;
					let input = 0;
					let output = 0;
					for (const [date, day] of Object.entries(stats.byDay)) {
						if (!date.startsWith(prefix)) continue;
						cost += day.cost;
						calls += day.calls;
						input += day.input;
						output += day.output;
					}
					return {
						range: args.range,
						cost,
						calls,
						input,
						output
					};
				}
				const sessionId = exec.agent?.id;
				if (sessionId === void 0) throw new Error("usage_stats 的 session 范围需要 agent 会话上下文");
				const summary = await aggregator.sessionUsageOf(String(sessionId));
				if (summary !== void 0) return {
					range: args.range,
					...summary
				};
				let cost = 0;
				let calls = 0;
				let input = 0;
				let output = 0;
				for (const turn of stats.byTurn ?? []) {
					if (turn.sessionId !== String(sessionId)) continue;
					cost += turn.cost;
					calls += 1;
					input += turn.input;
					output += turn.output;
				}
				return {
					range: args.range,
					cost,
					calls,
					input,
					output
				};
			}
		}));
		syncUsageTool();
		ctx.on("loader/volatile-update", syncUsageTool);
	});
	ctx.inject(["settings"], (sctx) => {
		const legacy = sctx.settings;
		if (typeof legacy.register === "function") {
			usageSettingsScope = legacy.register(usageBillingSettingsNs, UsageBillingSettingsSchema, { base: { enableUsageStatsTool: readUsageStatsToggle(config) } });
			return;
		}
		const forms = legacy;
		if (typeof forms.update !== "function") return;
		liveSettings = {
			update: (ns, patch) => forms.update(ns, patch),
			ns: ctx.fiber.entry?.options.id ?? usageBillingSettingsNs
		};
	});
	let live = { source: "builtin" };
	let pricingSyncedAt = 0;
	/** 价目表代际：extraModels 的 key 集合稳定序列化。fetchLivePricing 每次都重建
	*  数组（引用必不同），引用比较恒真会退化成「每次刷新都跑一轮 reprice」；
	*  key 集合变化才代表真的出现了「此前未收录、现在可计价」的模型。 */
	const priceGenerationOf = (snapshot) => (snapshot.extraModels ?? []).map((model) => model.key).sort().join(",");
	let priceGeneration = priceGenerationOf(live);
	const refreshPricing = async () => {
		live = await fetchLivePricing();
		pricingSyncedAt = Date.now();
		applyLivePricing(live);
		pricingBodyCache = void 0;
		const nextGeneration = priceGenerationOf(live);
		if (nextGeneration !== priceGeneration) {
			priceGeneration = nextGeneration;
			aggregator.aggregate().then(() => {
				console.info("[usage-billing] repriced folds after pricing refresh; ledger aligned with live catalog");
			}).catch((error) => {
				console.warn("[usage-billing] reprice fold after pricing refresh failed; next aggregate retries:", error);
			});
		}
	};
	let pricingBodyCache;
	const pricingBody = () => {
		if (pricingBodyCache === void 0) pricingBodyCache = JSON.stringify({
			...live,
			syncedAt: pricingSyncedAt,
			catalog: BUILTIN_MODEL_CATALOG,
			aliases: BUILTIN_MODEL_KEY_ALIASES
		});
		return pricingBodyCache;
	};
	pricingReady = refreshPricing();
	ctx.effect(() => {
		const timer = setInterval(() => {
			refreshPricing();
		}, PRICING_REFRESH_INTERVAL_MS);
		return () => {
			clearInterval(timer);
		};
	}, "usage-billing: pricing refresh timer");
	registerPricingModelsRoute(ctx, trustedHosts);
	registerPricingRoutes(ctx, {
		trustedHosts,
		body: pricingBody,
		refresh: refreshPricing
	});
	const headless = {
		at: 0,
		doc: { balances: [] }
	};
	const ui = {
		at: 0,
		doc: { balances: [] }
	};
	const balanceSlot = (client) => client === void 0 ? headless : ui;
	let refreshSequence = 0;
	const refreshBalance = async (sequence, client) => {
		const piProviders = await readPiAiProviders(ctx.settings);
		const providers = { ...piProviders };
		const deepseekKey = providers["deepseek"]?.apiKeyEnv;
		if (deepseekKey === void 0 || deepseekKey === "") providers["deepseek"] = {
			...providers["deepseek"],
			apiKeyEnv: config.balanceApiKeyEnv ?? DEFAULT_BALANCE_API_KEY_ENV
		};
		const balances = await queryBalances(ctx, providers, client, config.balanceApiKeyEnv === void 0 ? void 0 : { extraKeyRefs: { [DEEPSEEK_PLATFORM_ROUTE]: [config.balanceApiKeyEnv] } });
		const custom = await queryCustomBalances(ctx, config.customBalances ?? []);
		const declared = await queryDeclaredEndpoints(ctx, piProviders, config.declaredEndpoints ?? []);
		for (const row of [
			...balances,
			...custom,
			...declared
		]) if (row.error === "unauthorized") warnAuthOnce("balance", row.provider, row.displayName);
		const account = balances.find((row) => row.walletKind === "account");
		const now = Date.now();
		const today = dayStamp(now);
		const recent = aggregator.lastDocOf();
		let reconcile;
		await reconcileLoaded;
		if (sequence === refreshSequence) {
			const fresh = recent !== void 0 && now - recent.updatedAt <= RECONCILE_BASIS_MAX_AGE_MS;
			if (!fresh) aggregator.aggregate().catch(() => {
				swallowed("reconcile-basis-stale");
			});
			const apiOnly = account?.accountState === "no-service" || account?.accountState === "signed-out";
			const next = [];
			for (const wallet of balances) {
				const source = apiBalanceSource(wallet);
				if (!fresh || !source || wallet.walletKind !== "api-key" || wallet.error !== void 0 || wallet.isAvailable === false || wallet.currency !== "CNY" || !wallet.attributedRoutes?.length) continue;
				const cost = platformSpend(recent, today, piProviders, apiOnly, wallet.attributedRoutes);
				if (cost === void 0) continue;
				const identity = [
					source,
					...wallet.attributedRoutes,
					wallet.sourceOrigin,
					apiOnly
				].join(":");
				const result = reconcileBalanceDelta(reconcileRefs.find((ref) => ref.source === identity) ?? null, wallet, cost, today, now, identity);
				if (result.ref) next.push(result.ref);
				if (result.event && result.event.kind !== "flat" && (!reconcile || result.event.kind === "drift")) {
					const provider = wallet.attributedRoutes.length > 1 ? wallet.displayName : wallet.sourceRoute ?? wallet.displayName;
					reconcile = {
						...result.event,
						provider,
						currency: wallet.currency
					};
				}
			}
			await setReconcileRefs(next);
		}
		const slot = balanceSlot(client);
		slot.doc = {
			balances: [
				...balances,
				...custom,
				...declared
			],
			...reconcile === void 0 ? {} : { reconcile }
		};
		slot.at = Date.now();
	};
	const refreshBalanceOnce = (client) => {
		const slot = balanceSlot(client);
		if (!slot.inflight) {
			const sequence = ++refreshSequence;
			slot.inflight = refreshBalance(sequence, client).catch(async (error) => {
				await reconcileLoaded;
				if (sequence === refreshSequence) await setReconcileRefs([]);
				throw error;
			}).finally(() => {
				delete slot.inflight;
			});
		}
		return slot.inflight;
	};
	registerBalanceRoute(ctx, {
		trustedHosts,
		cached: balanceSlot,
		refreshOnce: refreshBalanceOnce,
		cacheMs: BALANCE_CACHE_MS,
		responseBudgetMs: BALANCE_RESPONSE_BUDGET_MS
	});
	registerUsageToolRoute(ctx, {
		trustedHosts,
		read: () => usageSettingsScope !== void 0 ? usageSettingsScope.get().enableUsageStatsTool : readUsageStatsToggle(config),
		write: async (next) => {
			if (usageSettingsScope !== void 0) await usageSettingsScope.update({ enableUsageStatsTool: next });
			else if (liveSettings !== void 0) await liveSettings.update(liveSettings.ns, { [ENABLE_USAGE_STATS_TOOL_FIELD]: next });
			else throw new Error("settings unavailable");
		},
		syncTool: syncUsageTool
	});
	let quotaCache = {
		at: 0,
		quotas: []
	};
	const refreshQuotas = async () => {
		await refreshMiniMaxPlanRoutes();
		const { keys, identified } = await resolveSubscriptionKeys(ctx.settings, ctx.credentials, config.volcArkCredentialRef);
		const piProviders = await readPiAiProviders(ctx.settings);
		const queried = await collectSubscriptions(keys, identified.filter((item) => item.adapter).map((item) => {
			const baseURL = piProviders[item.provider]?.baseURL;
			return {
				provider: item.provider,
				...item.region === void 0 ? {} : { region: item.region },
				...typeof baseURL === "string" && baseURL !== "" ? { baseUrl: baseURL } : {}
			};
		}));
		const origins = uniqueSiteOrigins(piProviders);
		const rows = [...queried].map((row) => {
			const planType = planTypeOf(row.provider);
			const subscriptionAmount = subscriptionFeeCnyOf(row.provider, live.rate);
			const origin = origins.get(row.provider);
			return {
				...row,
				...origin === void 0 ? {} : { origin },
				planType,
				...planType === "code" && subscriptionAmount > 0 ? { subscriptionAmount } : {}
			};
		});
		for (const item of identified) {
			if (item.adapter) continue;
			const origin = origins.get(item.provider);
			rows.push({
				provider: item.provider,
				displayName: item.displayName,
				status: "ok",
				windows: [],
				planType: planTypeOf(item.provider),
				...origin === void 0 ? {} : { origin }
			});
		}
		for (const row of rows) if (row.status === "unauthorized") warnAuthOnce("subscription", row.provider, row.displayName);
		quotaCache = {
			at: Date.now(),
			quotas: rows
		};
	};
	let quotasInflight;
	const refreshQuotasOnce = () => {
		quotasInflight ??= refreshQuotas().finally(() => {
			quotasInflight = void 0;
		});
		return quotasInflight;
	};
	registerSubscriptionsRoute(ctx, {
		trustedHosts,
		cached: () => quotaCache,
		refreshOnce: refreshQuotasOnce,
		cacheMs: SUBSCRIPTION_CACHE_MS,
		responseBudgetMs: QUOTA_RESPONSE_BUDGET_MS
	});
	let relayCache = {
		at: 0,
		quotas: []
	};
	const refreshRelay = async () => {
		const providers = await readPiAiProviders(ctx.settings, Boolean(config.relayQuotaExclusions?.length));
		const resolve = refResolver(ctx.credentials);
		const routes = [];
		const candidates = selectRelayQuotaCandidates(providers, isOfficialBaseUrl, config.relayQuotaExclusions);
		for (const candidate of candidates) {
			const route = candidate.route;
			const entry = providers[route];
			const apiKeyRefs = [.../* @__PURE__ */ new Set([...entry.apiKeyEnv !== void 0 ? [entry.apiKeyEnv] : [], ...routeKeyRefCandidates(route)])];
			const hit = await firstResolvedRef(apiKeyRefs, resolve);
			if (entry.apiKeyEnv === void 0 && hit === void 0) continue;
			routes.push({
				route,
				baseURL: entry.baseURL,
				apiKeyRefs,
				...entry.displayName === void 0 ? {} : { displayName: entry.displayName }
			});
		}
		const origins = uniqueSiteOrigins(providers);
		const quotas = (await queryRelayQuotas(ctx, routes)).map((row) => origins.has(row.route) ? row : {
			...row,
			sourceAmbiguous: true
		});
		const exclusions = describeRelayExclusions(providers, isOfficialBaseUrl, config.relayQuotaExclusions);
		relayCache = {
			at: Date.now(),
			quotas,
			...exclusions.length ? { exclusions } : {}
		};
	};
	let relayInflight;
	const refreshRelayOnce = () => {
		relayInflight ??= refreshRelay().finally(() => {
			relayInflight = void 0;
		});
		return relayInflight;
	};
	registerRelayQuotasRoute(ctx, {
		trustedHosts,
		cached: () => relayCache,
		refreshOnce: refreshRelayOnce,
		cacheMs: SUBSCRIPTION_CACHE_MS,
		responseBudgetMs: QUOTA_RESPONSE_BUDGET_MS
	});
	registerUsageStatsRoute(ctx, {
		trustedHosts,
		aggregator,
		config,
		candidates,
		persistSnapshot,
		readSnapshot,
		packageVersion: PACKAGE_VERSION,
		responseBudgetMs: RESPONSE_BUDGET_MS,
		lastDoc: () => aggregator.lastDocOf()
	});
	registerSessionUsageRoute(ctx, {
		trustedHosts,
		aggregator
	});
	registerSessionCleanupRoute(ctx, {
		trustedHosts,
		read: () => hiddenSessions.summary(),
		hide: (ids) => hiddenSessions.hide(ids),
		clearAll: () => hiddenSessions.hide(aggregator.knownSessionIds()),
		restore: () => hiddenSessions.restore(),
		setExcludeFromTotals: (on) => hiddenSessions.setExcludeFromTotals(on)
	});
}
//#endregion
export { Config, adaptSessionPersistence, apply, createFileUsageLedgerStore, guardLoopback, hostNameOf, inject, isLoopbackHost, isLoopbackOrigin, isLoopbackPeer, normalizeTrustedHosts, readPiAiProviderRoutes, readRegisteredProviderIds, resolveSubscriptionKeys };
