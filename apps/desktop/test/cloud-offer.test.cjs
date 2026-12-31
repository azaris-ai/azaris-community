const {test} = require('node:test')
const assert = require('node:assert/strict')
const {parseOffer, readOffer, signedInWith} = require('../cloud-offer.cjs')

const plans = (price,rest) => ({plans:[{plan:'business',price:'$497/mo'},{plan:'standard',price}],...rest})

test('reads the price and the trial, and nothing it could not show',() => {
  assert.deepEqual(parseOffer(plans('$97/mo',{trial_days:3})),{price:'$97',period:'month',trialDays:3})
  assert.deepEqual(parseOffer(plans('₹4,999/mo',{trial_days:null})),{price:'₹4,999',period:'month',trialDays:null})
  assert.deepEqual(parseOffer(plans('$970.50/yr')),{price:'$970.50',period:'year',trialDays:null})
  for (const days of [0,-1,2.5,'3',1000]) assert.equal(parseOffer(plans('$97/mo',{trial_days:days})).trialDays,null)
  for (const price of [null,'','$97','free/mo','<b>9</b>/mo','$97/mo now',97]) assert.equal(parseOffer(plans(price)),undefined)
  for (const body of [null,[],{},{plans:'no'},{plans:[null]},{plans:[{plan:'business',price:'$497/mo'}]}]) assert.equal(parseOffer(body),undefined)
})

test('asks without a sign-in, and says null when there is no answer',async () => {
  const asked = []
  const answer = response => async (url,options) => { asked.push([url,options.credentials,options.redirect]); return response }
  assert.equal((await readOffer(answer({ok:true,json:async () => plans('$97/mo')}),'https://azaris.ai')).price,'$97')
  assert.deepEqual(asked,[['https://azaris.ai/api/stripe/plans','omit','error']])
  assert.equal(await readOffer(answer({ok:false}),'https://azaris.ai'),null)
  assert.equal(await readOffer(answer({ok:true,json:async () => { throw Error('not JSON') }}),'https://azaris.ai'),null)
  assert.equal(await readOffer(async () => { throw Error('offline') },'https://azaris.ai'),null)
})

test('knows a sign-in by its cookie',() => {
  const has = (...names) => signedInWith(names.map(name => ({name})))
  assert.ok(has('other','sb-abc-auth-token'))
  assert.ok(has('sb-abc-auth-token.0','sb-abc-auth-token.1'))
  // One that was only started leaves this.
  assert.equal(has('sb-abc-auth-token-code-verifier','other'),false)
  assert.equal(has(),false)
})
