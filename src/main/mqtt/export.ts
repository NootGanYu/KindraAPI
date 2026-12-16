import fs from 'node:fs'
import path from 'node:path'
import type {
  MqttAttempt,
  MqttConnectionProfile,
  MqttExportResult,
  MqttMessageExportOptions,
  MqttProfileExportOptions
} from '@shared/mqtt'
import * as mqttStore from './store'
import { encodeMessageBatch } from './messageBatch'
import { formatMessageRows } from './messageRows'
import { loadMessageExport } from './nativeExport'

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
}

function safeName(name: string): string {
  return name.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'mqtt'
}

function readText(file: string, label: string): string {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    throw new Error(`${label}不可读：${file}`)
  }
}

function withEmbeddedPem(profile: MqttConnectionProfile): MqttConnectionProfile {
  const tls = profile.tls
  if (!tls) return profile
  const inline = { ...(tls.inline ?? {}) }
  if (!inline.ca && tls.ca_path) inline.ca = readText(tls.ca_path, 'CA 证书')
  if (!inline.cert && tls.cert_path) inline.cert = readText(tls.cert_path, '客户端证书')
  if (!inline.key && tls.key_path) inline.key = readText(tls.key_path, '客户端私钥')
  return { ...profile, tls: { ...tls, inline } }
}

export interface ExportPayload {
  content: string
  defaultName: string
  count: number
}

export function buildProfileExport(
  projectId: string,
  options: MqttProfileExportOptions = {}
): ExportPayload {
  const ids = options.connection_ids?.length
    ? options.connection_ids
    : mqttStore.listProfiles(projectId).map((item) => item.connection_id)
  const profiles = ids
    .map((id) => mqttStore.getProfile(projectId, id))
    .filter((profile): profile is MqttConnectionProfile => Boolean(profile))
    .map((profile) => (options.embed_pem ? withEmbeddedPem(profile) : profile))
  const payload = {
    app: 'KindraAPI',
    kind: 'mqtt-connection-profile',
    exported_at: new Date().toISOString(),
    /** 该文件包含明文凭据（ADR-0004）。 */
    contains_plaintext_credentials: true,
    profiles
  }
  const name = profiles[0]?.name ? `${safeName(profiles[0].name)}-` : ''
  return {
    content: JSON.stringify(payload, null, 2),
    defaultName: `kindraapi-mqtt-${name}${stamp()}.json`,
    count: profiles.length
  }
}

function messageExportName(projectId: string, options: MqttMessageExportOptions): string {
  const id = options.connection_ids?.[0]
  const firstName = id ? mqttStore.getProfile(projectId, id)?.name : undefined
  const prefix = firstName ? `${safeName(firstName)}-` : ''
  const ext = options.format === 'csv' ? 'csv' : 'jsonl'
  return `kindraapi-mqtt-messages-${prefix}${stamp()}.${ext}`
}

export function buildMessageExport(
  projectId: string,
  options: MqttMessageExportOptions
): ExportPayload {
  const records = mqttStore.readAllMessages(projectId, options.connection_ids)
  return {
    ...formatMessageRows(records, options.format === 'csv'),
    defaultName: messageExportName(projectId, options)
  }
}

function textSnapshot(payload: ExportPayload) {
  return {
    defaultName: payload.defaultName,
    close() {},
    writeTo: async (destination: string) => resultForWrite(destination, payload)
  }
}

/** Prepare before the save dialog so rotation, incoming messages and cancellation are safe. */
export async function prepareMessageExport(projectId: string, options: MqttMessageExportOptions) {
  const ids = options.connection_ids
  const prepare = Array.isArray(ids) && ids.length === 1 ? loadMessageExport() : undefined
  if (!prepare) return textSnapshot(buildMessageExport(projectId, options))

  const defaultName = messageExportName(projectId, options)
  const csv = options.format === 'csv'
  const snapshot = await prepare(mqttStore.messageShardFiles(projectId, ids))
  const legacy = snapshot.takeLegacyShards()
  if (legacy) {
    snapshot.close()
    return textSnapshot({ ...encodeMessageBatch(legacy, csv), defaultName })
  }
  return {
    defaultName,
    close: () => snapshot.close(),
    async writeTo(destination: string): Promise<MqttExportResult> {
      const result = await snapshot.writeTo(destination, csv)
      return { canceled: false, path: destination, count: result.count, bytes: result.bytes }
    }
  }
}

export function buildAttemptExport(
  projectId: string,
  connectionId?: string
): ExportPayload {
  const attempts: MqttAttempt[] = mqttStore.readAttemptLogs(projectId, connectionId)
  const content = attempts.map((attempt) => JSON.stringify(attempt)).join('\n')
  const name = connectionId
    ? mqttStore.getProfile(projectId, connectionId)?.name
    : undefined
  const prefix = name ? `${safeName(name)}-` : ''
  return {
    content: content ? `${content}\n` : '',
    defaultName: `kindraapi-mqtt-attempts-${prefix}${stamp()}.jsonl`,
    count: attempts.length
  }
}

export function writeTextAtomic(file: string, content: string): number {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    fs.writeFileSync(tmp, content, 'utf8')
    fs.renameSync(tmp, file)
    return Buffer.byteLength(content, 'utf8')
  } catch (error) {
    fs.rmSync(tmp, { force: true })
    throw error
  }
}

export function resultForWrite(
  filePath: string,
  payload: ExportPayload
): MqttExportResult {
  const bytes = writeTextAtomic(filePath, payload.content)
  return { canceled: false, path: filePath, bytes, count: payload.count }
}
