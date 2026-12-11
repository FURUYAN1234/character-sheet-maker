import {createApiWorkFetch,throwIfApiWorkCancelled} from './api-work.js';
import catalog from './openai-models.json' with { type: 'json' };
export const OPENAI_TEXT_MODELS = catalog.models;
export const OPENAI_TEXT_PRICE_SNAPSHOT_DATE = catalog.priceSnapshotDate;
export const DEFAULT_OPENAI_TEXT_MODEL = 'gpt-6-luna';
export const OPENAI_IMAGE_ANALYSIS_MODEL = 'gpt-6-luna';
let selectedTextModel = DEFAULT_OPENAI_TEXT_MODEL;
let textModelStatus = { selected: selectedTextModel, attempted: [], adopted: null };
export const getOpenAITextModelStatus = () => ({...textModelStatus, attempted: [...textModelStatus.attempted]});
export const getTextModelRoute = (id = selectedTextModel) => {
  const index = OPENAI_TEXT_MODELS.findIndex(model => model.id === id);
  if (index < 0) throw new Error('Unknown OpenAI text model');
  return OPENAI_TEXT_MODELS.slice(index).map(model => model.id);
};
export const setOpenAITextModel = id => { getTextModelRoute(id); selectedTextModel = id; textModelStatus = { selected: id, attempted: [], adopted: null }; };

let currentOpenAIApiKey = "";

export const setOpenAIApiKey = (key) => {
  currentOpenAIApiKey = key;
};

export const getOpenAIApiKey = () => currentOpenAIApiKey;

const OPENAI_IMAGE_MODELS = [
  { id: "gpt-image-2.6-sunburst", quality: "xhigh" }
];
const OPENAI_IMAGE_TIMEOUT_MS = 600000;
const OPENAI_IMAGE_TIMEOUT_SECONDS = OPENAI_IMAGE_TIMEOUT_MS / 1000;
const OPENAI_IMAGE_PROMPT_MAX_CHARS = 32000;

const callChatCompletion = async (modelId, messages, apiKey, options = {}) => {
  const fetchForWork = createApiWorkFetch();
  const controller = new AbortController();
  const reasoning = /^gpt-(6|5\.6)(?:[.-])/.test(modelId);
  const timeoutMs = reasoning ? Math.max(options.timeoutMs || 60000, 120000) : options.timeoutMs || 60000;
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchForWork("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: modelId,
        messages,
        ...(reasoning ? { max_completion_tokens: Math.max(options.maxTokens || 0, 32768) } : { temperature: options.temperature ?? 0.8, max_tokens: options.maxTokens ?? 4096 }),
        ...(options.responseFormat ? { response_format: options.responseFormat } : {})
      }),
      signal: controller.signal,
    });

    const data = await response.json().catch(error => { throwIfApiWorkCancelled(error); return {}; });
    if (!response.ok) {
      const error = new Error(`${response.status} ${data.error?.message || response.statusText}`);
      error.terminal = [401, 403, 429].includes(response.status);
      throw error;
    }

    if (data.choices?.[0]?.finish_reason === 'length') {
      const error = new Error('応答がトークン上限で切れました。再実行してください。');
      error.terminal = true;
      throw error;
    }

    if (data.choices?.[0]?.message?.refusal || data.choices?.[0]?.finish_reason === 'content_filter') {
      const error = new Error('OpenAI refused the request'); error.terminal = true; throw error;
    }
    const choice = data.choices?.[0];
    const text = choice?.message?.content;
    if (choice?.finish_reason !== 'stop' || typeof text !== 'string' || !text.trim()) {
      const error = new Error('OpenAI response is incomplete or empty'); error.terminal = true; throw error;
    }
    return { text, model: modelId };
  } catch (e) {
      throwIfApiWorkCancelled(e);
    if (e.name === "AbortError") throw new Error(`Timeout (${timeoutMs / 1000}s)`);
    throw e;
  } finally {
    clearTimeout(timeoutId);
  }
};

const contextToPromptText = (context, skipKey) => Object.entries(context)
  .filter(([key, value]) => value && key !== skipKey)
  .slice(0, 18)
  .map(([key, value]) => `${key}: ${value}`)
  .join("\n");

const GACHA_CONTEXT_FIELDS = [
  'sex', 'species', 'ageGroup', 'personality', 'speechStyle', 'eraStyle', 'archetype',
  'artStyle', 'costume', 'weapon', 'actionTendency', 'emotionRange', 'directionStyle',
];

export const buildGachaContextText = (context) => GACHA_CONTEXT_FIELDS
  .filter((key) => context[key])
  .map((key) => `${key}: ${context[key]}`)
  .join("\n");

export const generateFieldValueOAI = async (fieldKey, fieldLabel, context, onStatusUpdate) => {
  if (!currentOpenAIApiKey) throw new Error("OpenAI API key is not set.");

  const prompt = `You are a professional Japanese character-sheet designer.
Generate exactly one concise Japanese value for the field below.
Return the value only. Do not add explanations, quotes, Markdown, or labels.

Field: ${fieldLabel}
Existing settings:
${contextToPromptText(context, fieldKey)}`;

  const messages = [{ role: "user", content: prompt }];

  textModelStatus = {selected: selectedTextModel, attempted: [], adopted: null};
  for (const modelId of getTextModelRoute()) {
    textModelStatus.attempted.push(modelId);
    try {
      if (onStatusUpdate) onStatusUpdate(`> [API] ${modelId} starting...`);
      const result = await callChatCompletion(modelId, messages, currentOpenAIApiKey);
      textModelStatus.adopted = modelId;
      if (onStatusUpdate) onStatusUpdate(`> [API] complete (${modelId})`);
      return result.text.trim().replace(/^["「『]|["」』]$/g, "");
    } catch (e) {
      throwIfApiWorkCancelled(e);
      if (e.terminal) throw e;
      console.warn(`[OpenAI FieldGen] ${modelId} failed:`, e.message);
      if (onStatusUpdate) onStatusUpdate(`> [API] ${modelId} failed. Trying next model...`);
    }
  }

  throw new Error("OpenAI text generation failed for all fallback models.");
};

export const generateGachaTextsOAI = async (context, onStatusUpdate) => {
  if (!currentOpenAIApiKey) throw new Error("OpenAI API key is not set.");

  const prompt = `You are a professional Japanese character-sheet designer.
Generate vivid, coherent character details in Japanese from the settings below.
Respect sex, age group, personality, speech style, era/world style, and archetype.
Return only valid JSON with these string keys:
name, catchphrase, dialogue, likes, dislikes, nickname.

Settings:
${buildGachaContextText(context)}`;

  const messages = [{ role: "user", content: prompt }];

  textModelStatus = {selected: selectedTextModel, attempted: [], adopted: null};
  for (const modelId of getTextModelRoute()) {
    textModelStatus.attempted.push(modelId);
    try {
      if (onStatusUpdate) onStatusUpdate(`> [API] ${modelId} starting...`);
      const result = await callChatCompletion(modelId, messages, currentOpenAIApiKey, {
        timeoutMs: 25000,
        responseFormat: { type: "json_object" }
      });
      textModelStatus.adopted = modelId;
      if (onStatusUpdate) onStatusUpdate(`> [API] complete (${modelId})`);
      return JSON.parse(result.text);
    } catch (e) {
      throwIfApiWorkCancelled(e);
      if (e.terminal) throw e;
      console.warn(`[OpenAI GachaGen] ${modelId} failed:`, e.message);
      if (onStatusUpdate) onStatusUpdate(`> [API] ${modelId} failed. Trying next model...`);
    }
  }

  return null;
};

export const inferPromptFromImageOAI = async (imageDataUrl, instruction, onStatusUpdate, options = {}) => {
  if (!currentOpenAIApiKey) throw new Error('OpenAI API key is not set.');
  const modelId = OPENAI_IMAGE_ANALYSIS_MODEL;
  onStatusUpdate?.(`> [image analysis] ${modelId} starting...`);
  const result = await callChatCompletion(modelId, [{
    role: 'user',
    content: [
      { type: 'text', text: instruction },
      { type: 'image_url', image_url: { url: imageDataUrl, detail: 'high' } },
    ],
  }], currentOpenAIApiKey, {
    timeoutMs: 60000, temperature: 0.3, maxTokens: 32768,
    requireComplete: options.requireComplete,
    responseFormat: options.responseFormat,
  });
  return { prompt: result.text.trim(), model: result.model };
};

export const generateImageOAI = async (prompt, onStatusUpdate) => {
  const fetchForWork = createApiWorkFetch();
  if (!currentOpenAIApiKey) throw new Error("OpenAI API key is not set.");

  const dallePrompt = `Please generate an illustration of a character perfectly reflecting the settings below.
Render a clear, well-crafted character sheet. Preserve any specified facial anatomy and distinguishing features across views.
Strictly include all elements mentioned in the Character Settings, including hairstyle, clothing, accessories, colors, body type, personality, and mood.
Strictly adhere to the requested art style, layout, and background rules without automatically overriding them.

# Character Settings:
${prompt}`;

  const promptLength = dallePrompt.length;
  if (promptLength > OPENAI_IMAGE_PROMPT_MAX_CHARS) {
    throw new Error(`OpenAI image prompt is too long (${promptLength.toLocaleString()} / ${OPENAI_IMAGE_PROMPT_MAX_CHARS.toLocaleString()} chars). Shorten the prompt and retry.`);
  }
  if (promptLength > OPENAI_IMAGE_PROMPT_MAX_CHARS * 0.9 && onStatusUpdate) {
    onStatusUpdate(`> [image] OpenAI prompt is near the limit (${promptLength.toLocaleString()} / ${OPENAI_IMAGE_PROMPT_MAX_CHARS.toLocaleString()} chars)`);
  }

  let lastError = null;
  for (let index = 0; index < OPENAI_IMAGE_MODELS.length; index += 1) {
    const { id: model, quality } = OPENAI_IMAGE_MODELS[index];
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), OPENAI_IMAGE_TIMEOUT_MS);

    try {
      if (onStatusUpdate) onStatusUpdate(`> [image] ${model} generation started... (2-10 min)`);
      const response = await fetchForWork("https://api.openai.com/v1/images/generations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${currentOpenAIApiKey}`
        },
        body: JSON.stringify({
          model,
          prompt: dallePrompt,
          n: 1,
          size: "1024x1792",
          quality,
          output_format: "png"
        }),
        signal: controller.signal
      });

      const data = await response.json().catch(error => { throwIfApiWorkCancelled(error); return {}; });
      if (!response.ok) {
        throw new Error(`OpenAI API Error: ${response.status} ${data.error?.message || response.statusText}`);
      }

      const imgData = data.data?.[0];
      if (!imgData?.b64_json) {
        throw new Error("OpenAI response did not include base64 image data.");
      }

      if (onStatusUpdate) onStatusUpdate(`> [image] generation complete (${model})`);
      return {
        base64Img: imgData.b64_json,
        mimeType: "image/png",
        usedModel: model
      };
    } catch (err) {
      throwIfApiWorkCancelled(err);
      if (/safety|SAFETY|content_policy/i.test(err.message)) {
        throw new Error("OpenAI image generation was blocked by the content policy.");
      }
      lastError = err.name === "AbortError"
        ? new Error(`Timeout (${OPENAI_IMAGE_TIMEOUT_SECONDS}s). The server may be congested; please retry later.`)
        : err;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  throw lastError || new Error("OpenAI image generation failed for all configured models.");
};
