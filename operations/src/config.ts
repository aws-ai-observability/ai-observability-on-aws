import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const BASE = '/observability-best-practices';
export const API = '/api/ops';
export const DATA = resolve(process.env.OPS_DATA_DIR ?? `${ROOT}/operations/.data`);
export const BUILD = `${ROOT}/docusaurus/build`;
export const SOURCES = {
  checkout: 'http://127.0.0.1:18080',
  prometheus: 'http://127.0.0.1:19090',
  jaeger: 'http://127.0.0.1:16686',
} as const;
export const MAX_BODY = 8192;
export const MAX_RESPONSE = 1048576;
