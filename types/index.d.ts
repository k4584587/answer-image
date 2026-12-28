/** Whether /pic turned the pictures off in this conversation */
export type IsOff = boolean
/** One picture: its absolute path and its alt text */
export type Shot = { path: string; alt: string }
/** The pane: the pictures to step through, the one on view, and the paths whose large copy is made */
export type Zoom = { shots: Shot[]; index: number; sharp: string[] }

declare module 'claude-code' {
  interface PluginState {
    'answer-image': { isOff: IsOff; zoom: Zoom }
  }
}
