const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {readFileSync} = require('node:fs')
const {join, matchesGlob} = require('node:path')
const {isTest, runtimeFiles} = require('../runtime-files.cjs')

const root = join(__dirname,'../../..')
const tracked = execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean)

const mounted = file => [...readFileSync(join(root,file),'utf8').matchAll(/type=bind,source=([^, ]+)/g)].map(m => m[1])

// Docker's rules: the last line that names a file or a folder above it counts.
function sent(file) {
  let out = false
  for (const line of readFileSync(join(root,'.dockerignore'),'utf8').split('\n')) {
    if (!line || line.startsWith('#')) continue
    const pattern = line.replace(/^!/,'').replace(/\/$/,'')
    const parts = file.split('/')
    if (pattern === '**' || parts.some((_,i) => matchesGlob(parts.slice(0,i+1).join('/'),pattern))) out = !line.startsWith('!')
  }
  return !out
}

test('a build gets the files it copies and nothing else from the checkout', () => {
  for (const dockerfile of ['Dockerfile','Dockerfile.live']) {
    for (const file of mounted(dockerfile)) assert.ok(sent(file),file)
  }
  const needed = runtimeFiles(tracked).filter(file => /^(apps\/web|services\/local|integrations\/[^/]+\.py|packages\/ui)/.test(file))
  assert.deepEqual(needed.filter(file => !sent(file)),[])
  for (const file of ['apps/web/node_modules/vite/index.js','apps/web/dist/index.html','apps/web/.env','apps/web/src/.env.local',
    'apps/desktop/main.cjs','apps/desktop/node_modules/electron/dist/x','services/local/azaris','services/local/.env',
    'integrations/honcho/README.md','integrations/test_channel_chat.py','.git/config','.env','docs/hermes.md','packages/ui/node_modules/x.js']) {
    assert.ok(!sent(file),file)
  }
})

test('an update installs nothing again: the app goes into its image last', () => {
  const stages = readFileSync(join(root,'Dockerfile.live'),'utf8').split(/^(?=FROM )/m)
  for (const name of ['computer','runtime','live']) {
    const stage = stages.find(text => text.split('\n')[0].endsWith(' AS '+name))
    const after = stage.slice(stage.search(/^COPY --from=(server|web) /m))
    assert.match(after,/^COPY --from=server /m,name)
    assert.doesNotMatch(after,/^(RUN|ADD) /m,name)
  }
  // Nor through the image they start from.
  assert.doesNotMatch(stages.find(text => text.split('\n')[0].endsWith(' AS hermes')),/--from=(server|web) /)
})

test('the app carries every file its Docker build copies', () => {
  const packed = new Set(runtimeFiles(tracked))
  const copies = readFileSync(join(root,'Dockerfile.live'),'utf8').split('\n')
    .filter(line => line.startsWith('COPY ') && !line.includes('--from='))
    .flatMap(line => line.split(/\s+/).slice(1,-1).filter(word => !word.startsWith('--')))
    .concat(mounted('Dockerfile.live'))
  assert.ok(copies.length > 5)
  for (const from of copies) {
    const found = tracked.filter(file => from.endsWith('/') ? file.startsWith(from) : matchesGlob(file,from))
    assert.ok(found.length, from+' matches nothing')
    assert.deepEqual(found.filter(file => !isTest(file) && !packed.has(file)), [], from)
  }
})
