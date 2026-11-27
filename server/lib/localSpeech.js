import { WaveFile } from 'wavefile';
import { AiError } from './ai.js';

let pipelinePromise;

async function getPipeline() {
  if (!pipelinePromise) pipelinePromise = (async () => {
    const { env, pipeline } = await import('@huggingface/transformers');
    env.cacheDir = process.env.SPEECH_MODEL_DIR || '/data/speech-models';
    env.allowRemoteModels = true;
    return pipeline('automatic-speech-recognition', 'onnx-community/whisper-small', { dtype: 'q8' });
  })().catch(error => { pipelinePromise = null; throw error; });
  return pipelinePromise;
}

export async function transcribeLocal(buffer, language = 'en') {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new AiError('The voice recording format is not supported.', 400);
  }
  if (!['en', 'ar'].includes(language)) throw new AiError('Choose English or Arabic.', 400);
  try {
    const wav = new WaveFile(buffer);
    wav.toBitDepth('32f');
    wav.toSampleRate(16000);
    let samples = wav.getSamples();
    if (Array.isArray(samples)) samples = samples.length > 1
      ? Float32Array.from(samples[0], (value, i) => (value + samples[1][i]) / Math.sqrt(2))
      : samples[0];
    if (samples.length > 16000 * 90) throw new AiError('Voice messages can be up to 90 seconds.', 400);
    const transcriber = await getPipeline();
    const result = await transcriber(samples, { language: language === 'ar' ? 'arabic' : 'english', task: 'transcribe' });
    const text = String(result.text || '').trim().slice(0, 4000);
    if (!text) throw new AiError('I could not hear any words. Try recording again.');
    return text;
  } catch (error) {
    if (error instanceof AiError) throw error;
    throw new AiError('Local speech recognition could not start. Check the server model download and try again.', 503);
  }
}
