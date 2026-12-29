const {test} = require('node:test')
const assert = require('node:assert/strict')
const {keepsPermissions, macSigner} = require('../mac-signer.cjs')

const name = 'Example LLC (ABCDEFGHIJ)'
const authority = 'Developer ID Application: '+name
const hash = '1'.repeat(40)
const valid = '  1) '+hash+' "'+authority+'"'
const other = '  2) '+ '2'.repeat(40)+' "Developer ID Application: Other '+name+'"'

test('resolves an exact publisher and team to one Developer ID certificate', () => {
  assert.deepEqual(macSigner(name,[other,valid,'  2 valid identities found'].join('\n')), {authority,hash})
})
test('a missing, partial, different, expired or ambiguous signer cannot select a certificate', () => {
  for (const candidate of [undefined, '', 'Example LLC', 'Example LLC (ABCDEFGHI1)', authority]) {
    assert.throws(() => macSigner(candidate,valid))
  }
  for (const list of [other, valid+' (CSSMERR_TP_CERT_EXPIRED)', valid+'\n'+valid, valid.replace('Application','Installer')]) {
    assert.throws(() => macSigner(name,list))
  }
})
test('a signature with another identifier or team would make macOS forget every permission', () => {
  const requirement = (id = 'ai.example.app',team = 'ABCDEFGHIJ') => 'designated => identifier "'+id+'" and anchor apple generic and '+
    'certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[subject.OU] = '+team+'\n'
  assert.equal(keepsPermissions(requirement(),'ai.example.app',authority),true)
  // codesign quotes a team that starts with a digit.
  assert.equal(keepsPermissions(requirement('ai.example.app','"ABCDEFGHIJ"'),'ai.example.app',authority),true)
  for (const wrong of [requirement('ai.example.app2'),requirement(undefined,'ABCDEFGHI'),requirement(undefined,'XABCDEFGHIJ'),'designated => cdhash H"00"\n','']) {
    assert.equal(keepsPermissions(wrong,'ai.example.app',authority),false)
  }
  assert.equal(keepsPermissions(requirement(),'ai.example.app','-'),false)
})
