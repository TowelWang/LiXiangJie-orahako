/*
 * 根据已打包的 ZIP 生成市场发布元数据：
 *   market/plugins.json                                本地市场索引草稿（供 orahako verify-market 校验）
 *   market/registry/cn.lixiangjie.terminal.json         提交到 orahako-community/plugin-registry 的 plugins/<id>.json
 *   （未提供 --repository / --source-ref 时改为输出 market/registry-entry.template.json 模板）
 *
 * 用法：
 *   node scripts/build-market.mjs
 *   node scripts/build-market.mjs --repository <owner/repo> --source-ref <commit-sha> [--homepage <url>] [--trust verified]
 */
import { createHash } from "node:crypto"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { inspectPluginArchive } from "@orahako/cli"
import { unzipSync, zipSync } from "fflate"

// 注册表会用固定 1980-01-01 mtime、按路径排序、level 9 重新打包源码构建产物（fflate zipSync），
// 再以规范 ZIP 的 sha256/size 校验条目；这里先做同样的规范化，保证本地包与注册表构建逐字节一致。
const CANONICAL_MTIME = new Date(1980, 0, 1, 0, 0, 0)

function canonicalizeZip(bytes) {
  const files = unzipSync(bytes)
  const ordered = {}
  for (const name of Object.keys(files).sort()) {
    ordered[name] = [files[name], { level: 9, mtime: CANONICAL_MTIME }]
  }
  return zipSync(ordered)
}

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")
const MARKET_DIR = path.join(ROOT, "market")
const REGISTRY_DIR = path.join(MARKET_DIR, "registry")

const args = {}
for (let index = 2; index < process.argv.length; index += 1) {
  const token = process.argv[index]
  if (!token.startsWith("--")) continue
  const key = token.slice(2)
  const next = process.argv[index + 1]
  if (next !== undefined && !next.startsWith("--")) {
    args[key] = next
    index += 1
  } else {
    args[key] = "true"
  }
}

const repository = args.repository && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(args.repository)
  ? args.repository
  : undefined
const homepage = args.homepage ?? (repository ? `https://github.com/${repository}` : undefined)
const sourceRef = args["source-ref"]
// 注册表仓库的单测要求 plugins/*.json 的 trust 为 verified（注册表默认值；新插件审核由 PR 流程负责）
const trust = args.trust === "unreviewed" ? "unreviewed" : "verified"
const publishedAt = args["published-at"] ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z")

const FIRST_RELEASE_CHANGELOG =
  "首个正式版：附近车辆地图与运营区、扫码识车、查车响铃与解锁、还车复核、临时停车（默认 9 分钟自动还车并重新解锁）、骑行记录/轨迹/计费明细、骑行卡与账户管理，并接入全局骑行底栏。"

async function readOlderRegistryVersions(pluginId, nextVersion) {
  // 已发布的 plugins/<id>.json（通常同步自注册表 upstream/main）里的历史版本必须原样保留
  const entryPath = path.join(REGISTRY_DIR, `${pluginId}.json`)
  try {
    const existing = JSON.parse(await readFile(entryPath, "utf8"))
    if (!Array.isArray(existing.versions)) return []
    return existing.versions.filter((entry) => entry && entry.version !== nextVersion)
  } catch {
    return []
  }
}

async function main() {
  const pluginId = "cn.lixiangjie.terminal"
  const manifest = JSON.parse(await readFile(path.join(ROOT, "manifest.json"), "utf8"))
  const zipName = `${pluginId}-${manifest.version}.zip`
  const zipPath = path.join(ROOT, zipName)
  const rawBytes = new Uint8Array(await readFile(zipPath))
  const canonicalBytes = canonicalizeZip(rawBytes)
  const rawSha = createHash("sha256").update(rawBytes).digest("hex")
  const canonicalSha = createHash("sha256").update(canonicalBytes).digest("hex")
  if (rawSha !== canonicalSha) {
    await writeFile(zipPath, canonicalBytes)
    console.log(`canonicalized ${zipName}: ${rawSha.slice(0, 12)}… -> ${canonicalSha.slice(0, 12)}…`)
  }
  const archive = await inspectPluginArchive(zipPath)
  const { name, description: summary, author, icon, categories } = archive.manifest
  const meta = archive.releaseMetadata

  const zipUrl = `https://orahako-cdn.uwen.me/plugins/${archive.id}/${archive.version}.zip`
  const changelog =
    args.changelog ?? (archive.version === "1.0.0" ? FIRST_RELEASE_CHANGELOG : "")
  const olderVersions = await readOlderRegistryVersions(pluginId, archive.version)

  // 与 SDK / 注册表字段顺序保持一致
  const release = {
    version: meta.version,
    apiVersion: meta.apiVersion,
    ...(meta.minAppVersion ? { minAppVersion: meta.minAppVersion } : {}),
    ...(meta.nativeCapabilities ? { nativeCapabilities: meta.nativeCapabilities } : {}),
    ...(meta.hosts ? { hosts: meta.hosts } : {}),
    ...(typeof meta.customHosts === "boolean" ? { customHosts: meta.customHosts } : {}),
    ...(meta.inject ? { inject: meta.inject } : {}),
    ...(meta.provides ? { provides: meta.provides } : {}),
    ...(meta.requires ? { requires: meta.requires } : {}),
    ...(meta.formFactors ? { formFactors: meta.formFactors } : {}),
    ...(meta.scopes ? { scopes: meta.scopes } : {}),
    platforms: ["*"],
    zipUrl,
    sha256: archive.sha256,
    size: archive.size,
    publishedAt,
    ...(changelog ? { changelog } : {}),
  }

  const publicOlderVersions = olderVersions.map((entry) => {
    const { sourceRef: _ignored, ...publicEntry } = entry
    return publicEntry
  })

  const plugin = {
    id: archive.id,
    name,
    summary,
    author,
    trust,
    ...(repository ? { repository } : {}),
    ...(homepage ? { homepage } : {}),
    ...(icon ? { icon } : {}),
    categories: [...categories],
    versions: [release, ...publicOlderVersions],
  }

  const index = {
    schemaVersion: 1,
    updatedAt: publishedAt,
    plugins: [plugin],
  }

  // 注册表仓库里的 plugins/<id>.json：包含 repository / homepage / sourceRef 等字段
  const complete = Boolean(repository && sourceRef)
  const registryEntry = {
    id: archive.id,
    name,
    summary,
    author,
    homepage: homepage ?? "https://github.com/<你的 GitHub 用户名>/<仓库名>",
    ...(icon ? { icon } : {}),
    categories: [...categories],
    repository: repository ?? "<你的 GitHub 用户名>/<仓库名>",
    ...(args["source-path"] ? { sourcePath: args["source-path"] } : {}),
    trust,
    versions: [
      {
        ...release,
        sourceRef: sourceRef ?? "<发布提交的 commit SHA>",
      },
      ...olderVersions,
    ],
  }

  await mkdir(MARKET_DIR, { recursive: true })
  await writeFile(path.join(MARKET_DIR, "plugins.json"), `${JSON.stringify(index, null, 2)}\n`, "utf8")

  const templatePath = path.join(MARKET_DIR, "registry-entry.template.json")
  if (complete) {
    await mkdir(REGISTRY_DIR, { recursive: true })
    await writeFile(
      path.join(REGISTRY_DIR, `${archive.id}.json`),
      `${JSON.stringify(registryEntry, null, 2)}\n`,
      "utf8"
    )
    await rm(templatePath, { force: true })
    console.log(`registry entry written: market/registry/${archive.id}.json`)
  } else {
    await writeFile(templatePath, `${JSON.stringify(registryEntry, null, 2)}\n`, "utf8")
    console.log("repository / sourceRef not provided; wrote market/registry-entry.template.json")
  }

  console.log(
    JSON.stringify(
      { id: archive.id, version: archive.version, size: archive.size, sha256: archive.sha256, zipUrl },
      null,
      2
    )
  )
}

await main()
