// What Azaris Cloud costs today, for the upgrade screen on the workspace's page.
// It is read when the owner opens that screen, without a sign-in or cookies, and
// never kept: the price and the trial can change, also by country.
'use strict'

const signInCookie = /^sb-.+-auth-token(\.\d+)?$/

/** Whether these cookies of Cloud's hold a sign-in. */
const signedInWith = cookies => cookies.some(({name}) => signInCookie.test(name))

/** {price, period, trialDays}, or undefined for anything that can't be shown as it is. */
function parseOffer(body) {
  const plans = Array.isArray(body?.plans) ? body.plans : []
  const quoted = plans.find(plan => plan?.plan === 'standard')?.price
  const [,price,period] = typeof quoted === 'string' && /^([^\s\d/<>]{0,4}\d[\d.,]{0,12})\/(mo|yr)$/.exec(quoted) || []
  if (!price) return
  const days = body.trial_days
  return {price, period:period === 'yr' ? 'year' : 'month', trialDays:Number.isInteger(days) && days > 0 && days <= 60 ? days : null}
}

/** Null when Cloud can't be reached or says something else. */
async function readOffer(request, origin) {
  try {
    const response = await request(origin+'/api/stripe/plans',
      {headers:{Accept:'application/json'}, credentials:'omit', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(8000)})
    return response.ok && parseOffer(await response.json()) || null
  } catch { return null }
}

module.exports = {parseOffer, readOffer, signedInWith}
