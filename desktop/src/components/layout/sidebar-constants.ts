export const SIDEBAR_WIDTH_TRANSITION_MS = 150
export const SIDEBAR_WIDTH_TRANSITION_EASING = 'cubic-bezier(0.05,0.7,0.1,1)'
export const SIDEBAR_EXPANDED_SECTION_FADE_MS = 100
export const SIDEBAR_EXPANDED_SECTION_HIDE_DELAY_MS = SIDEBAR_EXPANDED_SECTION_FADE_MS
export const SIDEBAR_COLLAPSED_RAIL_WIDTH_CLASS = 'w-9'
export const SIDEBAR_TRANSITION_START_EVENT = 'firebudget:sidebar-transition-start'
export const SIDEBAR_TRANSITION_END_EVENT = 'firebudget:sidebar-transition-end'

export function dispatchSidebarTransitionStart() {
  window.dispatchEvent(new CustomEvent(SIDEBAR_TRANSITION_START_EVENT))
}

export function dispatchSidebarTransitionEnd() {
  window.dispatchEvent(new CustomEvent(SIDEBAR_TRANSITION_END_EVENT))
}
