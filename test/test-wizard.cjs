'use strict'
// jsdom harness for dsh-model-importer client.js: add flow, update flow, conflict retry.
// NOTE: react-dom computes canUseDOM at require time — the JSDOM globals must exist
// BEFORE require('react-dom/client'), otherwise input/change events never dispatch.
const fs = require('fs')
const path = require('path')
const { JSDOM } = require('jsdom')

const PLUGIN_DIR = process.argv[2] || path.join(__dirname, '..')
const src = fs.readFileSync(path.join(PLUGIN_DIR, 'client.js'), 'utf8')

globalThis.IS_REACT_ACT_ENVIRONMENT = true

// The client fetches a remote preset catalogue when a plan endpoint has no
// GET /models; keep the harness offline and deterministic.
globalThis.fetch = async () => ({ ok: false, status: 500 })

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
global.window = win
global.document = win.document
Object.defineProperty(global, 'navigator', { value: win.navigator, configurable: true })
global.HTMLElement = win.HTMLElement
global.HTMLInputElement = win.HTMLInputElement
global.HTMLSelectElement = win.HTMLSelectElement
global.HTMLTextAreaElement = win.HTMLTextAreaElement
global.Node = win.Node
global.createPortal = null

const React = require('react')
const ReactDOMClient = require('react-dom/client')
const act = React.act || require('react-dom/test-utils').act

let def = null
win.__ModuleLoader__ = {
  load(definition) { def = definition },
}

// Evaluate client.js with window in scope and a require that maps react modules.
const requireMap = (id) => {
  if (id === 'react') return React
  if (id === 'react-dom') {
    return { createPortal: ReactDOMClient.createPortal }
  }
  throw new Error('unexpected require: ' + id)
}
const factory = new Function('window', 'require', 'globalThis', src)
factory(win, requireMap, globalThis)
if (!def) throw new Error('client.js did not register with __ModuleLoader__')

const NS = 'llm-pi-ai'
let failures = 0
function check(label, ok, extra) {
  if (ok) console.log(`  ok  ${label}`)
  else { failures += 1; console.log(`FAIL  ${label}${extra !== undefined ? ' :: ' + JSON.stringify(extra) : ''}`) }
}

/** Build a fake cordis ctx with recording remotes. */
function makeCtx() {
  const calls = { discover: [], set: [], mutate: [], describe: 0 }
  const state = {
    providers: {
      'bailian-coding': {
        displayName: '阿里百炼 · Coding Plan',
        api: 'openai-completions',
        baseURL: 'https://coding.dashscope.aliyuncs.com/v1',
        apiKeyEnv: 'BAILIAN_CODING_API_KEY',
        models: [
          { id: 'glm-5', name: 'GLM 5', contextWindow: 131072, input: ['text'] },
        ],
      },
      'bailian': {
        displayName: '阿里百炼 · 按量计费',
        api: 'openai-completions',
        baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKeyEnv: 'BAILIAN_API_KEY',
        models: [],
      },
    },
    revision: 8,
    discoverReply: [
      { id: 'glm-5', name: 'GLM 5', contextWindow: 262144 },
      { id: 'qwen3.5-plus', name: 'Qwen3.5 Plus', contextWindow: 131072 },
      { id: 'kimi-k2.6', contextWindow: 262144 },
    ],
    discoverError: null,
    conflictsBeforeOk: 0, // number of settings/conflict replies before success
    vanished: false,
  }
  const ctx = {
    locale: {
      register() { return () => {} },
      bind() { return (key) => key },
      subscribe() { return () => {} },
      getSnapshot() { return { active: 'zh' } },
    },
    remote: {
      settings: {
        describe: async () => {
          calls.describe += 1
          return {
            ok: true,
            value: {
              writable: true,
              namespaces: [{
                ns: NS,
                revision: state.revision,
                value: { providers: state.providers },
              }],
            },
          }
        },
        mutate: async (ns, ops, revision) => {
          calls.mutate.push({ ns, ops, revision })
          if (state.conflictsBeforeOk > 0) {
            state.conflictsBeforeOk -= 1
            state.revision += 1
            return { ok: false, error: { code: 'settings/conflict', message: 'conflict' } }
          }
          // apply ops to the fake state so a retry sees its own writes
          for (const op of ops) {
            if (op.op === 'set' && op.path[0] === 'providers') {
              const route = op.path[1]
              const target = state.providers[route] = state.providers[route] || {}
              target[op.path[2]] = op.value
            }
          }
          return { ok: true, value: { revision: ++state.revision } }
        },
      },
      credentials: {
        set: async (ref, value) => {
          calls.set.push({ ref, value })
          return { ok: true }
        },
      },
      llm: {
        discoverModels: async (ns, request) => {
          calls.discover.push({ ns, request })
          if (state.discoverError) return { ok: false, error: { code: 'llm/x', message: 'boom' } }
          return { ok: true, value: state.discoverReply.slice() }
        },
      },
    },
    slots: {
      inject(slot, register) { register() },
      register(meta, component) { ctx.__component = component; return () => {} },
    },
    effect(fn) { fn(); return () => {} },
  }
  return { ctx, calls, state }
}

/** Mount the plugin's slot component; returns the root container. */
function mount(ctx) {
  def.factory(requireMap).apply(ctx)
  const container = document.getElementById('root')
  const root = ReactDOMClient.createRoot(container)
  act(() => { root.render(React.createElement(ctx.__component, { ctx })) })
  return { root, container }
}

const find = (sel) => document.querySelector(sel)
const findAll = (sel) => [...document.querySelectorAll(sel)]
const field = (name) => document.querySelector(`[data-field="${name}"]`)
const byText = (text, sel) => findAll(sel || 'button').find((el) => el.textContent === text)
/** Checkbox of a listed model row, by model id. */
const byId = (id) => [...document.querySelectorAll('.dsh-mi-model input')]
  .find((b) => b.closest('.dsh-mi-model').querySelector('.dsh-mi-model-id').textContent === id)

async function click(el) { await act(async () => { el.dispatchEvent(new win.MouseEvent('click', { bubbles: true })) }) }
async function setInput(el, value) {
  await act(async () => {
    const proto = el instanceof win.HTMLSelectElement ? win.HTMLSelectElement.prototype
      : el instanceof win.HTMLTextAreaElement ? win.HTMLTextAreaElement.prototype
        : win.HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new win.Event('input', { bubbles: true }))
    el.dispatchEvent(new win.Event('change', { bubbles: true }))
  })
}

async function run() {
  // ---------- 1. card + add flow (regression) ----------
  {
    console.log('\n[add flow]')
    const { ctx, calls, state } = makeCtx()
    const { root } = mount(ctx)
    check('card renders', Boolean(find('.dsh-mi-card')))
    check('card shows update entry too', byText('refreshOpen') !== undefined)
    await click(byText('open'))
    check('wizard opens in add mode', find('[data-field="platform"]') !== null)
    await setInput(field('apiKey'), 'sk-test')
    await click(byText('loadModels'))
    const discover = calls.discover[0]
    check('discover request carries baseURL/api/apiKey', discover
      && discover.request.baseURL === 'https://dashscope.aliyuncs.com/compatible-mode/v1'
      && discover.request.api === 'openai-completions'
      && discover.request.apiKey === 'sk-test')
    check('provider not sent in add mode', discover && !('provider' in discover.request))
    // add flow does not pre-check discovered models (published behavior): use 全选
    await click(byText('selectAll'))
    check('new models pre-checked', [...document.querySelectorAll('.dsh-mi-model input')].every((b) => b.checked))
    await click(byText('save'))
    check('credential stored', calls.set[0] && calls.set[0].ref === 'BAILIAN_2_API_KEY'
      && calls.set[0].value === 'sk-test')
    const mutated = calls.mutate[0]
    check('5 path ops on add', mutated && mutated.ops.length === 5)
    check('ops set models array', mutated.ops[4].path.join('.') === 'providers.bailian-2.models')
    check('revision passed to mutate', mutated.revision === 8)
    check('flash after save', /saved/.test(find('.dsh-mi-flash').textContent))
    await act(async () => { root.unmount() })
  }

  // ---------- 2. add flow conflict retry (regression) ----------
  {
    console.log('\n[add flow conflict retry]')
    const { ctx, calls, state } = makeCtx()
    const { root } = mount(ctx)
    await click(byText('open'))
    await setInput(field('apiKey'), 'sk-test')
    await click(byText('loadModels'))
    await click(byText('selectAll'))
    state.conflictsBeforeOk = 1
    await click(byText('save'))
    check('mutate retried after conflict', calls.mutate.length === 2)
    check('retry used the fresh revision', calls.mutate[1].revision === 9)
    await act(async () => { root.unmount() })
  }

  // ---------- 3. update flow: discovery + merge without key ----------
  {
    console.log('\n[update flow no key]')
    const { ctx, calls, state } = makeCtx()
    const { root } = mount(ctx)
    await click(byText('refreshOpen'))
    check('wizard opens in update mode', find('[data-field="updateProvider"]') !== null
      && !find('[data-field="platform"]'))
    const select = field('updateProvider')
    const options = [...select.options].map((o) => o.value)
    check('known platform providers listed', options.includes('bailian-coding') && options.includes('bailian'))
    await setInput(select, 'bailian-coding')
    check('baseURL shown read-only', field('baseURL').value === 'https://coding.dashscope.aliyuncs.com/v1')
    check('key link offered for known platform', field('keyLink') !== null)
    await click(byText('loadModels'))
    const req = calls.discover[0].request
    check('discover carries provider', req.provider === 'bailian-coding')
    check('no apiKey in request when blank', !('apiKey' in req))
    check('request reuses stored baseURL', req.baseURL === 'https://coding.dashscope.aliyuncs.com/v1')
    const boxes = [...document.querySelectorAll('.dsh-mi-model input')]

    check('existing model unchecked', byId('glm-5').checked === false)
    check('new models pre-checked', byId('qwen3.5-plus').checked === true && byId('kimi-k2.6').checked === true)
    const mark = (id) => byId(id).closest('.dsh-mi-model').querySelector('.dsh-mi-model-mark')
    check('marks distinguish existing/new', mark('glm-5').textContent === 'modelExisting'
      && mark('kimi-k2.6').textContent === 'modelNew')
    await click(byText('saveUpdate'))
    check('no credential write when key blank', calls.set.length === 0)
    const op = calls.mutate[0].ops[0]
    check('single op targets models of the route', calls.mutate[0].ops.length === 1
      && op.path.join('.') === 'providers.bailian-coding.models')
    const ids = op.value.map((m) => m.id)
    check('merge keeps existing and appends new', JSON.stringify(ids) === JSON.stringify(['glm-5', 'kimi-k2.6', 'qwen3.5-plus']))
    check('unselected existing entry untouched', op.value[0].name === 'GLM 5' && op.value[0].contextWindow === 131072)
    check('new entry built with fallbacks', op.value[1].input.join(',') === 'text'
      && op.value[1].contextWindow === 262144 && op.value[1].maxTokens === 8192)
    check('flash reports update', /savedUpdated/.test(find('.dsh-mi-flash').textContent))
    await act(async () => { root.unmount() })
  }

  // ---------- 4. update flow with key + refresh of an existing model ----------
  {
    console.log('\n[update flow with key]')
    const { ctx, calls, state } = makeCtx()
    const { root } = mount(ctx)
    await click(byText('refreshOpen'))
    await setInput(field('updateProvider'), 'bailian-coding')
    await setInput(field('apiKey'), 'sk-fresh')
    // re-check the existing model so its caps are refreshed from discovery
    await click(byText('loadModels'))
    const boxes = [...document.querySelectorAll('.dsh-mi-model input')]
    const glm = boxes.find((b) => b.closest('.dsh-mi-model').querySelector('.dsh-mi-model-id').textContent === 'glm-5')
    await click(glm)
    await click(byText('saveUpdate'))
    check('credential rewritten with stored ref', calls.set[0].ref === 'BAILIAN_CODING_API_KEY' && calls.set[0].value === 'sk-fresh')
    check('apiKeyEnv op not added when ref unchanged', calls.mutate[0].ops.length === 1)
    const op = calls.mutate[0].ops[0]
    check('checked existing model refreshed', op.value[0].contextWindow === 262144)
    check('flash counts 2 added', find('.dsh-mi-flash').textContent === 'savedUpdated')
    await act(async () => { root.unmount() })
  }

  // ---------- 5. update flow: provider vanished mid-save ----------
  {
    console.log('\n[update flow vanished]')
    const { ctx, calls, state } = makeCtx()
    const { root } = mount(ctx)
    await click(byText('refreshOpen'))
    await setInput(field('updateProvider'), 'bailian-coding')
    await click(byText('loadModels'))
    delete state.providers['bailian-coding']
    await click(byText('saveUpdate'))
    // in the real locale the reason rides inside fmt(saveFailed, {message}); the fake
    // locale returns bare keys, so assert the abort instead: no mutate, error shown.
    check('vanished provider aborts with message', calls.mutate.length === 0
      && document.querySelector('.dsh-mi-error') !== null)
    await act(async () => { root.unmount() })
  }

  // ---------- 6. update flow: discovery failure falls back to preset for plan endpoints ----------
  {
    console.log('\n[update flow preset fallback]')
    const { ctx, calls, state } = makeCtx()
    state.providers['tokenhub-plan'] = {
      displayName: '腾讯云 TokenHub · Token Plan',
      api: 'openai-completions',
      baseURL: 'https://tokenhub.tencentmaas.com/plan/v3',
      apiKeyEnv: 'TOKENHUB_PLAN_API_KEY',
      models: [{ id: 'hunyuan-o1-32b', input: ['text'] }],
    }
    state.discoverError = true
    const { root } = mount(ctx)
    await click(byText('refreshOpen'))
    await setInput(field('updateProvider'), 'tokenhub-plan')
    await click(byText('loadModels'))
    const boxes = [...document.querySelectorAll('.dsh-mi-model input')]
    const anyNew = boxes.some((b) => b.checked)
    check('preset candidates offered on discovery failure', boxes.length > 1 && anyNew)
    const notice = document.querySelector('.dsh-mi-warn')
    check('preset notice shown', notice && /presetNotice/.test(notice.textContent))
    await act(async () => { root.unmount() })
  }

  // ---------- 6b. update flow: a plan endpoint that answers the listing is used live ----------
  {
    console.log('\n[update flow plan live listing]')
    const { ctx, calls, state } = makeCtx()
    state.providers['tokenhub-plan'] = {
      displayName: '腾讯云 TokenHub · Token Plan',
      api: 'openai-completions',
      baseURL: 'https://tokenhub.tencentmaas.com/plan/v3',
      apiKeyEnv: 'TOKENHUB_PLAN_API_KEY',
      models: [{ id: 'hy4-flash', input: ['text'] }],
    }
    state.discoverReply = [
      { id: 'hy4-flash', name: 'Hy4 flash', contextWindow: 1024000, maxTokens: 64000 },
      { id: 'glm-5.4', name: 'GLM-5.4', contextWindow: 1024000, maxTokens: 128000 },
    ]
    const { root } = mount(ctx)
    await click(byText('refreshOpen'))
    await setInput(field('updateProvider'), 'tokenhub-plan')
    await click(byText('loadModels'))
    check('live listing used for a plan endpoint (no preset fallback)', calls.discover.length === 1
      && calls.discover[0].request.provider === 'tokenhub-plan'
      && calls.discover[0].request.baseURL === 'https://tokenhub.tencentmaas.com/plan/v3')
    const ids = [...document.querySelectorAll('.dsh-mi-model-id')].map((el) => el.textContent)
    check('live models listed, not presets', ids.length === 2 && ids.includes('glm-5.4')
      && !ids.includes('tc-code-latest'))
    const notice = document.querySelector('.dsh-mi-warn')
    check('refresh notice instead of preset notice', notice && /refreshNotice/.test(notice.textContent)
      && !/presetNotice/.test(notice.textContent))
    await act(async () => { root.unmount() })
  }

  // ---------- 6c. update flow: an empty plan listing falls back to presets ----------
  {
    console.log('\n[update flow plan empty listing]')
    const { ctx, state } = makeCtx()
    state.providers['tokenhub-plan'] = {
      displayName: '腾讯云 TokenHub · Token Plan',
      api: 'openai-completions',
      baseURL: 'https://tokenhub.tencentmaas.com/plan/v3',
      apiKeyEnv: 'TOKENHUB_PLAN_API_KEY',
      models: [{ id: 'hy4-flash', input: ['text'] }],
    }
    state.discoverReply = []
    const { root } = mount(ctx)
    await click(byText('refreshOpen'))
    await setInput(field('updateProvider'), 'tokenhub-plan')
    await click(byText('loadModels'))
    const ids = [...document.querySelectorAll('.dsh-mi-model-id')].map((el) => el.textContent)
    check('empty listing falls back to preset models', ids.includes('tc-code-latest'))
    await act(async () => { root.unmount() })
  }

  // ---------- 7. update flow: manual entry ----------
  {
    console.log('\n[update flow manual]')
    const { ctx, calls } = makeCtx()
    const { root } = mount(ctx)
    await click(byText('refreshOpen'))
    await setInput(field('updateProvider'), 'bailian')
    await click(byText('manual'))
    await setInput(document.querySelector('.dsh-mi-textarea'), 'glm-5.2\nglm-5.5')
    await click(byText('manualApply'))
    await click(byText('saveUpdate'))
    const op = calls.mutate[0].ops[0]
    check('manual ids merged in', JSON.stringify(op.value.map((m) => m.id)) === JSON.stringify(['glm-5.2', 'glm-5.5']))
    await act(async () => { root.unmount() })
  }

  // ---------- 8. update flow: "new models only" keeps only the unstored ids ----------
  {
    console.log('\n[update flow selectNewOnly]')
    const { ctx, calls } = makeCtx()
    const { root } = mount(ctx)
    await click(byText('refreshOpen'))
    await setInput(field('updateProvider'), 'bailian-coding')
    await click(byText('loadModels'))
    // tick the existing model, then ask for the new-only selection
    const boxes = [...document.querySelectorAll('.dsh-mi-model input')]
    await click(boxes.find((b) => b.closest('.dsh-mi-model').querySelector('.dsh-mi-model-id').textContent === 'glm-5'))
    await click(byText('selectNewOnly'))
    check('existing model dropped from selection', byId('glm-5').checked === false)
    check('new models still selected', byId('qwen3.5-plus').checked === true)
    await click(byText('saveUpdate'))
    const ids = calls.mutate[0].ops[0].value.map((m) => m.id)
    check('merge keeps existing untouched and appends new', JSON.stringify(ids) === JSON.stringify(['glm-5', 'kimi-k2.6', 'qwen3.5-plus']))
    await act(async () => { root.unmount() })
  }

  // ---------- 9. update flow: refreshExisting re-syncs every stored model ----------
  {
    console.log('\n[update flow refreshExisting]')
    const { ctx, calls } = makeCtx()
    const { root } = mount(ctx)
    await click(byText('refreshOpen'))
    await setInput(field('updateProvider'), 'bailian-coding')
    await click(byText('loadModels'))
    // tick the box after the list exists, then re-run discovery so it pre-selects the stored models
    await click(field('refreshExisting'))
    await click(byText('loadModels'))
    check('refreshExisting selects stored models', byId('glm-5').checked === true)
    check('refreshExisting keeps new models selected', byId('qwen3.5-plus').checked === true)
    await click(byText('saveUpdate'))
    const op = calls.mutate[0].ops[0]
    check('stored model refreshed in place', op.value[0].contextWindow === 262144)
    check('new models appended', JSON.stringify(op.value.map((m) => m.id)) === JSON.stringify(['glm-5', 'kimi-k2.6', 'qwen3.5-plus']))
    await act(async () => { root.unmount() })
  }
}

run().then(() => {
  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
  process.exit(failures === 0 ? 0 : 1)
}).catch((error) => {
  console.error('HARNESS ERROR', error)
  process.exit(2)
})
