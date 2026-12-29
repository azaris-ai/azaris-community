/** A phone can't scan its own screen. A tablet can still show a code. */
export const isPhoneBrowser = (userAgent: string) => /iPhone|iPod|Android.+Mobile/i.test(userAgent)
