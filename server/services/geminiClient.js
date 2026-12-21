/**
 * Resilient Gemini API Client
 *
 * Prevents transient HTTP 503 ("high demand") / 429 spikes and deprecated 404 models
 * from taking down Support AI, Health Monitor, Daily AI Learning, or OCR Vision:
 * - Multi-model fallback chain prioritizing primary model (`gemini-helium`) and verified
 *   high-availability fallbacks (`gemini-flash-lite-latest`, `gemini-3-flash-preview`, etc.)
 * - Per-model adaptive cooldown (60s on transient 503/429, 6h on permanent 404)
 * - Automatic 1-pass jittered backoff recovery retry if all models hit transient 503/429
 * - Automatic strip-retry if a model rejects `thinkingConfig` with HTTP 400
 * - Injectable `fetchImpl` & `sleepImpl` for deterministic unit testing
 */
const config = require('../config');

const GEMINI_MODEL_CHAIN = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-flash-lite-latest',
  'gemini-3-flash-preview',
  'gemini-3.5-flash-lite',
  'gemini-flash-latest'
];

const RECOVERY_PRIORITY_MODELS = [
  'gemini-flash-lite-latest',
  'gemini-3-flash-preview',
  'gemini-helium'
];

const TRANSIENT_COOLDOWN_MS = 60 * 1000;       // 60s skip after 503 / 429 spike
const PERMANENT_404_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6h skip after 404 model removed

// modelName -> { until: number, reason: string }
const modelCooldowns = new Map();

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientStatus(status) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function isTransientError(err) {
  if (!err) return false;
  if (err.isTransient) return true;
  if (isTransientStatus(err.status)) return true;
  const msg = String(err.message || '').toLowerCase();
  return (
    err.name === 'AbortError' ||
    msg.includes('aborted') ||
    msg.includes('timeout') ||
    msg.includes('503') ||
    msg.includes('429') ||
    msg.includes('high demand') ||
    msg.includes('unavailable') ||
    msg.includes('fetch failed') ||
    msg.includes('econnreset')
  );
}

function markModelCooldown(modelName, durationMs, reason = '') {
  if (!modelName || durationMs <= 0) return;
  modelCooldowns.set(modelName, {
    until: Date.now() + durationMs,
    reason: String(reason || '').slice(0, 120)
  });
}

function clearModelCooldown(modelName) {
  if (modelName) modelCooldowns.delete(modelName);
}

function resetAllCooldowns() {
  modelCooldowns.clear();
}

function isModelInCooldown(modelName, now = Date.now()) {
  const entry = modelCooldowns.get(modelName);
  if (!entry) return false;
  if (now >= entry.until) {
    modelCooldowns.delete(modelName);
    return false;
  }
  return true;
}

function getOrderedModels(models = GEMINI_MODEL_CHAIN, now = Date.now()) {
  const list = Array.isArray(models) && models.length > 0 ? [...models] : [...GEMINI_MODEL_CHAIN];
  const healthy = [];
  const coolingTransient = [];

  for (const m of list) {
    const entry = modelCooldowns.get(m);
    if (!entry || now >= entry.until) {
      if (entry) modelCooldowns.delete(m);
      healthy.push(m);
    } else if (entry.reason !== 'HTTP 404') {
      // Still keep transient-cooled models as a last resort behind healthy ones
      coolingTransient.push(m);
    }
  }

  // Try healthy models first; if all healthy fail, try recently-cooled 503 models before giving up
  const ordered = [...healthy, ...coolingTransient];
  return ordered.length > 0 ? ordered : list;
}

function extractResponseText(data) {
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const textPart =
    parts.find((p) => p && typeof p.text === 'string' && !p.thought) ||
    parts.find((p) => p && typeof p.text === 'string');
  return textPart?.text || '';
}

async function singleModelAttempt({
  modelName,
  apiKey,
  payload,
  thinkingBudget,
  timeoutMs,
  fetchImpl
}) {
  const sendOnce = async (includeThinking) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const genCfg = { ...(payload.generationConfig || {}) };
      if (includeThinking && Number.isFinite(thinkingBudget) && thinkingBudget > 0) {
        genCfg.thinkingConfig = { thinkingBudget };
      } else {
        delete genCfg.thinkingConfig;
      }

      const bodyObj = {
        ...payload,
        generationConfig: genCfg
      };

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(bodyObj)
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        const err = new Error(`${modelName} HTTP ${res.status}: ${errBody.slice(0, 180)}`);
        err.status = res.status;
        err.body = errBody;
        err.isTransient = isTransientStatus(res.status);
        throw err;
      }

      const data = await res.json();
      const rawText = extractResponseText(data);
      if (!rawText) {
        const err = new Error(`${modelName} returned empty text`);
        err.status = 502;
        err.isTransient = true;
        throw err;
      }

      return { text: rawText, data, modelUsed: modelName };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await sendOnce(Boolean(thinkingBudget));
  } catch (err) {
    // If model rejects thinkingConfig with 400, immediately retry once without thinkingConfig
    const bodyLower = String(err.body || err.message || '').toLowerCase();
    if (
      err.status === 400 &&
      thinkingBudget &&
      (bodyLower.includes('thinking') || bodyLower.includes('unknown name'))
    ) {
      return await sendOnce(false);
    }
    throw err;
  }
}

/**
 * Call Gemini `generateContent` with adaptive multi-model failover + transient 503/429 recovery retry.
 *
 * @param {object} payload - Gemini request body (`contents`, optional `systemInstruction`, `generationConfig`)
 * @param {object} [options]
 * @param {string} [options.apiKey] - defaults to config.geminiApiKey
 * @param {string[]} [options.models] - defaults to GEMINI_MODEL_CHAIN
 * @param {number|null} [options.thinkingBudget] - e.g. 512 or 1024 (omitted if null/0)
 * @param {number} [options.timeoutMs] - per-attempt timeout in ms (default 15000)
 * @param {number} [options.recoveryRetries] - recovery passes on transient 503/429 (default 1)
 * @param {number} [options.retryDelayMs] - base delay before recovery pass (default 900)
 * @param {string} [options.tag] - log prefix (default 'Gemini')
 * @param {Function} [options.fetchImpl] - injectable fetch for tests
 * @param {Function} [options.sleepImpl] - injectable sleep for tests
 * @param {Function} [options.validateResponse] - optional fn(text, modelName) -> parsedValue (throws if invalid)
 */
async function callGeminiGenerateContent(payload, options = {}) {
  const apiKey = options.apiKey !== undefined ? options.apiKey : config.geminiApiKey;
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY is not configured');
    err.status = 401;
    throw err;
  }

  const fetchImpl = options.fetchImpl || global.fetch;
  const sleepImpl = options.sleepImpl || defaultSleep;
  const baseModels = Array.isArray(options.models) && options.models.length > 0
    ? options.models
    : GEMINI_MODEL_CHAIN;
  const thinkingBudget = options.thinkingBudget !== undefined ? options.thinkingBudget : 512;
  const timeoutMs = Number(options.timeoutMs) || 15000;
  const recoveryRetries = options.recoveryRetries !== undefined ? Number(options.recoveryRetries) : 1;
  const retryDelayMs = options.retryDelayMs !== undefined ? Number(options.retryDelayMs) : 900;
  const tag = options.tag || 'Gemini';
  const validateResponse = typeof options.validateResponse === 'function' ? options.validateResponse : null;

  const attempts = [];
  let lastErr = null;
  let sawTransient = false;

  const trySequence = async (modelList, passLabel) => {
    for (const modelName of modelList) {
      try {
        const res = await singleModelAttempt({
          modelName,
          apiKey,
          payload,
          thinkingBudget,
          timeoutMs,
          fetchImpl
        });

        let parsed = null;
        if (validateResponse) {
          parsed = validateResponse(res.text, modelName);
        }

        clearModelCooldown(modelName);
        return {
          text: res.text,
          data: res.data,
          parsed,
          modelUsed: modelName,
          attempts: attempts.length + 1
        };
      } catch (err) {
        lastErr = err;
        attempts.push({ model: modelName, pass: passLabel, status: err.status || 'ERR', message: err.message });

        if (err.status === 404) {
          markModelCooldown(modelName, PERMANENT_404_COOLDOWN_MS, 'HTTP 404');
        } else if (isTransientError(err)) {
          sawTransient = true;
          markModelCooldown(modelName, TRANSIENT_COOLDOWN_MS, `HTTP ${err.status || 'TIMEOUT'}`);
        }

        if (!options.silent) {
          console.warn(`⚠️ [${tag}] Model ${modelName} (${passLabel}) failed, trying fallback:`, err.message);
        }
      }
    }
    return null;
  };

  // Pass 1: ordered models (healthy first, cooled-down 503 models as backup)
  const pass1Models = getOrderedModels(baseModels);
  const firstHit = await trySequence(pass1Models, 'pass1');
  if (firstHit) return firstHit;

  // Pass 2+: exponential backoff recovery retries ONLY if transient 503/429/timeout occurred
  // Delays: retryDelayMs * 2^(r-1) + jitter (e.g. ~800ms -> ~1600ms -> ~3200ms for 3 retries)
  const maxRetryDelayMs = Number(options.maxRetryDelayMs) || 8000;
  for (let r = 1; r <= recoveryRetries && sawTransient; r++) {
    const jitter = options.noJitter ? 0 : Math.floor(Math.random() * 250);
    const expBase = retryDelayMs * Math.pow(2, r - 1);
    const delay = Math.min(maxRetryDelayMs, expBase) + jitter;
    await sleepImpl(delay);

    const recoveryList = RECOVERY_PRIORITY_MODELS.filter((m) => baseModels.includes(m));
    const retryModels = recoveryList.length > 0 ? recoveryList : baseModels.slice(0, 3);
    const hit = await trySequence(retryModels, `retry${r}`);
    if (hit) return hit;
  }

  const finalErr = lastErr || new Error('All Gemini models failed');
  finalErr.attempts = attempts;
  throw finalErr;
}

module.exports = {
  GEMINI_MODEL_CHAIN,
  RECOVERY_PRIORITY_MODELS,
  TRANSIENT_COOLDOWN_MS,
  PERMANENT_404_COOLDOWN_MS,
  callGeminiGenerateContent,
  isTransientError,
  isModelInCooldown,
  markModelCooldown,
  clearModelCooldown,
  resetAllCooldowns,
  getOrderedModels
};
