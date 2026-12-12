// OpenAI Images API client (generations + edits) for image-generated keyframes. Raw fetch, no SDK.
//
// Verified live (2026-12-12, see docs/imagekeys.md): POST /v1/images/generations (JSON) and POST /v1/images/edits
// (JSON body with `images: [{image_url: <data URL>}]`), b64_json output, `usage` with input/output token counts.
// Prices (developers.openai.com/api/docs/pricing, read 2026-12-12; gpt-image-2 / 2.5 / 2.6 families share them):
// image input $8 / 1M tokens, text input $5 / 1M, image output $30 / 1M. Cost is computed from the response usage.

export const IMAGES_URL = 'https://api.openai.com/v1/images';

export interface ImagePricing { textInPerM: number; imageInPerM: number; imageOutPerM: number }
export const IMAGE_PRICING: ImagePricing = { textInPerM: 5, imageInPerM: 8, imageOutPerM: 30 };

export type ImageQuality = 'low' | 'medium' | 'high' | 'auto';

export interface ImageUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  input_tokens_details?: { image_tokens?: number; text_tokens?: number };
  output_tokens_details?: { image_tokens?: number; text_tokens?: number };
}

export interface ImageRequest {
  model: string;
  prompt: string;
  size?: string; // e.g. 1024x1536
  quality?: ImageQuality;
  /** Edit mode: input images (PNG/JPEG bytes). Omit for text-only generation. */
  images?: Buffer[];
  outputFormat?: 'png' | 'jpeg' | 'webp';
  background?: 'opaque' | 'auto';
}

export interface ImageResult {
  png: Buffer;
  model: string;
  usage: ImageUsage;
  costUsd: number;
  latencyMs: number;
  mode: 'generate' | 'edit';
}

/** USD from an Images API usage object (text vs image input split when reported, else all input priced as text). */
export function imageCostFromUsage(u: ImageUsage | undefined, p: ImagePricing = IMAGE_PRICING): number {
  if (!u) return 0;
  const inImg = u.input_tokens_details?.image_tokens ?? 0;
  const inTxt = u.input_tokens_details?.text_tokens ?? Math.max(0, (u.input_tokens ?? 0) - inImg);
  const outTxt = u.output_tokens_details?.text_tokens ?? 0;
  const outImg = u.output_tokens_details?.image_tokens ?? Math.max(0, (u.output_tokens ?? 0) - outTxt);
  // Text output tokens (reasoning) are billed at the image-output rate here: conservative, and absent in practice.
  return (inTxt * p.textInPerM + inImg * p.imageInPerM + (outImg + outTxt) * p.imageOutPerM) / 1e6;
}

export function buildImageBody(req: ImageRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.model,
    prompt: req.prompt,
    n: 1,
    size: req.size ?? '1024x1536',
    quality: req.quality ?? 'low',
    output_format: req.outputFormat ?? 'png',
  };
  if (req.background) body.background = req.background;
  if (req.images?.length) body.images = req.images.map((b) => ({ image_url: `data:image/png;base64,${b.toString('base64')}` }));
  return body;
}

export async function generateImage(req: ImageRequest, opts: { apiKey?: string; timeoutMs?: number; fetch?: typeof fetch } = {}): Promise<ImageResult> {
  const apiKey = opts.apiKey ?? process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY not set');
  const mode = req.images?.length ? 'edit' : 'generate';
  const url = `${IMAGES_URL}/${mode === 'edit' ? 'edits' : 'generations'}`;
  const f = opts.fetch ?? fetch;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const t0 = performance.now();
    try {
      const res = await f(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(buildImageBody(req)),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 240_000),
      });
      const json: any = await res.json().catch(() => undefined);
      const latencyMs = performance.now() - t0;
      if (!res.ok) {
        const err = new Error(`Images API ${res.status}: ${json?.error?.message ?? 'error'}`);
        if (res.status === 429 || res.status >= 500) { lastErr = err; await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); continue; }
        throw err;
      }
      const b64 = json?.data?.[0]?.b64_json;
      if (!b64) throw new Error('Images API returned no b64_json');
      const usage: ImageUsage = json.usage ?? {};
      return { png: Buffer.from(b64, 'base64'), model: json.model ?? req.model, usage, costUsd: imageCostFromUsage(usage), latencyMs, mode };
    } catch (e) {
      if (e instanceof Error && /Images API 4\d\d/.test(e.message) && !/429/.test(e.message)) throw e;
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** House style for every key image: the same wooden mannequin the engine renders, full body, plain backdrop. */
export const MANNEQUIN_STYLE =
  'A plain wooden artist\'s posing mannequin (smooth light-wood body, ball joints, featureless oval head, no clothes, no hands detail), ' +
  'FULL BODY visible from head to feet with margin around it, centered, standing on a flat floor, plain light beige studio background, ' +
  'soft even lighting, camera at chest height, three-quarter front view, no props, no text.';

export function textPrompt(pose: string): string {
  return `${MANNEQUIN_STYLE}\nPose: ${pose}. The pose must be anatomically possible for a human; show it clearly.`;
}

export function editPrompt(pose: string): string {
  return (
    'This image shows a wooden mannequin in its current pose. Redraw the SAME mannequin (same proportions, same camera, same framing, ' +
    'same background and lighting) in a NEW pose: ' + pose + '. Keep the whole body in frame from head to feet. ' +
    'Anatomically possible human pose; the mannequin\'s own left and right are as seen from its point of view. No text, no props.'
  );
}
