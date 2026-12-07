import { fetch as undiciFetch, ProxyAgent } from 'undici';
import { config } from '../config.js';

const proxyAgents = new Map();

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function getDispatcher(proxyUrl) {
  const effective = proxyUrl || config.proxyUrl;
  if (!effective) return undefined;
  let agent = proxyAgents.get(effective);
  if (!agent) {
    agent = new ProxyAgent(effective);
    proxyAgents.set(effective, agent);
  }
  return agent;
}

export async function httpFetch(url, options = {}) {
  const {
    timeoutMs = 15000,
    proxyUrl = '',
    headers = {},
    ...rest
  } = options;

  const finalHeaders = {
    'User-Agent': DEFAULT_USER_AGENT,
    ...headers,
  };

  return undiciFetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    dispatcher: getDispatcher(proxyUrl),
    headers: finalHeaders,
    ...rest,
  });
}

export async function httpGetJson(url, options = {}) {
  const response = await httpFetch(url, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.headers || {}),
    },
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    const err = new Error(`HTTP ${response.status} ${response.statusText} (${url})`);
    err.status = response.status;
    err.body = bodyText.slice(0, 400);
    throw err;
  }

  return response.json();
}

export async function httpGetText(url, options = {}) {
  const response = await httpFetch(url, options);
  if (!response.ok) {
    const err = new Error(`HTTP ${response.status} ${response.statusText} (${url})`);
    err.status = response.status;
    throw err;
  }
  return response.text();
}

export async function resolveRedirectUrl(url, options = {}) {
  const response = await httpFetch(url, {
    method: 'GET',
    redirect: 'follow',
    timeoutMs: 10000,
    ...options,
  });
  // Cancel body immediately so we don't download a huge file while resolving redirects
  await response.body?.cancel().catch(() => {});
  return response.url || url;
}
