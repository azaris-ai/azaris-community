// This app measures nothing about its users.
export const AnalyticsEvent = {
  OutputVideoUnplayable: '', IntegrationConnected: '', TelegramOnboardingStep: '', TelegramOnboardingViewed: '', TelegramOnboardingTokenSaved: '', TelegramOnboardingPaired: '',
} as const
export function track(_event: string, _about?: object) { /* On purpose. */ }
