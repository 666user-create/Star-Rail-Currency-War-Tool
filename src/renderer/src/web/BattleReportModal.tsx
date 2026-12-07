import React, { useCallback, useEffect, useState } from 'react'
import { defaultSeason } from '@shared/seasons'
import {
  requestBattleReport,
  type ReportScenario,
  type WebBattleReport
} from './webApi'

function buildMarkdownReport(report: WebBattleReport): string {
  const timeText = new Date(report.generatedAt).toLocaleString('zh-CN')
  return [
    `# ${report.title}`,
    ``,
    `> 数据范围：${report.seasonLabel} · 共 ${report.matchCount} 局 · 生成时间：${timeText}`,
    ``,
    `**核心总结**：${report.headline}`,
    ``,
    `## 战绩亮点与复盘`,
    ...report.highlights.map((item) => `- ${item}`),
    ``,
    `## 阵容与羁绊建议`,
    ...report.lineupAdvice.map((item) => `- ${item}`),
    ``,
    `## 下一阶段目标`,
    `- ${report.nextGoal}`,
    ``,
    `> 小奇美拉说怪话：${report.chimeraQuote}`
  ].join('\n')
}

export default function BattleReportModal({ onClose }: { onClose: () => void }) {
  const [season, setSeason] = useState<string>(() => defaultSeason())
  const [allSeasons, setAllSeasons] = useState(false)
  const [scenario, setScenario] = useState<ReportScenario>('real')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [report, setReport] = useState<WebBattleReport | null>(null)
  const [counts, setCounts] = useState<{ season: number; total: number } | null>(null)
  const [initialized, setInitialized] = useState(false)

  useEffect(() => {
    void window.api.getSettings().then(async (settings) => {
      const active = (settings.recordSeason ?? '').trim() || defaultSeason(Date.now(), {
        starts: settings.seasonStarts ?? {},
        ends: settings.seasonEnds ?? {}
      })
      setSeason(active)
      let useAll = false
      try {
        const [seasonOv, totalOv] = await Promise.all([
          window.api.overview(active),
          window.api.overview(null)
        ])
        setCounts({ season: seasonOv.total, total: totalOv.total })
        if (seasonOv.total === 0 && totalOv.total > 0) {
          useAll = true
          setAllSeasons(true)
        }
      } catch {
        // ignore count preview failure
      } finally {
        setInitialized(true)
        if (useAll) setAllSeasons(true)
      }
    }).catch(() => {
      setInitialized(true)
    })

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const generate = useCallback(async () => {
    setLoading(true)
    setError('')
    setNotice('')
    try {
      const next = await requestBattleReport({
        season: allSeasons ? null : season,
        scenario
      })
      setReport(next)
      if (next.chimeraQuote && !next.isSimulated) {
        window.api.petBubble({ text: next.chimeraQuote })
      }
    } catch (err) {
      setReport(null)
      setError(err instanceof Error ? err.message : '战报生成失败，请重试。')
    } finally {
      setLoading(false)
    }
  }, [allSeasons, scenario, season])

  useEffect(() => {
    if (!initialized) return
    if (scenario === 'real' && counts && counts.total === 0) {
      setReport(null)
      return
    }
    void generate()
  }, [initialized, scenario, allSeasons, season, counts, generate])

  const copyMarkdown = async () => {
    if (!report) return
    const md = buildMarkdownReport(report)
    try {
      await navigator.clipboard.writeText(md)
      setNotice('已复制 Markdown 战报到剪贴板 ✓')
    } catch {
      setNotice('浏览器未授予剪贴板权限，可直接点右侧「导出 .md」保存文件。')
    }
  }

  const downloadMarkdown = () => {
    if (!report) return
    const md = buildMarkdownReport(report)
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `货币战争战报-${report.seasonLabel}.md`
    document.body.appendChild(a)
    a.click()
    setTimeout(() => {
      URL.revokeObjectURL(url)
      a.remove()
    }, 1000)
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div
        className="modal web-ai-modal"
        role="dialog"
        aria-modal="true"
        aria-label="战报生成"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-title">
          <span>战报生成</span>
          <button type="button" className="tb-btn close" aria-label="关闭战报弹窗" onClick={onClose}>✕</button>
        </div>

        <div className="web-ai-body">
          <div className="web-ai-controls">
            <label>
              <span>数据来源 / 场景模拟</span>
              <select
                value={scenario}
                onChange={(e) => setScenario(e.target.value as ReportScenario)}
                disabled={loading}
              >
                <option value="real">真实战绩（当前数据库）</option>
                <option value="sim-starter">模拟：起步阶段 (6局/67%)</option>
                <option value="sim-unbeaten">模拟：全胜不败 (18局/100%)</option>
                <option value="sim-dominance">模拟：连胜统治 (40局/90%)</option>
                <option value="sim-overclock">模拟：高胜率上分 (28局/75%)</option>
                <option value="sim-slump">模拟：逆风止损 (32局/41%)</option>
                <option value="sim-grind">模拟：实战复盘 (45局/60%)</option>
              </select>
            </label>

            <label>
              <span>统计范围</span>
              <select
                value={allSeasons ? '__all__' : 'current'}
                onChange={(e) => setAllSeasons(e.target.value === '__all__')}
                disabled={loading || scenario !== 'real'}
              >
                <option value="current">当前赛季（{season}）</option>
                <option value="__all__">全部赛季汇总</option>
              </select>
            </label>
          </div>

          <div className="web-ai-provider-bar">
            <span className="settings-hint">
              {scenario === 'real'
                ? '纯本地统计规则即时计算 · 不联网 · 零 API 消耗'
                : '当前正在预览模拟场景数据 · 实际不修改你的真实战绩库'}
            </span>
            <button
              type="button"
              className="primary-btn"
              disabled={loading}
              onClick={() => void generate()}
            >
              {loading ? '正在生成…' : '重新生成战报'}
            </button>
          </div>

          {scenario === 'real' && counts && counts.total === 0 && (
            <div className="inline-status">
              当前数据库（<code>data/matches.db</code>）共有 <b>0</b> 局正式战绩。可点击{' '}
              <button
                type="button"
                className="tb-btn"
                style={{ margin: '0 4px', padding: '2px 8px' }}
                onClick={() => { onClose(); window.api.settingsOpen() }}
              >
                设置 → 恢复备份
              </button>
              导入本地数据，或在上方下拉框直接切换「模拟场景」预览战报效果。
            </div>
          )}

          {error && <div className="inline-error" role="alert">{error}</div>}
          {notice && <div className="inline-success" role="status">{notice}</div>}

          {report ? (
            <article className="web-ai-report-card">
              <header className="web-ai-report-head">
                <div>
                  <h3>{report.title}</h3>
                  <div className="web-ai-meta">
                    {report.seasonLabel} · 样本 {report.matchCount} 局 · {report.engineLabel}
                  </div>
                </div>
                <div className="web-ai-report-actions">
                  <button type="button" className="tb-btn" onClick={() => void copyMarkdown()}>复制战报</button>
                  <button type="button" className="tb-btn" onClick={downloadMarkdown}>导出 .md</button>
                </div>
              </header>

              <div className="web-ai-headline">{report.headline}</div>

              <div className="web-ai-grid">
                <section className="web-ai-section">
                  <h4>战绩亮点与复盘</h4>
                  <ul>
                    {report.highlights.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </section>

                <section className="web-ai-section">
                  <h4>阵容与羁绊建议</h4>
                  <ul>
                    {report.lineupAdvice.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </section>
              </div>

              <div className="web-ai-goal">
                <strong>下一阶段目标：</strong>
                <span>{report.nextGoal}</span>
              </div>

              <div className="web-ai-quote">
                <strong>小奇美拉说怪话：</strong>「{report.chimeraQuote}」
              </div>
            </article>
          ) : (
            <div className="web-ai-empty">
              选择「真实战绩」或任意「模拟场景」，即可在本地即时生成完整战报与建议。
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
