export interface NetworkAddressEntry {
  name: string
  address: string
  internal?: boolean
  family?: string | number
  netmask?: string
  description?: string
  virtual?: boolean
  hasDefaultGateway?: boolean
}

export interface WindowsAdapterMeta {
  description?: string
  hasDefaultGateway: boolean
}

const VIRTUAL_ADAPTER =
  /(utun|tun|tap|wintun|wireguard|openvpn|tailscale|zerotier|clash|vpn|ppp|awdl|llw|bridge|gif|stf|docker|veth|vmnet|virtualbox|hyper-?v|vethernet)/i

const VIRTUAL_ADAPTER_DESCRIPTION =
  /(virtual\s+(?:ethernet|network|miniport|port|adapter)|vmware|vnic|loopback)/i

/**
 * Windows 的 “本地连接* 13 / Local Area Connection* 13” 是 Wi-Fi Direct、
 * 移动热点等临时虚拟网卡（常见地址 192.168.137.1），不能当作物理网卡。
 */
const WINDOWS_VIRTUAL_ADAPTER =
  /^(本地连接|无线网络连接|无线局域网|local area connection|wireless network connection)\s*\*/i

const PHYSICAL_ADAPTER =
  /^(en\d+|eth\d*|ethernet|wlan\d*|wi-?fi|wlp\d+|以太网|本地连接|无线网络连接|无线局域网)/i

function ipv4Octets(address: string): number[] | null {
  const octets = address.split('.').map(Number)
  return octets.length === 4 &&
    octets.every((value) => Number.isInteger(value) && value >= 0 && value <= 255)
    ? octets
    : null
}

/** RFC1918 私有内网地址。 */
function isPrivateIpv4(address: string): boolean {
  const octets = ipv4Octets(address)
  if (!octets) return false
  const [a, b] = octets
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

/** 不能作为局域网分享地址的网段：回环、链路本地、CGNAT、Clash TUN 等。 */
function isExcludedIpv4(address: string): boolean {
  const octets = ipv4Octets(address)
  if (!octets) return true
  const [a, b] = octets
  if (a === 0 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 192 && b === 0 && octets[2] === 0) return true
  return false
}

function ipv4PrefixLength(netmask?: string): number | null {
  if (!netmask) return null
  const octets = ipv4Octets(netmask)
  if (!octets) return null
  let bits = 0
  let seenZero = false
  for (const octet of octets) {
    for (let shift = 7; shift >= 0; shift -= 1) {
      const bit = (octet >> shift) & 1
      if (bit === 1) {
        if (seenZero) return null
        bits += 1
      } else {
        seenZero = true
      }
    }
  }
  return bits
}

/** /30、/31、/32 等点对点或单机子网通常是 VPN/隧道，而非物理局域网网段。 */
function isPointToPointSubnet(netmask?: string): boolean {
  const prefix = ipv4PrefixLength(netmask)
  return prefix !== null && prefix >= 30
}

function isVirtualAdapter(entry: NetworkAddressEntry): boolean {
  if (entry.virtual === true) return true
  const { name, description } = entry
  if (
    VIRTUAL_ADAPTER.test(name) ||
    WINDOWS_VIRTUAL_ADAPTER.test(name) ||
    name.includes('*') ||
    /^lo\d*$/i.test(name)
  ) {
    return true
  }
  if (
    description &&
    (VIRTUAL_ADAPTER.test(description) || VIRTUAL_ADAPTER_DESCRIPTION.test(description))
  ) {
    return true
  }
  return false
}

function adapterScore(entry: NetworkAddressEntry): number {
  let score = 0
  if (isVirtualAdapter(entry)) score -= 200
  else if (PHYSICAL_ADAPTER.test(entry.name)) score += 100
  if (isPrivateIpv4(entry.address)) score += 50
  if (entry.hasDefaultGateway === true) score += 40
  if (isPointToPointSubnet(entry.netmask)) score -= 80
  if (isExcludedIpv4(entry.address)) score -= 500
  return score
}

/**
 * 解析 Windows `ipconfig /all` 输出（兼容中英文），按 IPv4 地址提取网卡驱动描述与是否存在有效默认网关。
 * 这样即使 OpenVPN/SSL VPN 把虚拟网卡命名为“本地连接”，也能通过真实驱动描述与网关识别。
 */
export function parseWindowsIpconfig(output: string): Map<string, WindowsAdapterMeta> {
  const result = new Map<string, WindowsAdapterMeta>()
  let ips: string[] = []
  let description = ''
  let hasDefaultGateway = false
  let inGateway = false

  const flush = (): void => {
    for (const ip of ips) {
      result.set(ip, {
        ...(description ? { description } : {}),
        hasDefaultGateway
      })
    }
    ips = []
    description = ''
    hasDefaultGateway = false
    inGateway = false
  }

  for (const rawLine of output.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      inGateway = false
      continue
    }
    if (!/^\s/.test(rawLine)) {
      if (trimmed.endsWith(':')) flush()
      else inGateway = false
      continue
    }
    const field = rawLine.match(/^\s+([^:\r\n]+?)\s*:\s*(.*)$/)
    if (!field) {
      if (inGateway) {
        const octets = ipv4Octets(trimmed)
        if (octets && octets.some((value) => value !== 0)) hasDefaultGateway = true
      }
      continue
    }
    const label = field[1].replace(/[\s.]+$/g, '')
    const value = field[2].trim()
    inGateway = false
    if (/^(Description|描述)$/i.test(label)) {
      description = value
    } else if (/^(IPv4 Address|Autoconfiguration IPv4 Address|IPv4 地址|自动配置 IPv4 地址)$/i.test(label)) {
      const ipMatch = value.match(/^(\d{1,3}(?:\.\d{1,3}){3})/)
      if (ipMatch && ipv4Octets(ipMatch[1])) ips.push(ipMatch[1])
    } else if (/^(Default Gateway|默认网关)$/i.test(label)) {
      inGateway = true
      const gwMatch = value.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/)
      if (gwMatch) {
        const octets = ipv4Octets(gwMatch[1])
        if (octets && octets.some((item) => item !== 0)) hasDefaultGateway = true
      }
    }
  }
  flush()
  return result
}

function isIpv4(entry: NetworkAddressEntry): boolean {
  const family = String(entry.family)
  return family === 'IPv4' || family === '4'
}

/**
 * 选择用于局域网分享的本机地址。
 * 优先私有网段上的物理网卡；排除 VPN、Clash/Tailscale 等虚拟网卡与保留网段。
 */
export function pickLanAddress(entries: NetworkAddressEntry[]): string {
  const candidates = entries.filter(
    (entry) => !entry.internal && isIpv4(entry) && !isExcludedIpv4(entry.address)
  )
  const ranked = [...candidates].sort((a, b) => adapterScore(b) - adapterScore(a))
  const chosen =
    ranked.find((entry) => !isVirtualAdapter(entry) && isPrivateIpv4(entry.address)) ??
    ranked.find((entry) => !isVirtualAdapter(entry)) ??
    ranked[0]
  if (chosen) return chosen.address

  // 只有虚拟网卡或保留网段时，不编造可分享地址：回退到回环，
  // 调用方据此保留原始地址并提示，用户可手动配置 host_override。
  return '127.0.0.1'
}

/**
 * 分享服务地址（Share Address）的回退选择。
 * 与 pickLanAddress 不同：识别不到可分享地址时，仍取一个非回环 IPv4，
 * 避免把分享服务地址展示成 127.0.0.1；部署仍可通过 host_override 修正。
 */
export function pickShareAddress(entries: NetworkAddressEntry[]): string {
  const strict = pickLanAddress(entries)
  if (strict !== '127.0.0.1') return strict
  const fallback = entries.filter((entry) => !entry.internal && isIpv4(entry))
  const chosen = fallback.find((entry) => !isVirtualAdapter(entry)) ?? fallback[0]
  return chosen?.address ?? '127.0.0.1'
}
