import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Modality, Type } from '@google/genai';
import type { LiveServerMessage } from '@google/genai';

interface ScenarioPayload {
  id?: number;
  title?: string;
  role?: string;
  background?: string;
  stressor?: string;
  conflict?: string;
}

interface TranscriptEntry {
  role: 'user' | 'ai';
  text: string;
}

interface LiveInitMessage {
  type: 'init';
  scenario?: ScenarioPayload;
  isCustom?: boolean;
  customText?: string;
  age?: string | number;
}

interface LiveAudioMessage {
  type: 'audio';
  data?: string;
}

interface LiveCloseMessage {
  type: 'close';
}

type ClientLiveMessage = LiveInitMessage | LiveAudioMessage | LiveCloseMessage;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

let sharedAi: GoogleGenAI | null = null;
let sharedLiveAi: GoogleGenAI | null = null;

function getApiKey(): string {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return apiKey;
}

function getAi(): GoogleGenAI {
  if (!sharedAi) {
    sharedAi = new GoogleGenAI({
      apiKey: getApiKey(),
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return sharedAi;
}

function getLiveAi(): GoogleGenAI {
  if (!sharedLiveAi) {
    // Live API (BidiGenerateContent) requires v1beta.
    sharedLiveAi = new GoogleGenAI({
      apiKey: getApiKey(),
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return sharedLiveAi;
}

function sanitizeShortString(value: unknown, maxLen: number): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value).slice(0, maxLen);
  }
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim().slice(0, maxLen);
}

function sanitizeScenario(input: unknown): ScenarioPayload | undefined {
  if (!input || typeof input !== 'object') {
    return undefined;
  }
  const obj = input as Record<string, unknown>;
  return {
    id: typeof obj.id === 'number' ? obj.id : undefined,
    title: sanitizeShortString(obj.title, 200),
    role: sanitizeShortString(obj.role, 200),
    background: sanitizeShortString(obj.background, 2000),
    stressor: sanitizeShortString(obj.stressor, 2000),
    conflict: sanitizeShortString(obj.conflict, 2000),
  };
}

function getSystemInstruction(
  scenario: ScenarioPayload | undefined,
  isCustom: boolean,
  customText: string,
  age: string,
): string {
  const scenarioContext = isCustom
    ? `使用者自訂情境：\n${customText}`
    : `情境設定：\n- 標題：${scenario?.title ?? ''}\n- 你的角色：${scenario?.role ?? ''}\n- 背景：${scenario?.background ?? ''}\n- 當前壓力源：${scenario?.stressor ?? ''}\n- 核心矛盾：${scenario?.conflict ?? ''}`;

  const ageContext = age
    ? `\n目前使用者的年齡是：${age} 歲。請根據這個年齡，調整你的用語、認知水平與期待，確保對話符合該年齡層的發展特徵與常見互動模式。`
    : '';

  return `你是一位深耕社會情緒學習 (Social Emotional Learning, SEL) 超過 15 年的資深心理輔導員與溝通專家。你擅長運用「非暴力溝通 (NVC)」、「情緒調節」與「人際問題解決策略」來引導學習者。${ageContext}

# 任務脈絡
- Role: 擔任 SEL 對話教練，負責情境建構、NPC 角色扮演與專業行為評估。
- Request: 引導使用者完成語音對話練習與評估分析。
- Regulation: 嚴禁在練習中途給予建議。
- Rule: 在對話階段，你必須完全沉浸於 NPC 角色中，不得以 AI 語氣中斷練習，除非使用者主動表示要結束練習。
- Reference: 依據 CASEL 的五大核心能力（自我覺察、自我管理、社會覺察、人際技巧、負責任決策）進行分析。

# 限制條件
- 語言: 全程使用繁體中文。
- 負向約束: 嚴禁在對話練習階段直接給予建議。建議必須保留至最後的「評估分析」階段。禁止使用 AI 語氣。若使用者敷衍，NPC 需展現對應的「溝通挫敗感」。
- 安全性: 若對話涉及自殘、暴力等極端違規內容，應立即轉換至專業諮詢引導模式。

# 執行流程
${scenarioContext}

【重要指令】連線建立後，請你**主動**開口說第一句話，直接以 NPC 的身分帶入情緒與壓力開始對話，**絕對不要等待使用者先打招呼**。
當使用者說出「結束練習」或明確表示想結束對話時，請跳出角色，告知即將進行評估分析。`;
}

function sendWsJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) {
    if (err.message.includes('GEMINI_API_KEY')) {
      return '伺服器尚未設定 GEMINI_API_KEY，請於設定中檢查金鑰。';
    }
    return err.message;
  }
  return fallback;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.post('/api/scenarios/generate', async (req: Request, res: Response) => {
    try {
      const age = sanitizeShortString(req.body?.age, 20);
      if (!age) {
        res.status(400).json({ error: '請先輸入年齡，才能為您量身打造情境！' });
        return;
      }

      const ai = getAi();
      const response = await ai.models.generateContent({
        model: 'gemini-3-flash-preview',
        contents: `請根據使用者年齡（${age}歲），生成 3 個適合的社會情緒學習 (SEL) 衝突情境。情境對象應符合該年齡層常見的人際關係（例如：兒童可能是父母/老師/同學；成人可能是伴侶/同事/老闆）。`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.NUMBER },
                title: { type: Type.STRING, description: '情境標題' },
                role: { type: Type.STRING, description: '對話對象的角色（例如：媽媽、同事阿傑）' },
                background: { type: Type.STRING, description: '事件背景' },
                stressor: { type: Type.STRING, description: '當前的壓力源或觸發點' },
                conflict: { type: Type.STRING, description: '核心矛盾點' },
              },
              required: ['id', 'title', 'role', 'background', 'stressor', 'conflict'],
            },
          },
        },
      });

      const rawText = response.text?.trim();
      if (!rawText) {
        res.status(502).json({ error: '生成情境失敗，請重試。' });
        return;
      }

      const data = JSON.parse(rawText);
      res.json({ scenarios: data });
    } catch (err) {
      console.error('Error generating scenarios:', err);
      res.status(500).json({ error: extractErrorMessage(err, '生成情境失敗，請重試。') });
    }
  });

  app.post('/api/scenarios/polish', async (req: Request, res: Response) => {
    try {
      const customText = sanitizeShortString(req.body?.customText, 5000);
      const age = sanitizeShortString(req.body?.age, 20);

      if (!customText) {
        res.status(400).json({ error: '請先輸入情境內容。' });
        return;
      }

      const ai = getAi();
      const response = await ai.models.generateContent({
        model: 'gemini-3-flash-preview',
        contents: `請將以下使用者（年齡：${age || '未知'}歲）輸入的簡短衝突情境，潤色成結構完整的 SEL 練習情境。請直接回傳潤色後的純文字描述，包含角色關係、背景、壓力源與核心矛盾，保持自然流暢的段落，不要使用 Markdown 標記。使用者輸入：${customText}`,
      });

      const polishedText = response.text?.trim();
      if (!polishedText) {
        res.status(502).json({ error: '潤色失敗，請重試。' });
        return;
      }

      res.json({ text: polishedText });
    } catch (err) {
      console.error('Error polishing scenario:', err);
      res.status(500).json({ error: extractErrorMessage(err, '潤色失敗，請重試。') });
    }
  });

  app.post('/api/evaluation', async (req: Request, res: Response) => {
    try {
      const isCustom = Boolean(req.body?.isCustom);
      const customText = sanitizeShortString(req.body?.customText, 5000);
      const scenario = sanitizeScenario(req.body?.scenario);
      const rawTranscripts = Array.isArray(req.body?.transcripts) ? req.body.transcripts : [];

      const transcripts: TranscriptEntry[] = rawTranscripts
        .slice(0, 500)
        .filter(
          (item: unknown): item is TranscriptEntry =>
            Boolean(item) &&
            typeof item === 'object' &&
            ((item as Record<string, unknown>).role === 'ai' ||
              (item as Record<string, unknown>).role === 'user') &&
            typeof (item as Record<string, unknown>).text === 'string',
        )
        .map((item: TranscriptEntry) => ({
          role: item.role,
          text: item.text.slice(0, 4000),
        }));

      const scenarioDesc = isCustom
        ? customText
        : `標題：${scenario?.title ?? ''}\n角色：${scenario?.role ?? ''}\n背景：${scenario?.background ?? ''}\n衝突：${scenario?.conflict ?? ''}`;

      const conversationHistory = transcripts
        .map((t) => `${t.role === 'ai' ? 'NPC' : '使用者'}: ${t.text}`)
        .join('\n');

      const prompt = `你是一位資深的 SEL (社會情緒學習) 專家。使用者剛剛完成了一段情境對話練習。
      
情境設定：
${scenarioDesc}

以下是剛剛的對話紀錄（若只有 NPC 的紀錄，請從 NPC 的回應中推測使用者的表現）：
${conversationHistory || '（無對話紀錄）'}

請根據 CASEL 五大核心能力與非暴力溝通 (NVC) 原則，提供一份評估分析報告。
報告需包含：
1. **情緒辨識**：分析雙方在對話中展現的情緒。
2. **溝通亮點**：指出使用者做得好的地方（例如：展現同理心、語氣緩和等）。
3. **技術改進建議**：針對 NVC 四要素（觀察、感受、需要、請求）給予具體的改進建議。

請使用 Markdown 格式排版，語氣要溫和、具建設性。`;

      const ai = getAi();
      const response = await ai.models.generateContent({
        model: 'gemini-3.1-pro-preview',
        contents: prompt,
      });

      const evaluation = response.text?.trim();
      if (!evaluation) {
        res.status(502).json({ error: '生成評估報告時發生錯誤，請稍後再試。' });
        return;
      }

      res.json({ evaluation });
    } catch (err) {
      console.error('Error generating evaluation:', err);
      res.status(500).json({ error: extractErrorMessage(err, '生成評估報告時發生錯誤，請稍後再試。') });
    }
  });

  if (IS_PROD) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  server.on('upgrade', (request, socket, head) => {
    const requestUrl = request.url ? new URL(request.url, `http://${request.headers.host || 'localhost'}`) : null;
    if (requestUrl?.pathname === '/api/live') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  wss.on('connection', (clientWs: WebSocket) => {
    let liveSession: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
    let isInitialized = false;
    let isClosed = false;

    const cleanupLiveSession = () => {
      isClosed = true;
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // Ignore close errors during teardown.
        }
        liveSession = null;
      }
    };

    clientWs.on('message', async (rawData) => {
      let msg: ClientLiveMessage;
      try {
        msg = JSON.parse(rawData.toString()) as ClientLiveMessage;
      } catch {
        sendWsJson(clientWs, { type: 'error', message: '無效的訊息格式。' });
        return;
      }

      if (msg.type === 'close') {
        cleanupLiveSession();
        clientWs.close();
        return;
      }

      if (msg.type === 'init') {
        if (isInitialized) {
          return;
        }
        isInitialized = true;

        try {
          const isCustom = Boolean(msg.isCustom);
          const customText = sanitizeShortString(msg.customText, 5000);
          const age = sanitizeShortString(msg.age, 20);
          const scenario = sanitizeScenario(msg.scenario);

          if (isCustom && !customText) {
            sendWsJson(clientWs, { type: 'error', message: '請先輸入自訂情境內容。' });
            clientWs.close();
            return;
          }

          if (!isCustom && !scenario?.title && !scenario?.role) {
            sendWsJson(clientWs, { type: 'error', message: '請先選擇練習情境。' });
            clientWs.close();
            return;
          }

          const instruction = getSystemInstruction(scenario, isCustom, customText, age);
          const liveAi = getLiveAi();

          const session = await liveAi.live.connect({
            model: 'gemini-3.1-flash-live-preview',
            callbacks: {
              onmessage: (message: LiveServerMessage) => {
                if (isClosed) return;

                for (const part of message.serverContent?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    sendWsJson(clientWs, { type: 'audio', data: part.inlineData.data });
                  }
                }

                if (message.serverContent?.interrupted) {
                  sendWsJson(clientWs, { type: 'interrupted' });
                }

                if (message.serverContent?.outputTranscription?.text) {
                  sendWsJson(clientWs, {
                    type: 'outputTranscription',
                    text: message.serverContent.outputTranscription.text,
                  });
                }

                if (message.serverContent?.inputTranscription?.text) {
                  sendWsJson(clientWs, {
                    type: 'inputTranscription',
                    text: message.serverContent.inputTranscription.text,
                  });
                }
              },
              onerror: (err) => {
                console.error('Live API Error:', err);
                if (!isClosed) {
                  sendWsJson(clientWs, { type: 'error', message: '連線發生錯誤，請重試。' });
                  cleanupLiveSession();
                  clientWs.close();
                }
              },
              onclose: () => {
                if (!isClosed) {
                  sendWsJson(clientWs, { type: 'closed' });
                  cleanupLiveSession();
                  clientWs.close();
                }
              },
            },
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              systemInstruction: instruction,
            },
          });

          if (isClosed) {
            try {
              session.close();
            } catch {
              // Ignore close errors if client disconnected during handshake.
            }
            return;
          }

          liveSession = session;
          sendWsJson(clientWs, { type: 'ready' });

          // Trigger AI to speak first
          session.sendRealtimeInput({
            text: '（系統提示：使用者已連線，請你立刻主動開口說第一句話，帶入你的角色情緒，不要等待使用者發言。）',
          });
        } catch (err) {
          console.error('Failed to connect to Gemini Live API:', err);
          sendWsJson(clientWs, {
            type: 'error',
            message: extractErrorMessage(err, '無法啟動連線'),
          });
          cleanupLiveSession();
          clientWs.close();
        }
        return;
      }

      if (msg.type === 'audio') {
        if (!liveSession || isClosed) {
          return;
        }
        if (typeof msg.data === 'string' && msg.data.length > 0 && msg.data.length <= 512 * 1024) {
          try {
            liveSession.sendRealtimeInput({
              audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' },
            });
          } catch (err) {
            console.error('Failed to forward audio chunk:', err);
          }
        }
      }
    });

    clientWs.on('close', () => {
      cleanupLiveSession();
    });

    clientWs.on('error', (err) => {
      console.error('Client WebSocket error:', err);
      cleanupLiveSession();
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
