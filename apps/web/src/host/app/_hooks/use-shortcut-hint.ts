// The hosted product's keyboard shortcuts, which this app doesn't have yet.
export const useShortcutsOn = () => false
export const useShortcutHint = (_action: string) => ''
export const goHint = (_on: boolean, _page: string) => ''
export const withHint = (label: string, hint: string) => hint ? `${label} (${hint})` : label
