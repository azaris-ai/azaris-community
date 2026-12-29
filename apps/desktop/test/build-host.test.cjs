const assert = require('node:assert/strict')
const {test} = require('node:test')
const {readFileSync} = require('node:fs')
const {join} = require('node:path')

const read = file => readFileSync(join(__dirname,'..',file),'utf8')
const one = (text, pattern) => {
  const found = [...text.matchAll(pattern)].map(match => match[1])
  assert.equal(new Set(found).size,1,String(pattern))
  return found[0]
}

test('the hosting daemon is built for release, whatever the build machine is set up for',() => {
  const script = read('mac/scripts/build-host.mjs')
  // The app carries one Go license, read from the toolchain prepare.mjs uses.
  assert.equal(one(script,/GOTOOLCHAIN: "([^"]+)"/g),one(read('prepare.mjs'),/GOTOOLCHAIN:'([^']+)'/g))
  // GOFLAGS could otherwise turn on azarisd_dev, whose daemon takes other callers.
  assert.match(script,/"build", "-tags=", /)
  // macOS 14 is the oldest that can host.
  assert.equal(one(script,/-mmacosx-version-min=([\d.]+)/g),'14.0')
  assert.match(script,/CGO_CFLAGS: oldest, CGO_LDFLAGS: oldest/)
  assert.match(script,/-X main\.build=\$\{pkg\.version\} -X main\.limaSum=\$\{sha256\(manifest\)\}/)
})
