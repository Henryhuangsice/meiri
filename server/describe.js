// 识别照片内容：把照片交给 Claude，返回主体、标签、一句描述和一句可用作记录的话。
// 只在服务端运行，API 密钥不会进入浏览器。
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';

const MAX_BODY = 8 * 1024 * 1024;

const Vision = z.object({
  subject: z.string().describe('照片主体的具体名称，尽量精确到品种或物件名，例如“紫芦莉”“手冲咖啡”'),
  tags: z.array(z.string()).describe('3 到 5 个简短标签：场景、时间、天气、氛围等'),
  scene: z.string().describe('一句话客观描述画面，不超过 30 个字'),
  caption: z.string().describe('一两句适合写进生活日记的话，第一人称，克制、具体，不超过 50 个字'),
});

const SYSTEM = `你在为一款生活记录应用读取照片内容。全部用简体中文回答。
主体名称要具体：能认出品种、菜名、地标就写出来，认不准就写你有把握的上位类别，不要编造。
照片里如果有人，只描述可见的外观和动作，不要推测或说出任何人的身份。`;

export const available = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

let client;

export async function describe(base64Jpeg) {
  client ??= new Anthropic();
  const response = await client.beta.messages.parse({
    model: 'claude-opus-5-5',
    max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM,
    output_config: { effort: 'low', format: betaZodOutputFormat(Vision) },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: base64Jpeg } },
        { type: 'text', text: '读取这张照片的内容。' },
      ],
    }],
  });
  if (response.stop_reason === 'refusal') throw Object.assign(new Error('这张照片无法识别'), { status: 422 });
  if (!response.parsed_output) throw Object.assign(new Error('识别结果不完整，请重试'), { status: 502 });
  const out = response.parsed_output;
  return { ...out, tags: out.tags.slice(0, 5) };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('照片太大'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** connect 风格的中间件：GET 查询是否可用，POST {image: base64} 识别 */
export async function handler(req, res) {
  const send = (status, body) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
  };
  if (req.method === 'GET') return send(200, { available: available() });
  if (req.method !== 'POST') return send(405, { error: '不支持的请求' });
  if (!available()) return send(503, { error: '还没有配置 ANTHROPIC_API_KEY' });
  try {
    const { image } = JSON.parse(await readBody(req));
    if (typeof image !== 'string' || !image) return send(400, { error: '缺少照片' });
    send(200, await describe(image));
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) return send(401, { error: 'API 密钥无效' });
    if (err instanceof Anthropic.RateLimitError) return send(429, { error: '请求太频繁，稍后再试' });
    if (err instanceof Anthropic.APIError) { console.error(err); return send(502, { error: `识别服务出错（${err.status ?? '网络'}）` }); }
    console.error(err);
    send(err.status || 500, { error: err.message || '识别失败' });
  }
}
