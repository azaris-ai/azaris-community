import { useMemo } from 'react'
import { createSection, deleteSection, moveAgent, moveSection, renameSection, toggleSection, useWorkspacePrefs, type Section } from '../../../../app/workspacePrefs'

export type SidebarSection = Section

/** The owner's sections, and the order they dragged their agents into. */
export function useSidebarSections() {
  const { sections, assignments, order } = useWorkspacePrefs()
  return useMemo(() => ({
    sections, assignments, order,
    createSection: () => createSection(),
    createSectionFor: (agent: string) => createSection(agent),
    renameSection, deleteSection, moveAgent,
    toggleCollapsed: toggleSection,
    reorderSection: moveSection,
    applyAgentDrop: moveAgent as (agent: string, section: string | null, order: string[]) => void,
  }), [sections, assignments, order])
}
