export const avatarUrl = (agent: string, version: string) =>
  `/api/agents/avatar?agent=${encodeURIComponent(agent)}&v=${encodeURIComponent(version)}`
