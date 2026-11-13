import { get } from 'node:http';

function getJson(url) {
  return new Promise((resolve, reject) => {
    const request = get(url, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { if (body.length < 65536) body += chunk; });
      response.on('end', () => {
        if (response.statusCode !== 200) {
          reject(new Error('OLLAMA_STATUS'));
          return;
        }
        try { resolve(JSON.parse(body)); } catch { reject(new Error('OLLAMA_JSON')); }
      });
    });
    request.setTimeout(5000, () => request.destroy(new Error('OLLAMA_TIMEOUT')));
    request.on('error', reject);
  });
}

export async function requireLocalModel(modelName) {
  let tags;
  try { tags = await getJson('http://127.0.0.1:11434/api/tags'); }
  catch { throw new Error('B2 E2E requires local Ollama at 127.0.0.1:11434'); }
  if (!Array.isArray(tags.models) || !tags.models.some((entry) =>
    entry && entry.name === modelName)) {
    throw new Error(`B2 E2E requires local model ${modelName}`);
  }
}