/**
 * 火山引擎 OpenAPI 签名与调用（Signature V4，HMAC-SHA256）。
 *
 * 目前只有方舟 Agent Plan 的额度查询（GetAFPUsage）在用——`subscriptions.ts`
 * 的火山方舟适配器。签名逐字对齐官方文档
 * （docs.volcengine.com/docs/6369/67269），`tests/volc-signature.spec.ts` 用
 * 文档里的完整示例做向量：没有真实凭据也能验证整条签名链。
 *
 * 凭据是访问控制密钥对 `<AccessKeyId>:<SecretAccessKey>`，STS 临时凭据再追加
 * `:<SessionToken>`；**不是**方舟推理 API Key（GetAFPUsage 仅支持 Access Key
 * 鉴权）。端点固定为官方 OpenAPI 地址，不跟随推理路由的 baseURL——管控面请求
 * 不该被发往推理代理。
 */

import { createHash, createHmac } from 'node:crypto'

/** 方舟 OpenAPI 端点：签名的 host / region / service 都取自这里。 */
export const ARK_HOST = 'ark.cn-beijing.volcengineapi.com'
/** 签名目标三要素：主机、地域、服务名（凭据范围 `{date}/{region}/{service}/request`）。 */
export interface VolcTarget {
  host: string
  region: string
  service: string
}
const ARK_TARGET: VolcTarget = { host: ARK_HOST, region: 'cn-beijing', service: 'ark' }
const ARK_TIMEOUT_MS = 8000

/** 一套火山引擎凭据：长期密钥对，或带会话令牌的 STS 临时凭据。 */
export interface VolcCredential {
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
}

/**
 * 凭据引用值的格式：`<AK>:<SK>` 或 `<AK>:<SK>:<SessionToken>`。AK / SK 都不含
 * 冒号，按前两个冒号切；会话令牌取余下整段（它的内容不设限）。
 * @returns 解析成功返回凭据；缺段返回 undefined（调用方按未授权处理，不发请求）。
 */
export function parseVolcCredential(value: string): VolcCredential | undefined {
  const first = value.indexOf(':')
  if (first === -1) return undefined
  const accessKeyId = value.slice(0, first).trim()
  const rest = value.slice(first + 1)
  const second = rest.indexOf(':')
  const secretAccessKey = (second === -1 ? rest : rest.slice(0, second)).trim()
  const sessionToken = second === -1 ? '' : rest.slice(second + 1).trim()
  if (accessKeyId === '' || secretAccessKey === '') return undefined
  return { accessKeyId, secretAccessKey, ...(sessionToken === '' ? {} : { sessionToken }) }
}

/** 签名用的请求时间 `YYYYMMDDTHHMMSSZ`（UTC，秒精度）。 */
export function volcXDate(nowMs: number): string {
  return new Date(nowMs).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
}

/** RFC 3986 编码：encodeURIComponent 之外再把 `!'()*` 编掉（官方要求空格为 %20 等严格形式）。 */
function rfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

/** 规范查询串：参数名 ASCII 升序、名与值都做 RFC 3986 编码。 */
export function volcCanonicalQuery(params: Record<string, string>): string {
  return Object.keys(params).sort().map(key => `${rfc3986(key)}=${rfc3986(params[key] ?? '')}`).join('&')
}

/** 一次待签名请求。 */
export interface VolcRequest {
  method: 'GET' | 'POST'
  /** 规范查询串（用 {@link volcCanonicalQuery} 生成）。 */
  query: string
  /** 请求体原文；空体为空串。 */
  body: string
}

const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')
const hmac = (key: Buffer, data: string): Buffer => createHmac('sha256', key).update(data, 'utf8').digest()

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
export function volcAuthorization(credential: VolcCredential, request: VolcRequest, nowMs: number, target: Partial<VolcTarget> = {}): string {
  const { host, region, service } = { ...ARK_TARGET, ...target }
  const xDate = volcXDate(nowMs)
  const date = xDate.slice(0, 8)
  const headers: Record<string, string> = {
    host,
    'x-date': xDate,
    ...(credential.sessionToken === undefined ? {} : { 'x-security-token': credential.sessionToken }),
  }
  const names = Object.keys(headers).sort()
  const canonicalHeaders = names.map(name => `${name}:${headers[name]!.trim()}\n`).join('')
  const signedHeaders = names.join(';')
  const canonical = `${request.method}\n/\n${request.query}\n${canonicalHeaders}\n${signedHeaders}\n${sha256Hex(request.body)}`
  const scope = `${date}/${region}/${service}/request`
  const stringToSign = `HMAC-SHA256\n${xDate}\n${scope}\n${sha256Hex(canonical)}`
  const kDate = hmac(Buffer.from(credential.secretAccessKey, 'utf8'), date)
  const kRegion = hmac(kDate, region)
  const kService = hmac(kRegion, service)
  const kSigning = hmac(kService, 'request')
  const signature = hmac(kSigning, stringToSign).toString('hex')
  return `HMAC-SHA256 Credential=${credential.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
}

/** 解析 `Authorization` 头，供调用方与测试核对。 */
export function parseVolcAuthorization(header: string): { algorithm: string; accessKeyId: string; scope: string; signedHeaders: string[]; signature: string } | undefined {
  const match = /^(\S+) Credential=([^/]+)\/(\S+), SignedHeaders=(\S+), Signature=([0-9a-f]{64})$/.exec(header)
  if (match === null) return undefined
  return { algorithm: match[1]!, accessKeyId: match[2]!, scope: match[3]!, signedHeaders: match[4]!.split(';'), signature: match[5]! }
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
export async function callArkOpenApi(
  credential: VolcCredential,
  action: string,
  version: string,
  options: { endpoint?: string; timeoutMs?: number } = {},
): Promise<Record<string, unknown>> {
  const endpoint = new URL(options.endpoint ?? `https://${ARK_HOST}/`)
  const query = volcCanonicalQuery({ Action: action, Version: version })
  const nowMs = Date.now()
  const authorization = volcAuthorization(credential, { method: 'POST', query, body: '' }, nowMs, { host: endpoint.host })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? ARK_TIMEOUT_MS)
  try {
    const response = await fetch(`${endpoint.origin}${endpoint.pathname}?${query}`, {
      method: 'POST',
      headers: {
        host: endpoint.host,
        'x-date': volcXDate(nowMs),
        ...(credential.sessionToken === undefined ? {} : { 'x-security-token': credential.sessionToken }),
        'content-type': 'application/x-www-form-urlencoded',
        authorization,
      },
      body: '',
      signal: controller.signal,
    })
    const doc = await response.json().catch(() => null) as {
      ResponseMetadata?: { Error?: unknown }
      Result?: unknown
    } | null
    const error = doc?.ResponseMetadata?.Error
    if (!response.ok || (error !== undefined && error !== null)) {
      const err = (error ?? {}) as { Code?: unknown }
      const code = typeof err.Code === 'string' ? err.Code : `HTTP ${String(response.status)}`
      const unauthorized = response.status === 401 || response.status === 403
        || /AuthFailure|AccessKey|Signature|SecurityToken|Unauthorized|Forbidden|InvalidAuthorization/i.test(code)
      throw Object.assign(new Error(code), { httpStatus: response.status, ...(unauthorized ? { code: 'unauthorized' as const } : {}) })
    }
    if (doc === null || doc.Result === undefined || doc.Result === null) {
      throw Object.assign(new Error('no Result envelope'), { code: 'invalid' as const })
    }
    return doc.Result as Record<string, unknown>
  } finally {
    clearTimeout(timer)
  }
}
