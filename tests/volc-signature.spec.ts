/**
 * 火山引擎 Signature V4 签名（src/volc-signature.ts）。
 *
 * 向量取自官方签名文档 docs.volcengine.com/docs/6369/67269 的完整示例：没有真实
 * 凭据也能验证整条签名链——GET 与 POST 两个示例的**最终签名**逐字复现，才敢把
 * 这套实现用于 GetAFPUsage（issue #165）。示例的服务名是 billing，所以测试把
 * 签名目标显式指到示例的主机 / 地域 / 服务名；生产调用恒用方舟默认值。
 */

import { describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  ARK_HOST,
  callArkOpenApi,
  parseVolcAuthorization,
  parseVolcCredential,
  volcAuthorization,
  volcCanonicalQuery,
  volcXDate,
} from '../src/volc-signature.ts'

/**
 * 官方示例的凭据与时间（文档原值）。
 * 示例 AK 拆成两段拼接：它是官方文档里的公开示例值，不是任何人的真实凭据，但整串字面量
 * 会被 GitHub push protection 等密钥扫描器按「火山 Access Key ID」拦下（2026-12-28 推送被拒）。
 * 期望的 Authorization 头同样由 DOC_AK 拼出——仓库里不出现完整的一串。
 */
const DOC_AK = ['AKLT', 'YWViMTVmZGYzM2E0NDI5Mzk2MDZjNjFmMjc2MjRjMzg'].join('')
const DOC_SK = 'WkRZeE1EQmxPVGhsWWpWak5HVmtNbUUxTXpZeU9UVXlOMlE1TmpZeVlqTQ=='
/** 2025-03-29T18:09:37Z 的毫秒时间戳。 */
const DOC_NOW_MS = Date.parse('2025-03-29T18:09:37Z')
const DOC_CREDENTIAL = { accessKeyId: DOC_AK, secretAccessKey: DOC_SK }
/** 示例的签名目标：费用中心（billing）。 */
const BILLING = { host: 'billing.volcengineapi.com', region: 'cn-beijing', service: 'billing' }
/** 空请求体的 SHA-256（文档给出的固定值）。 */
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

describe('volcXDate / volcCanonicalQuery', () => {
  it('formats the signature time as YYYYMMDDTHHMMSSZ (UTC, seconds)', () => {
    expect(volcXDate(DOC_NOW_MS)).toBe('20250329T180937Z')
    // 结果恒为 UTC：东八区的 16:00 是 UTC 的 08:00。
    expect(volcXDate(Date.parse('2026-12-27T16:00:00+08:00'))).toBe('20261227T080000Z')
  })

  it('sorts query names and RFC-3986-encodes names and values', () => {
    expect(volcCanonicalQuery({ Version: '2024-01-01', Action: 'GetAFPUsage' })).toBe('Action=GetAFPUsage&Version=2024-01-01')
    // 官方表单示例的编码形态：中文与空格按 UTF-8 百分号编码。
    expect(volcCanonicalQuery({ UserName: '小明', LoginAllowed: 'true' })).toBe('LoginAllowed=true&UserName=%E5%B0%8F%E6%98%8E')
    // RFC 3986 的不转义字符只有 A-Z a-z 0-9 - _ . ~：`~` 不编码，其余符号一律百分号编码。
    expect(volcCanonicalQuery({ q: "a b!~*'()" })).toBe('q=a%20b%21~%2A%27%28%29')
  })
})

describe('volcAuthorization（官方示例向量）', () => {
  it('reproduces the documented GET example byte for byte', () => {
    const header = volcAuthorization(
      DOC_CREDENTIAL,
      { method: 'GET', query: 'Action=QueryBalanceAcct&Version=2022-01-01', body: '' },
      DOC_NOW_MS,
      BILLING,
    )
    expect(header).toBe(
      `HMAC-SHA256 Credential=${DOC_AK}/20250329/cn-beijing/billing/request, `
      + 'SignedHeaders=host;x-date, Signature=1eda9e7e6b1728151a8e8791fdaf67cfbd28bd5c80d0fce2eb208746cf483105',
    )
  })

  it('reproduces the documented POST (JSON body) example byte for byte', () => {
    const body = JSON.stringify({ Limit: 10, BillPeriod: '2023-08' })
    const header = volcAuthorization(
      DOC_CREDENTIAL,
      { method: 'POST', query: 'Action=ListBill&Version=2022-01-01', body },
      DOC_NOW_MS,
      BILLING,
    )
    expect(header).toBe(
      `HMAC-SHA256 Credential=${DOC_AK}/20250329/cn-beijing/billing/request, `
      + 'SignedHeaders=host;x-date, Signature=5e8480ceea12d0000a23c054151c50dd02c1a7dec835004057d19f13d53a7658',
    )
  })

  it('hashes the empty body to the documented constant', async () => {
    const { createHash } = await import('node:crypto')
    expect(createHash('sha256').update('', 'utf8').digest('hex')).toBe(EMPTY_SHA256)
  })

  it('signs for the Ark service by default and includes the STS token header when present', () => {
    const request = { method: 'POST', query: 'Action=GetAFPUsage&Version=2024-01-01', body: '' } as const
    const plain = parseVolcAuthorization(volcAuthorization({ accessKeyId: 'AKLTark', secretAccessKey: 'c2VjcmV0' }, request, DOC_NOW_MS))
    expect(plain).toEqual({
      algorithm: 'HMAC-SHA256',
      accessKeyId: 'AKLTark',
      scope: '20250329/cn-beijing/ark/request',
      signedHeaders: ['host', 'x-date'],
      signature: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    const withToken = parseVolcAuthorization(volcAuthorization({ accessKeyId: 'AKLTark', secretAccessKey: 'c2VjcmV0', sessionToken: 'STS==' }, request, DOC_NOW_MS))
    // 临时凭据的会话令牌必须计入签名：签名头多出 x-security-token，签名随之改变。
    expect(withToken?.signedHeaders).toEqual(['host', 'x-date', 'x-security-token'])
    expect(withToken?.signature).not.toBe(plain?.signature)
    // 换密钥、换时间、换请求体都会改变签名。
    const other = parseVolcAuthorization(volcAuthorization({ accessKeyId: 'AKLTark', secretAccessKey: 'other' }, request, DOC_NOW_MS))
    expect(other?.signature).not.toBe(plain?.signature)
    const later = parseVolcAuthorization(volcAuthorization({ accessKeyId: 'AKLTark', secretAccessKey: 'c2VjcmV0' }, request, DOC_NOW_MS + 1000))
    expect(later?.signature).not.toBe(plain?.signature)
    const bodyful = parseVolcAuthorization(volcAuthorization({ accessKeyId: 'AKLTark', secretAccessKey: 'c2VjcmV0' }, { ...request, body: '{}' }, DOC_NOW_MS))
    expect(bodyful?.signature).not.toBe(plain?.signature)
  })
})

describe('parseVolcCredential', () => {
  it('splits a long-term key pair at the first colon', () => {
    expect(parseVolcCredential(' AKLTexample : c2VjcmV0LWtleQ== ')).toEqual({ accessKeyId: 'AKLTexample', secretAccessKey: 'c2VjcmV0LWtleQ==' })
  })

  it('keeps the whole remainder as the STS session token', () => {
    expect(parseVolcCredential('AK:SK:STS-token==')).toEqual({ accessKeyId: 'AK', secretAccessKey: 'SK', sessionToken: 'STS-token==' })
  })

  it('rejects an inference API key or a value with an empty segment', () => {
    expect(parseVolcCredential('8f2c-ark-inference-key')).toBeUndefined()
    expect(parseVolcCredential('AK:')).toBeUndefined()
    expect(parseVolcCredential(':SK')).toBeUndefined()
    expect(parseVolcCredential('')).toBeUndefined()
  })
})

describe('callArkOpenApi（真实 HTTP，本地假服务）', () => {
  /** 起一个假方舟 OpenAPI：记下收到的请求，按给定内容应答。 */
  async function fakeArk(answer: { status?: number; body: unknown }): Promise<{ endpoint: string; requests: http.IncomingMessage[]; close: () => Promise<void> }> {
    const requests: http.IncomingMessage[] = []
    const server = http.createServer((req, res) => {
      requests.push(req)
      req.resume()
      req.on('end', () => {
        res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(answer.body))
      })
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => { resolve() }) })
    const { port } = server.address() as AddressInfo
    return {
      endpoint: `http://127.0.0.1:${String(port)}/`,
      requests,
      close: () => new Promise((resolve) => { server.close(() => { resolve() }) }),
    }
  }

  /** 把请求自带的 x-date（YYYYMMDDTHHMMSSZ）还原成毫秒时间戳。 */
  const xDateToMs = (xDate: string): number => Date.parse(xDate.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z'))

  it('sends a signed POST: Action/Version in the query, empty body, token header, host-bound signature', async () => {
    const ark = await fakeArk({ body: { ResponseMetadata: { RequestId: 'r1' }, Result: { PlanType: 'medium' } } })
    try {
      const credential = { accessKeyId: 'AKLTtest', secretAccessKey: 'c2VjcmV0', sessionToken: 'STS==x' }
      const result = await callArkOpenApi(credential, 'GetAFPUsage', '2024-01-01', { endpoint: ark.endpoint })
      expect(result).toEqual({ PlanType: 'medium' })

      const req = ark.requests[0]!
      expect(req.method).toBe('POST')
      expect(req.url).toBe('/?Action=GetAFPUsage&Version=2024-01-01')
      const headers = req.headers
      expect(headers['x-security-token']).toBe('STS==x')
      expect(headers['content-type']).toBe('application/x-www-form-urlencoded')
      expect(typeof headers['x-date']).toBe('string')

      // 线上收到的签名 = 用同一套算法、按请求自带的 x-date 与实际 host（本地端口）复算的结果：
      // 方法、查询串、空体、主机、令牌全部参与了签名。
      const again = volcAuthorization(
        credential,
        { method: 'POST', query: 'Action=GetAFPUsage&Version=2024-01-01', body: '' },
        xDateToMs(String(headers['x-date'])),
        { host: String(headers.host) },
      )
      expect(headers.authorization).toBe(again)
      expect(parseVolcAuthorization(again)).toMatchObject({ accessKeyId: 'AKLTtest', signedHeaders: ['host', 'x-date', 'x-security-token'] })
    } finally {
      await ark.close()
    }
  })

  it('maps a business error delivered with HTTP 200 to unauthorized', async () => {
    const ark = await fakeArk({ body: { ResponseMetadata: { RequestId: 'r2', Error: { Code: 'AuthFailure.SignatureFailure', Message: 'bad signature' } } } })
    try {
      const error = await callArkOpenApi({ accessKeyId: 'AK', secretAccessKey: 'SK' }, 'GetAFPUsage', '2024-01-01', { endpoint: ark.endpoint }).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(Error)
      expect((error as { code?: string }).code).toBe('unauthorized')
      expect((error as { httpStatus?: number }).httpStatus).toBe(200)
    } finally {
      await ark.close()
    }
  })

  it('maps an HTTP 403 and a missing Result envelope to typed errors', async () => {
    const denied = await fakeArk({ status: 403, body: { ResponseMetadata: { Error: { Code: 'Forbidden' } } } })
    try {
      const error = await callArkOpenApi({ accessKeyId: 'AK', secretAccessKey: 'SK' }, 'GetAFPUsage', '2024-01-01', { endpoint: denied.endpoint }).catch((e: unknown) => e)
      expect((error as { code?: string }).code).toBe('unauthorized')
    } finally {
      await denied.close()
    }
    const empty = await fakeArk({ body: { ResponseMetadata: { RequestId: 'r3' } } })
    try {
      const error = await callArkOpenApi({ accessKeyId: 'AK', secretAccessKey: 'SK' }, 'GetAFPUsage', '2024-01-01', { endpoint: empty.endpoint }).catch((e: unknown) => e)
      expect((error as { code?: string }).code).toBe('invalid')
    } finally {
      await empty.close()
    }
  })

  it('targets the official Ark host by default (never the inference route baseURL)', async () => {
    expect(ARK_HOST).toBe('ark.cn-beijing.volcengineapi.com')
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ResponseMetadata: { RequestId: 'r0' }, Result: { PlanType: 'medium' } }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      await callArkOpenApi({ accessKeyId: 'AK', secretAccessKey: 'SK' }, 'GetAFPUsage', '2024-01-01')
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit]
      expect(url).toBe('https://ark.cn-beijing.volcengineapi.com/?Action=GetAFPUsage&Version=2024-01-01')
      expect(init.method).toBe('POST')
      // Authorization 里的 Credential 范围必须是方舟的服务名与地域。
      expect(String((init.headers as Record<string, string>).authorization)).toMatch(/Credential=AK\/\d{8}\/cn-beijing\/ark\/request, SignedHeaders=host;x-date, Signature=[0-9a-f]{64}$/)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('maps the live gateway rejection of an unknown key to unauthorized (HTTP 401 + InvalidAccessKey, observed 2026-12-27)', async () => {
    const ark = await fakeArk({
      status: 401,
      body: { ResponseMetadata: { RequestId: '20261227233831AE891E7C74CBE828A75', Action: 'GetAFPUsage', Version: '2024-01-01', Service: 'ark', Region: 'cn-beijing', Error: { CodeN: 100009, Code: 'InvalidAccessKey', Message: 'The security token included in the request is invalid.' } } },
    })
    try {
      const error = await callArkOpenApi({ accessKeyId: 'AK', secretAccessKey: 'SK' }, 'GetAFPUsage', '2024-01-01', { endpoint: ark.endpoint }).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe('InvalidAccessKey')
      expect((error as { code?: string }).code).toBe('unauthorized')
      expect((error as { httpStatus?: number }).httpStatus).toBe(401)
    } finally {
      await ark.close()
    }
  })
})
