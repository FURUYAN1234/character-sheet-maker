import {createApiWorkFetch,throwIfApiWorkCancelled} from './api-work.js';
import { getApiKey, diagnoseConnection } from "./gemini.js";

const IMAGE_TIMEOUT_MS = 300000;
const MODELS_TO_TRY = [
  "gemini-nano-banana-3"
];

const buildGeminiImageBody = (prompt, model) => ({
  model,
  input: [{ type: "text", text: prompt }],
  response_format: { type: "image", mime_type: "image/jpeg" }
});

const extractGeminiImage = (data, modelId) => {
  const parts = (data.steps || [])
    .filter(step => step.type === 'model_output')
    .flatMap(step => step.content || []);
  const images = parts.filter(part => part.type === 'image' && part.data && part.thought !== true);

  if (data.status !== 'completed' || images.length !== 1) {
    const textResponse = parts
      .map(part => part.text)
      .filter(Boolean)
      .join(" ")
      .slice(0, 500);
    const suffix = textResponse ? ` Text response: ${textResponse}` : "";
    throw new Error(`Unexpected format from ${modelId}: missing image output.${suffix}`);
  }

  const [imagePart] = images;
  return {
    base64Img: imagePart.data,
    mimeType: imagePart.mime_type || "image/jpeg",
    usedModel: modelId
  };
};

export const generateImage = async (prompt, onStatusUpdate) => {
  const fetchForWork = createApiWorkFetch();
  const currentApiKey = getApiKey();
  if (!currentApiKey) throw new Error("Gemini API key is not set.");

  let lastError = null;
  const attemptedModels = [];

  for (const modelId of MODELS_TO_TRY) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS);

    try {
      console.log(`[ImageGen] Attempting: ${modelId}`);
      attemptedModels.push(modelId);
      if (onStatusUpdate) onStatusUpdate(`> [image] ${modelId} generation started... (2-5 min)`);

      const response = await fetchForWork(
        'https://generativelanguage.googleapis.com/v1beta/interactions',
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": currentApiKey },
          body: JSON.stringify(buildGeminiImageBody(prompt, modelId)),
          signal: controller.signal,
        }
      );

      const data = await response.json().catch(error => { throwIfApiWorkCancelled(error); return {}; });
      if (!response.ok || data.error) {
        throw new Error(`API Error: ${response.status} ${data.error?.message || response.statusText}`);
      }

      const result = extractGeminiImage(data, modelId);
      if (onStatusUpdate) onStatusUpdate(`> [image] generation complete (${modelId})`);
      return result;
    } catch (e) {
      throwIfApiWorkCancelled(e);
      const msg = e.name === "AbortError" ? `Timeout (${IMAGE_TIMEOUT_MS / 1000}s)` : e.message;
      console.warn(`[ImageGen] ${modelId} failed:`, msg);
      lastError = new Error(msg);
      if (onStatusUpdate) onStatusUpdate(`> [image] ${modelId} failed: ${msg.substring(0, 80)}`);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  if (onStatusUpdate) onStatusUpdate("> [image] all Gemini image models failed. Running account diagnostics...");
  try {
    const diagnosis = await diagnoseConnection();
    console.error("IMAGE DIAGNOSIS:", diagnosis);
    if (diagnosis.includes("Quota") || diagnosis.includes("429")) {
      throw new Error("Gemini image generation quota was exceeded. Wait and retry later.");
    }
    if (diagnosis.includes("SAFETY") || diagnosis.includes("PROHIBITED")) {
      throw new Error("Gemini image generation was blocked by the safety filter.");
    }
    if (diagnosis.includes("404")) {
      throw new Error("Gemini image generation model is unavailable for this API key.");
    }
    throw new Error(`All Gemini image models failed. ${diagnosis}`);
  } catch (diagErr) {
      throwIfApiWorkCancelled(diagErr);
    throw diagErr || lastError || new Error(`All image generation models failed (${attemptedModels.join(", ")}).`);
  }
};
