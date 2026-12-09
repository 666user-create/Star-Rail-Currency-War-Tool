import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { parsePastedOcrText } from '../src/shared/ocrParser.ts'

const DESKTOP_DIRS = [
  'src/renderer/src/panel',
  'src/renderer/src/pet',
  'src/renderer/src/bubble',
  'src/renderer/src/timer',
  'src/renderer/src/tray-menu',
  'src/renderer/src/celebration',
  'src/renderer/src/wizard',
  'src/main',
  'src/preload',
  'src/shared'
]

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return []
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full))
    else if (/\.(ts|tsx|css|html)$/.test(entry.name)) out.push(full)
  }
  return out
}

test('desktop modules never import web wrappers or call /api/ endpoints', () => {
  for (const dir of DESKTOP_DIRS) {
    for (const file of walkFiles(dir)) {
      const text = fs.readFileSync(file, 'utf8')
      assert.equal(/from\s+['"][^'"]*\/web\//.test(text), false, `${file} must not import web/`)
      assert.equal(/fetch\(\s*['"]\/api\//.test(text), false, `${file} must not call /api/`)
    }
  }
})

test('Electron main and preload expose text OCR and local battle report handlers', () => {
  const preload = fs.readFileSync('src/preload/index.ts', 'utf8')
  const main = fs.readFileSync('src/main/index.ts', 'utf8')
  const panelCss = fs.readFileSync('src/renderer/src/panel/styles.css', 'utf8')

  assert.match(preload, /recognizeDraftWithText/)
  assert.match(preload, /draft:recognize-text/)
  assert.match(preload, /generateBattleReport/)
  assert.match(preload, /report:generate/)
  assert.match(preload, /onPetRecover/)

  assert.match(main, /panelHandle\('draft:recognize-text'/)
  assert.match(main, /panelHandle\('report:generate'/)
  assert.match(main, /generateLocalBattleReport/)

  assert.match(panelCss, /\.web-ai-modal\b/)
  assert.match(panelCss, /\.ocr-paste-box\b/)
})

test('parsePastedOcrText extracts settlement fields for desktop offline text parsing', () => {
  const sample = [
    '对局胜利',
    'SSS',
    '标准博弈 紫金2',
    '小队生命值 92',
    '我的阵容',
    '羁绊信息',
    '投资环境',
    '职级晋升 紫金3',
    '返回货币战争'
  ].join('\n')

  const parsed = parsePastedOcrText(sample)
  assert.equal(parsed.pageKind, 'settlement')
  assert.equal(parsed.fields.result, 'win')
  assert.equal(parsed.fields.mode, 'standard')
  assert.equal(parsed.fields.rating, undefined)
  assert.equal(parsed.fields.squadHp, 92)
  assert.equal(parsed.fields.rankBefore, '紫金2')
  assert.equal(parsed.fields.rankAfter, '紫金3')
  assert.equal(parsed.fields.rankChange, 1)
})
