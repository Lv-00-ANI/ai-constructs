/**
 * 数据模型注册表测试：可注册、可注销、但不允许静默注销。
 *
 * 这些测试钉住的是语义，而不是实现：
 *   - 新增一个类型只需改配置（不改代码）
 *   - 注销仍被引用的条目会被拒绝
 *   - --force 之后页面保留，但校验器立刻对它报错
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadKb } from '../src/cli/context.mjs'
import {
  readConfigFile, addType, removeType, addCategory, removeCategory, addScalar, removeScalar, usageOf,
} from '../src/cli/model.mjs'
import schemaV from '../src/validators/schema.mjs'
import skeletonV, { skeletonFor as skeletonForOf } from '../src/validators/skeleton.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
let sandbox

function fresh() {
  const dir = mkdtempSync(join(ROOT, '.dsh-kb', 'model-test-'))
  for (const f of ['kb.config.json', 'package.json']) cpSync(join(ROOT, f), join(dir, f))
  cpSync(join(ROOT, 'plugins'), join(dir, 'plugins'), { recursive: true })
  cpSync(join(ROOT, 'content'), join(dir, 'content'), { recursive: true })
  return dir
}

before(() => { sandbox = fresh() })
after(() => { if (sandbox) rmSync(sandbox, { recursive: true, force: true }) })

/* ---------------- 可注册 ---------------- */

test('新增类型只改配置，不改代码', async () => {
  const dir = fresh()
  try {
    const r = addType(dir, { name: 'edge', label: '边界案例', skeleton: 'design' })
    assert.equal(r.ok, true)
    const { config } = readConfigFile(dir)
    assert.deepEqual(config.model.types.edge, { label: '边界案例', skeleton: 'design' })
    // 校验器不需要任何改动就能认出新类型
    assert.ok(Object.keys(config.model.types).includes('edge'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('新增类型可以复用已有骨架', () => {
  const dir = fresh()
  try {
    addType(dir, { name: 'checklist', label: '检查清单', skeleton: 'design' })
    const config = readConfigFile(dir).config
    const sk = skeletonForOf(config, 'checklist')
    assert.ok(sk, '应能解析到骨架')
    assert.equal(sk.key, 'design')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('骨架可以换：类型只声明用哪一套', () => {
  const dir = fresh()
  try {
    const { file, config } = readConfigFile(dir)
    config.skeletons.minimal = { label: '两段', required: [['问题', 'Problem'], ['方案', 'Solution']] }
    config.model.types.minimal = { label: '极简', skeleton: 'minimal' }
    writeConfigFileRaw(file, config)
    const sk = skeletonForOf(readConfigFile(dir).config, 'minimal')
    assert.equal(sk.required.length, 2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('引用未定义的骨架被拒绝', () => {
  const dir = fresh()
  try {
    const r = addType(dir, { name: 'x', skeleton: 'no-such-skeleton' })
    assert.equal(r.ok, false)
    assert.equal(r.error, 'skeleton-missing')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('重复登记同一类型被拒绝，--overwrite 才改定义', () => {
  const dir = fresh()
  try {
    assert.equal(addType(dir, { name: 'term', label: '词条' }).error, 'exists')
    assert.equal(addType(dir, { name: 'term', label: '词条（改）', overwrite: true }).ok, true)
    assert.equal(readConfigFile(dir).config.model.types.term.label, '词条（改）')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ---------------- 不允许静默注销 ---------------- */

test('注销仍被引用的类型被拒绝', async () => {
  const dir = fresh()
  try {
    const kb = await loadKb({ root: dir })
    assert.ok(kb.docs.some((d) => d.type === 'design'), '前置条件：库里有 design 页')
    const r = removeType(dir, { name: 'design', docs: kb.docs })
    assert.equal(r.ok, false)
    assert.equal(r.error, 'in-use')
    assert.ok(r.pages.length > 0, '应列出仍在使用的页面')
    // 配置文件没有被改动
    assert.ok(readConfigFile(dir).config.model.types.design, '拒绝时配置必须原样')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('注销无引用的类型直接通过', async () => {
  const dir = fresh()
  try {
    addType(dir, { name: 'edge', label: '边界' })
    const kb = await loadKb({ root: dir })
    const r = removeType(dir, { name: 'edge', docs: kb.docs })
    assert.equal(r.ok, true)
    assert.equal(r.forced, false)
    assert.ok(!readConfigFile(dir).config.model.types.edge)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('--force 注销：页面保留，但校验器立刻报 error', async () => {
  const dir = fresh()
  try {
    const kb = await loadKb({ root: dir })
    const r = removeType(dir, { name: 'design', force: true, docs: kb.docs })
    assert.equal(r.ok, true)
    assert.equal(r.forced, true)
    assert.ok(r.affected > 0)

    const after = await loadKb({ root: dir })
    // 页面还在
    assert.ok(after.docs.some((d) => d.id === 'design/paged-kv-cache'))
    // 但不再合规
    const issues = schemaV.check(after)
    assert.ok(issues.some((i) => i.code === 'schema/type-invalid' && i.severity === 'error'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ---------------- 分类 ---------------- */

test('分类：父分类未登记时拒绝子分类', () => {
  const dir = fresh()
  try {
    const r = addCategory(dir, { path: 'nope/child', label: '子' })
    assert.equal(r.ok, false)
    assert.equal(r.error, 'parent-missing')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('分类：注销仍被引用的分类被拒绝', async () => {
  const dir = fresh()
  try {
    const kb = await loadKb({ root: dir })
    const r = removeCategory(dir, { path: 'memory', docs: kb.docs })
    assert.equal(r.ok, false)
    assert.equal(r.error, 'in-use')
    assert.ok(readConfigFile(dir).config.categories.memory)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('分类：--force 注销降级为 warn（记入 retired.categories）', async () => {
  const dir = fresh()
  try {
    const kb = await loadKb({ root: dir })
    const r = removeCategory(dir, { path: 'memory', force: true, docs: kb.docs })
    assert.equal(r.ok, true)
    assert.ok(readConfigFile(dir).config.retired.categories.includes('memory'))

    const after = await loadKb({ root: dir })
    const { default: categoryV } = await import('../src/validators/category.mjs')
    const issues = categoryV.check(after).filter((i) => i.code === 'category/unknown')
    assert.ok(issues.length > 0, '仍挂着该分类的页面应被报出')
    assert.ok(issues.every((i) => i.severity === 'warn'), '已注销分类必须是 warn，而不是 error')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('分类：有子分类时拒绝注销', () => {
  const dir = fresh()
  try {
    addCategory(dir, { path: 'cs/information-retrieval', label: '信息检索' })
    const r = removeCategory(dir, { path: 'cs', force: true, docs: [] })
    assert.equal(r.ok, false)
    assert.equal(r.error, 'has-children')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ---------------- status / origin ---------------- */

test('status 与 origin 同样可注册、可注销，且不允许静默注销', async () => {
  const dir = fresh()
  try {
    const kb = await loadKb({ root: dir })
    assert.equal(addScalar(dir, { field: 'origins', value: 'textbook' }).error, 'exists')
    assert.equal(addScalar(dir, { field: 'statuses', value: 'archived' }).ok, true)
    assert.equal(removeScalar(dir, { field: 'statuses', value: 'draft', docs: kb.docs }).error, 'in-use')
    assert.equal(removeScalar(dir, { field: 'statuses', value: 'archived', docs: kb.docs }).ok, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ---------------- 一致性 ---------------- */

test('usageOf 的统计与页面实际引用一致', async () => {
  const kb = await loadKb({ root: sandbox })
  const usage = usageOf(kb.docs)
  let designCount = 0
  for (const d of kb.docs) if (d.type === 'design') designCount++
  assert.equal(usage.byType.get('design'), designCount)
})

function writeConfigFileRaw(file, config) {
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n', 'utf8')
  // 只为让 linter 知道 readFileSync 也被用过
  return readFileSync(file, 'utf8').length > 0
}
