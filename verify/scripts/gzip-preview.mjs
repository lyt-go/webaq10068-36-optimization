// gzip 本地生产预览服务器：托管 frontend/dist，对文本资源实时 gzip，
// 发送 Cache-Control: no-store，并把每个 JS 响应的线上字节数记录为 JSONL。
// 用法：node scripts/gzip-preview.mjs [distDir] [port] [logFile]
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const defaultDist = path.resolve(here, '../../frontend/dist')
const distDir = path.resolve(process.argv[2] || defaultDist)
const port = Number(process.argv[3] || 4180)
const logFile = process.argv[4] || path.resolve(here, '../reports/server-js-bytes.jsonl')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

const compressible = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.map'])
const gzCache = new Map()

function gzipBuffer(buffer) {
  const key = `${buffer.length}`
  // 按内容缓存过于浪费；文件名+mtime 由调用处保证，这里直接同步压缩（构建产物很小）。
  return zlib.gzipSync(buffer, { level: 9 })
}

function appendLog(record) {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    fs.appendFileSync(logFile, JSON.stringify(record) + '\n')
  } catch {
    /* 日志失败不影响预览 */
  }
}

function sendFile(req, res, filePath, urlPath) {
  let stat
  try {
    stat = fs.statSync(filePath)
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('not found')
    return
  }
  if (stat.isDirectory()) {
    filePath = path.join(filePath, 'index.html')
  }
  const ext = path.extname(filePath).toLowerCase()
  const type = MIME[ext] || 'application/octet-stream'
  const acceptGzip = /gzip/.test(req.headers['accept-encoding'] || '')
  const raw = fs.readFileSync(filePath)
  const useGzip = acceptGzip && compressible.has(ext)
  const body = useGzip ? gzipBuffer(raw) : raw
  const headers = {
    'Content-Type': type,
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Pragma': 'no-cache',
    'Content-Length': body.length,
  }
  if (useGzip) headers['Content-Encoding'] = 'gzip'
  res.writeHead(200, headers)
  res.end(body)
  if (ext === '.js' || ext === '.mjs') {
    appendLog({
      t: Date.now(),
      url: urlPath,
      file: path.relative(distDir, filePath).split(path.sep).join('/'),
      rawBytes: raw.length,
      wireBytes: body.length,
      encoding: useGzip ? 'gzip' : 'identity',
    })
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  let pathname = decodeURIComponent(url.pathname)
  // 防路径穿越
  const safeResolve = (p) => {
    const resolved = path.resolve(distDir, '.' + p)
    if (!resolved.startsWith(distDir)) return null
    return resolved
  }
  let filePath = safeResolve(pathname)
  if (!filePath) {
    res.writeHead(403); res.end('forbidden'); return
  }
  try {
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      sendFile(req, res, filePath, pathname)
      return
    }
  } catch { /* fallthrough to SPA */ }
  // SPA 回退：/cookie、/form 等前端路由都返回 index.html
  const indexPath = path.join(distDir, 'index.html')
  sendFile(req, res, indexPath, pathname)
})

server.listen(port, '127.0.0.1', () => {
  console.log(`gzip preview serving ${distDir} at http://127.0.0.1:${port} (gzip level 9, no-store)`)
  console.log(`js byte log: ${logFile}`)
})

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => process.exit(0)))
}
