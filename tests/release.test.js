import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'

const name = 'widget-1.2.0'
const planned = {
  id: '42',
  name,
  released: false,
  description: 'Release notes',
  driver: 'owner',
}
const today = () => new Date().toISOString().slice(0, 10)

async function fixture(t, options = {}) {
  const {
    version,
    lookupStatus = 200,
    createStatus = 201,
    concurrentVersion,
    tags = ['v1.3.0', 'v1.2.0', 'v1.1.0'],
  } = options
  const state = {
    version: version && { ...version },
    writes: [],
    linked: false,
    failTicket: false,
  }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const path = url.pathname
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined
    const reply = (code, data) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (req.method !== 'GET')
      state.writes.push({ method: req.method, path, body })
    if (req.method === 'GET' && path === '/repos/sample/widget/tags') {
      return reply(
        200,
        tags.map((name) => ({ name }))
      )
    }
    if (
      req.method === 'GET' &&
      path === '/repos/sample/widget/compare/v1.1.0...v1.2.0'
    ) {
      return reply(200, {
        commits: [{ commit: { message: 'EX-12 Add feature' } }],
      })
    }
    if (req.method === 'GET' && path === '/rest/api/3/project/101/versions') {
      return reply(lookupStatus, [
        { ...planned, id: '99', name: name + '-rc1' },
        ...(state.version ? [state.version] : []),
      ])
    }
    if (req.method === 'POST' && path === '/rest/api/3/version') {
      if (createStatus !== 201) {
        state.version = concurrentVersion && { ...concurrentVersion }
        return reply(createStatus, { errorMessages: ['Create rejected'] })
      }
      state.version = { id: '42', ...body }
      return reply(201, state.version)
    }
    if (req.method === 'PUT' && path === '/rest/api/3/version/42') {
      Object.assign(state.version, body)
      return reply(200, state.version)
    }
    if (path === '/rest/api/3/issue/EX-12') {
      if (
        req.method === 'GET' &&
        url.searchParams.get('fields') === 'fixVersions'
      ) {
        return reply(200, {
          fields: { fixVersions: state.linked ? [{ id: '42' }] : [] },
        })
      }
      if (req.method === 'PUT') {
        if (state.failTicket)
          return reply(400, { errorMessages: ['Issue edit rejected'] })
        state.linked = true
        return reply(204)
      }
    }
    return reply(404, {
      message: 'Unexpected request: ' + req.method + ' ' + path,
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const endpoint = 'http://127.0.0.1:' + server.address().port
  state.run = async () => {
    const child = spawn(process.execPath, ['dist/index.js'], {
      env: {
        GITHUB_API_URL: endpoint,
        GITHUB_REPOSITORY: 'sample/widget',
        GITHUB_REF: 'refs/tags/v1.2.0',
        GITHUB_TOKEN: 'dummy',
        INPUT_PROJECT_ID: '101',
        INPUT_PROJECT_KEY: 'EX',
        ATLASSIAN_CLOUD_DOMAIN: endpoint,
        JIRA_API_USER: 'test',
        JIRA_API_TOKEN: 'dummy',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', (chunk) => {
      output += chunk
    })
    child.stderr.on('data', (chunk) => {
      output += chunk
    })
    const [code] = await once(child, 'close')
    return { code, output }
  }
  return state
}

test('releases the exact planned version and repairs only missing ticket links on retry', async (t) => {
  const state = await fixture(t, { version: planned })
  state.failTicket = true
  const first = await state.run()
  assert.equal(first.code, 1, first.output)
  assert.match(first.output, /EX-12/)
  assert.deepEqual(state.writes[0], {
    method: 'PUT',
    path: '/rest/api/3/version/42',
    body: { released: true, releaseDate: today() },
  })
  assert.deepEqual(state.version, {
    ...planned,
    released: true,
    releaseDate: today(),
  })
  state.failTicket = false
  state.writes.length = 0
  const retry = await state.run()
  assert.equal(retry.code, 0, retry.output)
  assert.deepEqual(state.writes, [
    {
      method: 'PUT',
      path: '/rest/api/3/issue/EX-12',
      body: { update: { fixVersions: [{ add: { id: '42' } }] } },
    },
  ])
  state.writes.length = 0
  const repeat = await state.run()
  assert.equal(repeat.code, 0, repeat.output)
  assert.deepEqual(state.writes, [])
})

test('creates a released version with commit keys and returns its outputs', async (t) => {
  const state = await fixture(t)
  const { code, output } = await state.run()
  assert.equal(code, 0, output)
  assert.match(output, /jira_release_id::42/)
  assert.match(output, /jira_release_name::widget-1\.2\.0/)
  assert.deepEqual(state.writes[0], {
    method: 'POST',
    path: '/rest/api/3/version',
    body: {
      name,
      projectId: '101',
      description: 'EX-12',
      released: true,
      releaseDate: today(),
    },
  })
  assert.equal(state.linked, true)
})

test('reuses a concurrently created release and preserves its original release date', async (t) => {
  const existing = { ...planned, released: true, releaseDate: '2021-01-03' }
  const state = await fixture(t, {
    createStatus: 400,
    concurrentVersion: existing,
  })
  const { code, output } = await state.run()
  assert.equal(code, 0, output)
  assert.deepEqual(state.version, existing)
  assert.equal(state.linked, true)
  assert.deepEqual(
    state.writes.map((w) => w.path),
    ['/rest/api/3/version', '/rest/api/3/issue/EX-12']
  )
})

test('a failed lookup never creates a version', async (t) => {
  const state = await fixture(t, { lookupStatus: 403 })
  const { code, output } = await state.run()
  assert.equal(code, 1, output)
  assert.deepEqual(state.writes, [])
})

test('a rejected create with no matching version fails without linking tickets', async (t) => {
  const state = await fixture(t, { createStatus: 400 })
  const { code, output } = await state.run()
  assert.equal(code, 1, output)
  assert.deepEqual(
    state.writes.map((w) => w.path),
    ['/rest/api/3/version']
  )
})

test('first tag publishes the version without inferring historical tickets', async (t) => {
  const state = await fixture(t, { tags: ['v1.2.0'] })
  const { code, output } = await state.run()
  assert.equal(code, 0, output)
  assert.equal(state.version.released, true)
  assert.equal(state.version.description, '')
  assert.equal(state.writes.length, 1)
})
