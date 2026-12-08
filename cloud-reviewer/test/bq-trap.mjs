// Loaded into every node process gate.sh starts (NODE_OPTIONS=--import): each BigQuery request is logged to BQ_TRAP_LOG
// and answered as BQ_TRAP_MODE says (`fail`: 503, `accept`: 200).
import fs from 'node:fs';

const real = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.includes('bigquery.googleapis.com')) return real(input, init);
  if (process.env.BQ_TRAP_LOG) fs.appendFileSync(process.env.BQ_TRAP_LOG, `${JSON.stringify({ method: init.method ?? 'GET', url, body: init.body == null ? null : String(init.body) })}\n`);
  if (process.env.BQ_TRAP_MODE === 'accept') return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  return new Response('{"error":{"code":503,"message":"the trap: BigQuery is down"}}', { status: 503, headers: { 'content-type': 'application/json' } });
};
