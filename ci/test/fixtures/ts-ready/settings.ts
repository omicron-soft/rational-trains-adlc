const env = process.env;
const KNOWN: string = 'RT_SONNET_TIMEOUT_SECONDS';
const UNKNOWN: string = 'TS_READY_CONST_KNOB';
export const dot = process.env!.TS_READY_DOT_KNOB;
export const quoted = env!['TS_READY_QUOTED_KNOB'];
export const known = env[KNOWN];
export const unknown = env[UNKNOWN];
