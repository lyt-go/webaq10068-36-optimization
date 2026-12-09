// 一键核验：启动 gzip 生产预览 → 首屏性能（3/590 条，45000 B 预算）
// → 撤回续办全场景（两轮 + 控制组 + 幂等 + 重开持久化）。
// 用法：先在 frontend 目录执行 npm run build，然后：
//   node /workspace/verify/scripts/run-all.mjs
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const verifyDir = path.resolve(here, '..')
const reportDir = path.join(verifyDir, 'reports')
const ROOT = path.resolve(verifyDir, '..')
const DIST = path.join(ROOT, 'frontend', 'dist')
const PORT = Number(process.env.RUNALL_PORT || 4280)
const BASE = `http://127.0.0.1:${PORT}`
// 注意：不要使用 4190 —— 它在 Node/Undici 的 fetch 阻断端口清单里，
// 会让健康检查的 fetch 报 “bad port”（curl/Chromium 不受影响）。

fs.mkdirSync(reportDir, { recursive: true })

function runNode(script, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(here, script)], {
      cwd: verifyDir,
      env: { ...process.env, ...env },
      stdio: 'inherit',
    })
    child.on('exit', (code) => resolve({ script, code: code ?? -1 }))
  })
}

async function waitForServer() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${BASE}/cookie`)
      if (res.ok) return true
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

const serverLog = path.join(reportDir, 'server-runall-js-bytes.jsonl')
fs.writeFileSync(serverLog, '')
const server = spawn(process.execPath, [path.join(here, 'gzip-preview.mjs'), DIST, String(PORT), serverLog], {
  cwd: verifyDir,
  stdio: ['ignore', 'pipe', 'pipe'],
})
server.stdout.on('data', (d) => process.stdout.write(`[preview] ${d}`))
server.stderr.on('data', (d) => console.error(`[preview-err] ${d}`))

const results = { startedAt: new Date().toISOString(), base: BASE, steps: [] }
try {
  const up = await waitForServer()
  if (!up) throw new Error('gzip preview server failed to start')

  const perf = await runNode('perf-check.mjs', { PREVIEW_BASE: BASE })
  results.steps.push(perf)

  const scenario = await runNode('scenario.mjs', { SCENARIO_PORT: '4281' })
  results.steps.push(scenario)

  let perfReport = null
  let scenarioReport = null
  try { perfReport = JSON.parse(fs.readFileSync(path.join(reportDir, 'perf.json'), 'utf8')) } catch { /* */ }
  try { scenarioReport = JSON.parse(fs.readFileSync(path.join(reportDir, 'scenario-report.json'), 'utf8')) } catch { /* */ }
  results.perfPass = perfReport?.pass ?? false
  results.scenarioSummary = scenarioReport?.summary ?? null
  results.finishedAt = new Date().toISOString()
  results.pass = perf.code === 0 && scenario.code === 0 && results.perfPass && (scenarioReport?.summary?.failed ?? 1) === 0
  fs.writeFileSync(path.join(reportDir, 'run-all-summary.json'), JSON.stringify(results, null, 2))
  console.log('\n===== RUN ALL SUMMARY =====')
  console.log(JSON.stringify(results, null, 2))
  process.exitCode = results.pass ? 0 : 1
} catch (error) {
  console.error('RUN-ALL FATAL:', error)
  results.fatal = String(error?.stack || error)
  fs.writeFileSync(path.join(reportDir, 'run-all-summary.json'), JSON.stringify(results, null, 2))
  process.exitCode = 2
} finally {
  server.kill('SIGTERM')
}
