// The steps of the released 0.7.16 updater's trial, verbatim from v0.7.16's train/update-trial.mjs (#1982): no settings
// migration, so nothing of the release it lays runs before its PR, and the target cannot refuse it. Keep it as released.
export const STEPS = Object.freeze({ worktree: 'the trial worktree', refresh: 'laying the release (step 3)', settings: 'the settings check (step 4)', smoke: 'the smoke (step 5)' });
