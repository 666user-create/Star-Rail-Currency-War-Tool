import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import initSqlJs from 'sql.js'
import { Repository } from '../src/main/repository.ts'

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'currency-war-repository-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  return { directory, file: path.join(directory, 'matches.db') }
}

const match = (patch = {}) => ({
  startedAt: 1000, endedAt: 601000, durationSec: 600, result: 'win', lineup: ['追击'], bonds: ['燃血×2'],
  rankChange: 1, season: '零和博弈', source: 'manual', screenshotPath: 'original.png',
  confidence: null, note: null, mode: 'standard', rankBefore: '财富造物主19',
  rankAfter: '财富造物主20', rating: 'B', squadHp: 21, ...patch
})

async function legacyDatabase(file) {
  const SQL = await initSqlJs()
  const database = new SQL.Database()
  database.run(`CREATE TABLE matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT, started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL,
    duration_sec INTEGER NOT NULL, result TEXT NOT NULL, lineup_json TEXT, rank_change INTEGER,
    season TEXT NOT NULL, source TEXT NOT NULL, screenshot_path TEXT, confidence REAL, note TEXT
  )`)
  database.run(`INSERT INTO matches VALUES
    (7,1000,101000,100,'win','["演示羁绊"]',99,'旧赛季','demo',NULL,NULL,'旧演示'),
    (9,2000,202000,200,'loss','["追击"]',0,'旧赛季','manual','old.png',NULL,'保留真实记录')`)
  database.run("UPDATE sqlite_sequence SET seq=40 WHERE name='matches'")
  fs.writeFileSync(file, database.export())
  database.close()
}

test('新库不自动灌演示记录，重启仍为空库', async (t) => {
  const { file } = fixture(t)
  let repository = await Repository.create(file)
  assert.equal(repository.count(true), 0)
  assert.deepEqual(repository.list(), [])
  assert.equal(repository.overview().avgDurationSec, null)
  repository.close()
  repository = await Repository.create(file)
  assert.equal(repository.count(true), 0)
  repository.close()
})

test('迁移旧NOT NULL库保留demo、真实记录、ID和自增序号，并支持未知时长', async (t) => {
  const { file } = fixture(t)
  await legacyDatabase(file)
  let repository = await Repository.create(file)
  assert.equal(repository.count(), 1)
  assert.equal(repository.count(true), 2)
  assert.deepEqual(repository.list().map((item) => item.id), [9])
  assert.equal(repository.byId(7).source, 'demo')
  assert.equal(repository.byId(9).note, '保留真实记录')
  assert.equal(repository.byId(9).mode, null)
  const imported = repository.insert(match({ startedAt: null, durationSec: null }), 'imported-draft')
  assert(imported.id > 40)
  repository.close()
  repository = await Repository.create(file)
  const saved = repository.byDraftId('imported-draft')
  assert.equal(saved.startedAt, null)
  assert.equal(saved.durationSec, null)
  assert.equal(saved.mode, 'standard')
  assert.equal(saved.rankAfter, '财富造物主20')
  assert.equal(saved.squadHp, 21)
  assert.equal(repository.count(true), 3)
  repository.close()
})

test('所有统计排除演示，未知时长不当0计平均/直方图，未知开局时间不计活跃时段', async (t) => {
  const { file } = fixture(t)
  const repository = await Repository.create(file)
  repository.insert(match({ source: 'demo', durationSec: 9000, rankChange: 99, lineup: ['演示'] }))
  repository.insert(match({ startedAt: new Date(2026, 9, 28, 8).getTime(), rankChange: 3 }))
  repository.insert(match({ startedAt: null, endedAt: 602000, durationSec: null, result: 'loss', rankChange: null }))
  repository.insert(match({ startedAt: new Date(2026, 9, 28, 9).getTime(), endedAt: 603000, durationSec: 120, result: 'suspected', rankChange: null }))
  const overview = repository.overview()
  assert.equal(overview.total, 3)
  assert.equal(overview.wins, 1)
  assert.equal(overview.losses, 1)
  assert.equal(overview.winRate, 0.5)
  assert.equal(overview.totalDurationSec, 720)
  assert.equal(overview.avgDurationSec, 600)
  assert.equal(overview.knownDurationGames, 2)
  assert.equal(overview.unknownDurationGames, 1)
  assert.equal(overview.bestWinStreak, 1)
  assert.equal(overview.bestLossStreak, 1)
  assert.deepEqual(repository.lineupStats(), [{ lineup: '追击', games: 2, wins: 1, winRate: 0.5 }])
  // 段位曲线读「玩家实际填写的段位」（rank_after），不按血量推导。
  // match() 默认 rankAfter='财富造物主20' → A8(序号8)×1000 + 小段位20 = 8020。
  //
  // 满级截断：三条记录都是 A8-20（已达最高段位），
  // 按新规则曲线在第一局就封顶停止记录。
  //
  // 起点：新增「第一条记录的结算前段位」作为曲线起点（match() 默认 rankBefore='财富造物主19'），
  // 这样低段位也能计入走势；时间戳取第一局 ended_at - 1 保证排在最前。
  assert.deepEqual(repository.rankCurve(), [
    // 起点是合成点（第一局的结算前段位），本身不代表一局 → before 为 null
    { time: 600999, cumulative: 8019, before: null, label: '财富造物主19', result: null },
    { time: 601000, cumulative: 8020, before: 8019, label: '财富造物主20', result: 'win' }
  ])
  // 分档：<50 / 50-60 / 60-70 / 70-80 / 80-90 / >90（分钟）
  // 本测试里有一局 600 秒 = 10 分钟，落在「<50」档
  assert.deepEqual(repository.durationHistogram().map((bucket) => bucket.count), [1, 0, 0, 0, 0, 0])
  const hours = repository.hourHistogram()
  assert.equal(hours.reduce((sum, bucket) => sum + bucket.count, 0), 2)
  assert.equal(hours[8].count, 1)
  assert.equal(hours[9].count, 1)
  repository.close()
})

test('同一草稿重复确认及重启后重试只保留一条，数据库同时有唯一约束', async (t) => {
  const { file } = fixture(t)
  let repository = await Repository.create(file)
  const first = repository.insert(match(), 'draft-once')
  const repeated = repository.insert(match({ result: 'loss', durationSec: null }), 'draft-once')
  assert.equal(repeated.id, first.id)
  assert.equal(repeated.result, 'win')
  assert.equal(repository.count(), 1)
  repository.close()
  repository = await Repository.create(file)
  assert.equal(repository.insert(match(), 'draft-once').id, first.id)
  repository.close()
  const SQL = await initSqlJs()
  const database = new SQL.Database(fs.readFileSync(file))
  assert.throws(() => database.run("INSERT INTO matches (started_at,ended_at,duration_sec,result,season,source,draft_id) VALUES (1,2,1,'win','赛季','manual','draft-once')"), /UNIQUE/)
  database.close()
})

test('只有未知胜负时长或中断/待核实局时，平均单局显示未知而不是0', async (t) => {
  const { file } = fixture(t)
  const repository = await Repository.create(file)
  repository.insert(match({ result: 'win', durationSec: null }))
  repository.insert(match({ result: 'interrupted', durationSec: 120 }))
  repository.insert(match({ result: 'suspected', durationSec: 240 }))
  const overview = repository.overview()
  assert.equal(overview.avgDurationSec, null)
  assert.equal(overview.knownDurationGames, 2)
  assert.equal(overview.unknownDurationGames, 1)
  assert.equal(overview.totalDurationSec, 360)
  assert.equal(repository.durationHistogram().reduce((sum, item) => sum + item.count, 0), 0)
  repository.close()
})

test('段位曲线只取最近有段位数据的赛季，且按实际填写的段位绘制', async (t) => {
  const { file } = fixture(t)
  const repository = await Repository.create(file)
  // 曲线改为读 rank_after（玩家实际段位），不再按血量推导
  repository.insert(match({ season: '旧赛季', endedAt: 1000, rankAfter: 'A8 财富造物主' }))
  repository.insert(match({ season: '新赛季', endedAt: 2000, rankAfter: 'A5 紫金1' }))
  repository.insert(match({ season: '新赛季', endedAt: 3000, rankAfter: 'A5 紫金3' }))
  repository.insert(match({ season: '', endedAt: 4000, rankAfter: 'A8 财富造物主' }))
  repository.insert(match({ season: '   ', endedAt: 4100, rankAfter: 'A8 财富造物主' }))
  repository.insert(match({ season: '未标注', endedAt: 4200, rankAfter: 'A8 财富造物主' }))
  repository.insert(match({ season: ' 未标注 ', endedAt: 4300, rankAfter: 'A8 财富造物主' }))
  // 未来赛季这条没有段位 → 曲线里不出现
  repository.insert(match({ season: '未来赛季', endedAt: 5000, rankAfter: null }))
  repository.insert(match({ source: 'demo', season: '演示赛季', endedAt: 6000, rankAfter: 'A8 财富造物主' }))
  assert.deepEqual(repository.rankCurve(), [
    // before 取该局自己填的结算前段位（match() 默认 rankBefore='财富造物主19' → 8019）
    { time: 2000, cumulative: 5001, before: 8019, label: 'A5 紫金1', result: 'win' },
    { time: 3000, cumulative: 5003, before: 8019, label: 'A5 紫金3', result: 'win' }
  ])
  repository.close()
})

test('段位曲线：按玩家实际填写的结算后段位绘制（大段序号×10+小段）', async (t) => {
  const { file } = fixture(t)
  const repository = await Repository.create(file)
  const season = '零和博弈'
  // 实测真实进度：A6投资大师1 → 4 → 7 → A6投资大师9
  repository.insert(match({ season, endedAt: 1000, rankAfter: 'A6 投资大师1' }))
  repository.insert(match({ season, endedAt: 2000, rankAfter: 'A6 投资大师4' }))
  repository.insert(match({ season, endedAt: 3000, rankAfter: '投资大师7' }))
  repository.insert(match({ season, endedAt: 4000, rankAfter: 'A6 投资大师9' }))
  const curve = repository.rankCurve(season)
  assert.deepEqual(curve.map((p) => p.cumulative), [6001, 6004, 6007, 6009], '直接反映真实段位位置')
  assert.deepEqual(curve.map((p) => p.label), ['A6 投资大师1', 'A6 投资大师4', '投资大师7', 'A6 投资大师9'])
  repository.close()
})

test('段位曲线：跨大段时数值跨越（晋级赛也体现在跳变里）', async (t) => {
  const { file } = fixture(t)
  const repository = await Repository.create(file)
  const season = '零和博弈'
  repository.insert(match({ season, endedAt: 1000, rankAfter: 'A5 紫金3' }))   // 53
  repository.insert(match({ season, endedAt: 2000, rankAfter: 'A6 投资大师1' })) // 61，跨大段跳 8
  repository.insert(match({ season, endedAt: 3000, rankAfter: 'A7 资本帝王1' })) // 71
  const curve = repository.rankCurve(season)
  assert.deepEqual(curve.map((p) => p.cumulative), [5003, 6001, 7001])
  // 关键：A5 任意小段都必须低于 A6 任意小段
  assert.ok(curve[0].cumulative < curve[1].cumulative)
  repository.close()
})

test('段位曲线：没填段位的记录被跳过，不瞎画', async (t) => {
  const { file } = fixture(t)
  const repository = await Repository.create(file)
  const season = '零和博弈'
  repository.insert(match({ season, endedAt: 1000, rankAfter: 'A5 紫金1', rankBefore: null }))
  // 显式清空两种段位字段，模拟「都没填」
  repository.insert(match({ season, endedAt: 2000, rankAfter: null, rankBefore: null }))
  repository.insert(match({ season, endedAt: 3000, rankAfter: '', rankBefore: '' }))
  repository.insert(match({ season, endedAt: 4000, rankAfter: 'A5 紫金2', rankBefore: null }))
  const curve = repository.rankCurve(season)
  assert.equal(curve.length, 2, '没填段位的点不出现')
  assert.deepEqual(curve.map((p) => p.cumulative), [5001, 5002])
  repository.close()
})

test('段位曲线：结算后没填时回落到结算前段位', async (t) => {
  const { file } = fixture(t)
  const repository = await Repository.create(file)
  const season = '零和博弈'
  repository.insert(match({ season, endedAt: 1000, rankAfter: 'A5 紫金1' }))
  repository.insert(match({ season, endedAt: 2000, rankAfter: null, rankBefore: 'A5 紫金2' }))
  const curve = repository.rankCurve(season)
  assert.deepEqual(curve.map((p) => p.cumulative), [5001, 5002], '用结算前位置补上')
  repository.close()
})

test('待核实和中断局打断连胜连败，不把未证明连续的胜负合并', async (t) => {
  const { file } = fixture(t)
  const repository = await Repository.create(file)
  const results = ['win', 'suspected', 'win', 'interrupted', 'win', 'loss', 'loss', 'suspected', 'loss']
  results.forEach((result, index) => repository.insert(match({ result, endedAt: (index + 1) * 1000 })))
  const overview = repository.overview()
  assert.equal(overview.bestWinStreak, 1)
  assert.equal(overview.bestLossStreak, 2)
  assert.equal(overview.wins, 3)
  assert.equal(overview.losses, 3)
  assert.equal(overview.winRate, 0.5)
  repository.close()
})

test('原子替换失败不改磁盘或内存，恢复后重试只插入一次', async (t) => {
  const { file, directory } = fixture(t)
  const repository = await Repository.create(file)
  const previous = fs.readFileSync(file)
  const original = fs.renameSync
  const blocked = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file) throw new Error('模拟写盘失败')
    return original(from, to)
  })
  assert.throws(() => repository.insert(match(), 'retry-draft'), /模拟写盘失败/)
  assert.equal(repository.count(), 0)
  assert.equal(repository.byDraftId('retry-draft'), null)
  assert.deepEqual(fs.readFileSync(file), previous)
  blocked.mock.restore()
  repository.insert(match(), 'retry-draft')
  assert.equal(repository.count(), 1)
  assert.deepEqual(fs.readdirSync(directory), ['matches.db'])
  repository.close()
  const restarted = await Repository.create(file)
  assert.equal(restarted.count(), 1)
  restarted.close()
})

test('旧库迁移写盘失败保留原字节，可恢复后重试迁移', async (t) => {
  const { file } = fixture(t)
  await legacyDatabase(file)
  const previous = fs.readFileSync(file)
  const original = fs.renameSync
  const blocked = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file) throw new Error('模拟迁移写盘失败')
    return original(from, to)
  })
  await assert.rejects(Repository.create(file), /模拟迁移写盘失败/)
  assert.deepEqual(fs.readFileSync(file), previous)
  blocked.mock.restore()
  const repository = await Repository.create(file)
  assert.equal(repository.count(true), 2)
  assert.equal(repository.byId(7).note, '旧演示')
  repository.close()
})

test('损坏的旧数据库不会被空库静默覆盖', async (t) => {
  const { file } = fixture(t)
  const original = Buffer.from('这不是SQLite文件')
  fs.writeFileSync(file, original)
  await assert.rejects(Repository.create(file))
  assert.deepEqual(fs.readFileSync(file), original)
})

test('满级之后所有统计停止：满级后的对局不计入满级卡（局数/胜率/时长/连胜）', async (t) => {
  const { file } = fixture(t)
  const repository = await Repository.create(file)
  const S = '满级停统计'
  // 第 1 局打到 A8·20（满级）
  repository.insert(match({ season: S, endedAt: 1000, rankBefore: 'A8 财富造物主18', rankAfter: 'A8 财富造物主20', result: 'win', durationSec: 600 }))
  // 之后又打了两局（一负一胜），不应计入满级卡
  repository.insert(match({ season: S, endedAt: 2000, rankBefore: 'A8 财富造物主20', rankAfter: 'A8 财富造物主20', result: 'loss', durationSec: 900 }))
  repository.insert(match({ season: S, endedAt: 3000, rankBefore: 'A8 财富造物主20', rankAfter: 'A8 财富造物主20', result: 'win', durationSec: 900 }))

  const data = repository.celebrationData(S)
  assert.ok(data, '应识别为满级')
  assert.equal(data.total, 1, '只统计到满级那一局')
  assert.equal(data.wins, 1)
  assert.equal(data.losses, 0)
  assert.equal(data.winRate, 1)
  assert.equal(data.totalDurationSec, 600, '满级后的时长不计入')
  assert.equal(data.bestWinStreak, 1)
  assert.equal(data.curve.length, 2, '起点 + 满级那一局')
  // 但赛季总览仍统计全部对局（那是赛季层面的数据，不是满级卡）
  assert.equal(repository.overview(S).total, 3)
  repository.close()
})

test('导出战绩为 CSV：包含表头与全部对局，字段正确转义', async (t) => {
  const { file } = fixture(t)
  const repository = await Repository.create(file)
  repository.insert(match({ season: 'S1', endedAt: 1000, rankBefore: 'A5 紫金1', rankAfter: 'A6 投资大师1', rating: 'SSS', lineup: ['追击', '燃血'], bonds: ['连击'], note: '普通,带逗号' }))
  repository.insert(match({ season: 'S1', endedAt: 2000, rankBefore: 'A6 投资大师1', rankAfter: 'A6 投资大师4', rating: 'A', result: 'loss' }))

  const csv = repository.exportCsv()
  const lines = csv.split('\r\n')
  assert.ok(csv.startsWith('﻿'), 'CSV 应以 BOM 开头，方便 Excel 识别 UTF-8')
  assert.equal(lines[0].replace(/^\uFEFF/, ''), '局号,开始时间,结束时间,时长(分),结果,结算前段位,结算后段位,段位变化,评级,阵容,羁绊,赛季,模式,备注')
  assert.equal(lines.length, 3, '表头 + 2 局')
  // 含逗号的字段要被引号包裹（倒序：2000 局在前，1000 局在后）
  assert.ok(lines[1].includes('A'), '第一局（2000）评级 A')
  assert.ok(lines[2].includes('SSS'), '第二局（1000）评级 SSS')
  assert.ok(lines[2].includes('"普通,带逗号"'), '含逗号的备注应被引号转义')
  repository.close()
})

test('时长分布：按 6 档分桶并准确统计每档胜负场次', async (t) => {
  const { file } = fixture(t)
  const repository = await Repository.create(file)
  repository.insert(match({ result: 'loss', durationSec: 15 * 60 }))  // <50
  repository.insert(match({ result: 'win', durationSec: 24 * 60 }))   // <50
  repository.insert(match({ result: 'loss', durationSec: 32 * 60 }))  // <50
  repository.insert(match({ result: 'win', durationSec: 42 * 60 }))   // <50
  repository.insert(match({ result: 'win', durationSec: 55 * 60 }))   // 50-60
  repository.insert(match({ result: 'win', durationSec: 65 * 60 }))   // 60-70
  repository.insert(match({ result: 'win', durationSec: 75 * 60 }))   // 70-80
  repository.insert(match({ result: 'loss', durationSec: 84 * 60 }))  // 80-90
  repository.insert(match({ result: 'win', durationSec: 95 * 60 }))   // >90

  const hist = repository.durationHistogram()
  assert.deepEqual(hist, [
    { label: '<50', count: 4, wins: 2, losses: 2 },
    { label: '50-60', count: 1, wins: 1, losses: 0 },
    { label: '60-70', count: 1, wins: 1, losses: 0 },
    { label: '70-80', count: 1, wins: 1, losses: 0 },
    { label: '80-90', count: 1, wins: 0, losses: 1 },
    { label: '>90', count: 1, wins: 1, losses: 0 }
  ])
  repository.close()
})
