export const SHORTCUT_EVENT_GROUPS = [
  ['application', ['toggleMainWindow', 'openMainWindow', 'openDashboard', 'openWorkspaces', 'openSoftware', 'openAutomation', 'openProcesses', 'openPerformance', 'openSettings', 'openPetCenter']],
  ['desktop', ['togglePetVisibility']],
  ['study', ['reviewAgain', 'reviewHard', 'reviewGood', 'reviewEasy', 'next', 'togglePause', 'quickAdd', 'switchMode']],
  ['workspace', ['launchWorkspace']]
]

export const STUDY_SHORTCUT_EVENTS = SHORTCUT_EVENT_GROUPS.find(([key]) => key === 'study')[1]
