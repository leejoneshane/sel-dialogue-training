import { useState, useEffect, useRef } from 'react';
import { AudioRecorder } from './lib/audio-recorder';
import { AudioPlayer } from './lib/audio-player';
import { Mic, MicOff, Loader2, Play, Square, MessageSquare, User, Activity, RefreshCw, Sparkles, ArrowLeft, Trash2, Undo, Bot } from 'lucide-react';
import { cn } from './lib/utils';
import ReactMarkdown from 'react-markdown';

interface Scenario {
  id: number;
  title: string;
  role: string;
  background: string;
  stressor: string;
  conflict: string;
}

interface ServerLiveMessage {
  type: 'ready' | 'audio' | 'interrupted' | 'outputTranscription' | 'inputTranscription' | 'error' | 'closed';
  data?: string;
  text?: string;
  message?: string;
}

const DEFAULT_SCENARIOS: Scenario[] = [
  {
    id: 1,
    title: '團隊分工衝突',
    role: '同事/同學「阿傑」',
    background: '你們正在合作一個即將到期的重要專案，但阿傑最近總是遲交進度，甚至常常聯絡不到人。',
    stressor: '專案期限只剩兩天，你為了彌補他的進度已經連續熬夜，感到身心俱疲且憤怒；而阿傑似乎覺得你管得太多、態度太強勢。',
    conflict: '責任分配不均、溝通缺乏信任與互相理解。'
  },
  {
    id: 2,
    title: '生活界線與尊重',
    role: '室友/家人「小林」',
    background: '小林經常把公共區域弄得很亂，且屢勸不聽。你們之前已經為此有過小摩擦。',
    stressor: '你剛結束非常疲憊的一天回到家，卻看到客廳桌上堆滿了小林的雜物，水槽裡還有他昨晚沒洗的碗盤。',
    conflict: '對生活環境標準不一，以及你感到自己的界線與付出不被尊重。'
  },
  {
    id: 3,
    title: '朋友間的信任危機',
    role: '好朋友「佳琪」',
    background: '你把一個非常私人的煩惱（或秘密）告訴了佳琪，並特別叮囑她不要告訴別人。',
    stressor: '你今天從另一個不熟的朋友口中，聽到了這件私事。你感到極度震驚與被背叛，而佳琪目前還不知道你已經發現了這件事。',
    conflict: '信任破裂、被背叛的受傷感與關係修復的困難。'
  }
];

export default function App() {
  const [step, setStep] = useState<'select' | 'practice' | 'evaluation'>('select');
  const [age, setAge] = useState<string>('');
  const [scenarios, setScenarios] = useState<Scenario[]>(DEFAULT_SCENARIOS);
  const [selectedScenarioId, setSelectedScenarioId] = useState<number | null>(null);
  const [isCustom, setIsCustom] = useState(false);
  const [customText, setCustomText] = useState('');
  
  const [isLoadingScenarios, setIsLoadingScenarios] = useState(false);
  const [isPolishing, setIsPolishing] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  
  const [transcripts, setTranscripts] = useState<{role: 'user' | 'ai', text: string}[]>([]);

  const removeTranscript = (index: number) => {
    setTranscripts(prev => prev.filter((_, i) => i !== index));
  };

  const removeLastTurn = () => {
    setTranscripts(prev => {
      if (prev.length === 0) return prev;
      // If last is AI, remove it and the preceding user message if it exists
      if (prev[prev.length - 1].role === 'ai') {
        if (prev.length >= 2 && prev[prev.length - 2].role === 'user') {
          return prev.slice(0, -2);
        }
        return prev.slice(0, -1);
      }
      // If last is user, just remove it
      return prev.slice(0, -1);
    });
  };
  const [isAiSpeaking, setIsAiSpeaking] = useState(false);
  
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [evaluationResult, setEvaluationResult] = useState<string>('');

  const wsRef = useRef<WebSocket | null>(null);
  const recorderRef = useRef<AudioRecorder | null>(null);
  const playerRef = useRef<AudioPlayer | null>(null);
  const isMutedRef = useRef<boolean>(false);
  const aiSpeakingTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  const handleGenerateScenarios = async () => {
    if (!age) {
      setError("請先輸入年齡，才能為您量身打造情境！");
      return;
    }
    setIsLoadingScenarios(true);
    setError(null);
    try {
      const response = await fetch('/api/scenarios/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ age }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "生成情境失敗，請重試。");
      }
      setScenarios(data.scenarios);
      setSelectedScenarioId(null);
      setIsCustom(false);
    } catch (e: any) {
      console.error(e);
      setError(e?.message || "生成情境失敗，請重試。");
    } finally {
      setIsLoadingScenarios(false);
    }
  };

  const handlePolish = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!customText.trim()) return;
    setIsPolishing(true);
    setError(null);
    try {
      const response = await fetch('/api/scenarios/polish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ age, customText }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "潤色失敗，請重試。");
      }
      setCustomText(data.text.trim());
    } catch (e: any) {
      console.error(e);
      setError(e?.message || "潤色失敗，請重試。");
    } finally {
      setIsPolishing(false);
    }
  };

  const stopSession = () => {
    if (aiSpeakingTimeoutRef.current !== null) {
      window.clearTimeout(aiSpeakingTimeoutRef.current);
      aiSpeakingTimeoutRef.current = null;
    }
    if (recorderRef.current) {
      recorderRef.current.stop();
      recorderRef.current = null;
    }
    if (playerRef.current) {
      playerRef.current.stop();
      playerRef.current = null;
    }
    if (wsRef.current) {
      const ws = wsRef.current;
      wsRef.current = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'close' }));
        } catch {
          // Ignore send errors while closing.
        }
      }
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    }
    setIsAiSpeaking(false);
    setIsConnected(false);
    setIsConnecting(false);
  };

  const startSession = async () => {
    if (!isCustom && selectedScenarioId === null) return;
    if (isCustom && !customText.trim()) return;

    setIsConnecting(true);
    setError(null);
    setTranscripts([]);

    try {
      const scenario = scenarios.find(s => s.id === selectedScenarioId);

      playerRef.current = new AudioPlayer();
      await playerRef.current.resume();

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/api/live`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({
          type: 'init',
          scenario,
          isCustom,
          customText,
          age,
        }));
      };

      ws.onmessage = async (event) => {
        let message: ServerLiveMessage;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }

        if (message.type === 'ready') {
          setIsConnected(true);
          setIsConnecting(false);
          setStep('practice');

          try {
            recorderRef.current = new AudioRecorder((base64Data) => {
              if (!isMutedRef.current && wsRef.current?.readyState === WebSocket.OPEN) {
                wsRef.current.send(JSON.stringify({
                  type: 'audio',
                  data: base64Data,
                }));
              }
            });
            await recorderRef.current.start();
          } catch (micErr: any) {
            console.error('Microphone error:', micErr);
            setError(micErr?.message || "無法存取麥克風，請檢查權限設定。");
            stopSession();
          }
          return;
        }

        if (message.type === 'audio' && message.data && playerRef.current) {
          playerRef.current.playBase64(message.data);
          setIsAiSpeaking(true);
          if (aiSpeakingTimeoutRef.current !== null) {
            window.clearTimeout(aiSpeakingTimeoutRef.current);
          }
          aiSpeakingTimeoutRef.current = window.setTimeout(() => {
            setIsAiSpeaking(false);
            aiSpeakingTimeoutRef.current = null;
          }, 1000);
          return;
        }

        if (message.type === 'interrupted' && playerRef.current) {
          playerRef.current.clearQueue();
          return;
        }

        if (message.type === 'outputTranscription' && message.text) {
          const text = message.text;
          if (text.trim()) {
            setTranscripts(prev => {
              const last = prev[prev.length - 1];
              if (last && last.role === 'ai') {
                return [...prev.slice(0, -1), { role: 'ai', text: last.text + text }];
              }
              return [...prev, { role: 'ai', text }];
            });
          }
          return;
        }

        if (message.type === 'inputTranscription' && message.text) {
          const text = message.text;
          if (text.trim()) {
            setTranscripts(prev => {
              const last = prev[prev.length - 1];
              if (last && last.role === 'user') {
                return [...prev.slice(0, -1), { role: 'user', text: last.text + text }];
              }
              return [...prev, { role: 'user', text }];
            });
          }
          return;
        }

        if (message.type === 'error') {
          setError(message.message || "連線發生錯誤，請重試。");
          stopSession();
          return;
        }

        if (message.type === 'closed') {
          stopSession();
        }
      };

      ws.onerror = (err) => {
        console.error("Live WebSocket Error:", err);
        setError("連線發生錯誤，請重試。");
        stopSession();
      };

      ws.onclose = () => {
        // We don't automatically trigger endPractice here because it might be a network drop.
        // The user explicitly clicking "Stop" triggers endPractice.
        stopSession();
      };

    } catch (err: any) {
      console.error(err);
      setError(err.message || "無法啟動連線");
      stopSession();
    }
  };

  const endPractice = async () => {
    stopSession();
    setStep('evaluation');
    setIsEvaluating(true);
    setEvaluationResult('');

    try {
      const scenario = scenarios.find(s => s.id === selectedScenarioId);
      const response = await fetch('/api/evaluation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scenario,
          isCustom,
          customText,
          transcripts,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || '生成評估報告時發生錯誤，請稍後再試。');
      }
      setEvaluationResult(data.evaluation);
    } catch (err: any) {
      console.error(err);
      setEvaluationResult(err?.message || '生成評估報告時發生錯誤，請稍後再試。');
    } finally {
      setIsEvaluating(false);
    }
  };

  useEffect(() => {
    return () => {
      stopSession();
    };
  }, []);

  return (
    <div className="min-h-screen bg-[#f5f5f0] font-sans text-gray-900">
      <header className="bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between sticky top-0 z-10">
        <div className="flex items-center gap-2">
          <Activity className="w-6 h-6 text-[#5A5A40]" />
          <h1 className="text-xl font-semibold tracking-tight text-[#5A5A40]">SEL 對話教練</h1>
        </div>
        {isConnected && (
          <div className="flex items-center gap-2 text-sm font-medium text-green-600 bg-green-50 px-3 py-1 rounded-full">
            <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
            對話進行中
          </div>
        )}
      </header>

      <main className="max-w-4xl mx-auto p-6">
        {error && (
          <div className="mb-6 p-4 bg-red-50 border border-red-200 text-red-700 rounded-xl">
            {error}
          </div>
        )}

        {step === 'select' && (
          <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
            <div className="text-center max-w-2xl mx-auto mb-8">
              <h2 className="text-3xl font-serif text-[#5A5A40] mb-4">設定與選擇情境</h2>
              <p className="text-gray-600 mb-6">
                請輸入您的年齡，讓我們為您量身打造適合的對話角色與情境。
              </p>
              
              <div className="flex items-center justify-center gap-4 max-w-sm mx-auto">
                <input
                  type="number"
                  placeholder="您的年齡"
                  value={age}
                  onChange={(e) => setAge(e.target.value)}
                  className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:border-[#5A5A40] focus:ring-1 focus:ring-[#5A5A40] outline-none text-center text-lg"
                />
                <button
                  onClick={handleGenerateScenarios}
                  disabled={isLoadingScenarios || !age}
                  className="shrink-0 bg-white border border-gray-200 text-[#5A5A40] px-4 py-3 rounded-xl font-medium flex items-center gap-2 hover:bg-gray-50 disabled:opacity-50 transition-colors"
                >
                  {isLoadingScenarios ? <Loader2 className="w-5 h-5 animate-spin" /> : <RefreshCw className="w-5 h-5" />}
                  重新生成
                </button>
              </div>
            </div>

            <div className="grid md:grid-cols-3 gap-6">
              {scenarios.map((scenario) => (
                <button
                  key={scenario.id}
                  onClick={() => {
                    setSelectedScenarioId(scenario.id);
                    setIsCustom(false);
                  }}
                  className={cn(
                    "text-left p-6 rounded-3xl transition-all duration-200 border-2 bg-white shadow-sm hover:shadow-md",
                    selectedScenarioId === scenario.id && !isCustom
                      ? "border-[#5A5A40] ring-4 ring-[#5A5A40]/10"
                      : "border-transparent hover:border-gray-200"
                  )}
                >
                  <div className="text-sm font-bold text-[#5A5A40] mb-2">情境 {scenario.id}</div>
                  <h3 className="text-xl font-semibold mb-3">{scenario.title}</h3>
                  <div className="space-y-2 text-sm text-gray-600">
                    <p><span className="font-medium text-gray-900">角色：</span>{scenario.role}</p>
                    <p className="line-clamp-3"><span className="font-medium text-gray-900">背景：</span>{scenario.background}</p>
                  </div>
                </button>
              ))}
            </div>

            <div className="mt-8">
              <div
                onClick={() => {
                  setIsCustom(true);
                  setSelectedScenarioId(null);
                }}
                className={cn(
                  "w-full text-left p-6 rounded-3xl transition-all duration-200 border-2 bg-white shadow-sm cursor-pointer",
                  isCustom
                    ? "border-[#5A5A40] ring-4 ring-[#5A5A40]/10"
                    : "border-transparent hover:border-gray-200"
                )}
              >
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-xl font-semibold">自行輸入情境</h3>
                  {isCustom && (
                    <button
                      onClick={handlePolish}
                      disabled={isPolishing || !customText.trim()}
                      className="flex items-center gap-1.5 text-sm font-medium bg-amber-50 text-amber-700 px-3 py-1.5 rounded-full hover:bg-amber-100 disabled:opacity-50 transition-colors"
                    >
                      {isPolishing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                      AI 潤色
                    </button>
                  )}
                </div>
                {isCustom ? (
                  <textarea
                    value={customText}
                    onChange={(e) => setCustomText(e.target.value)}
                    placeholder="請描述你想練習的情境、角色關係與衝突點..."
                    className="w-full h-32 p-4 rounded-xl border border-gray-200 focus:border-[#5A5A40] focus:ring-1 focus:ring-[#5A5A40] resize-none outline-none"
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <p className="text-gray-600">點擊輸入你自己的真實情境</p>
                )}
              </div>
            </div>

            <div className="flex justify-center pt-8">
              <button
                onClick={startSession}
                disabled={isConnecting || (!isCustom && selectedScenarioId === null) || (isCustom && !customText.trim())}
                className="bg-[#5A5A40] text-white px-8 py-4 rounded-full font-medium text-lg flex items-center gap-2 hover:bg-[#4a4a35] disabled:opacity-50 disabled:cursor-not-allowed transition-colors shadow-lg shadow-[#5A5A40]/20"
              >
                {isConnecting ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    連線中...
                  </>
                ) : (
                  <>
                    <Play className="w-5 h-5" />
                    開始語音練習
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {step === 'practice' && (
          <div className="max-w-2xl mx-auto animate-in fade-in slide-in-from-bottom-4 duration-500">
            <div className="bg-white rounded-3xl p-8 shadow-sm border border-gray-100 text-center mb-8">
              <div className="relative w-32 h-32 mx-auto mb-6">
                <div className={cn(
                  "absolute inset-0 rounded-full bg-[#5A5A40]/10 transition-transform duration-500",
                  isAiSpeaking ? "scale-150 animate-pulse" : "scale-100"
                )} />
                <div className="absolute inset-0 rounded-full bg-[#5A5A40]/20 transition-transform duration-300" 
                     style={{ transform: isAiSpeaking ? 'scale(1.2)' : 'scale(1)' }} />
                <div className="absolute inset-0 rounded-full bg-[#5A5A40] flex items-center justify-center text-white shadow-xl">
                  <User className="w-12 h-12" />
                </div>
              </div>
              
              <h2 className="text-2xl font-serif text-[#5A5A40] mb-2">
                {isCustom ? '自訂角色' : scenarios.find(s => s.id === selectedScenarioId)?.role}
              </h2>
              <p className="text-gray-500 mb-8">
                {isAiSpeaking ? '正在說話...' : '聆聽中...'}
              </p>

              <div className="flex items-center justify-center gap-6">
                <button
                  onClick={() => setIsMuted(!isMuted)}
                  className={cn(
                    "w-16 h-16 rounded-full flex items-center justify-center transition-colors",
                    isMuted ? "bg-red-100 text-red-600" : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                  )}
                >
                  {isMuted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
                </button>
                
                <button
                  onClick={endPractice}
                  className="w-16 h-16 rounded-full bg-red-500 text-white flex items-center justify-center hover:bg-red-600 transition-colors shadow-lg shadow-red-500/30"
                  title="結束練習並查看評估"
                >
                  <Square className="w-6 h-6 fill-current" />
                </button>
              </div>
              
              <div className="mt-8 text-sm text-gray-500">
                提示：你可以隨時對話。當你準備好結束時，請點擊停止按鈕，系統將為你產生評估分析。
              </div>
            </div>

            {transcripts.length > 0 && (
              <div className="bg-white rounded-3xl p-6 shadow-sm border border-gray-100">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-sm font-bold text-gray-400 uppercase tracking-wider flex items-center gap-2">
                    <MessageSquare className="w-4 h-4" />
                    對話紀錄
                  </h3>
                  <button 
                    onClick={removeLastTurn}
                    className="flex items-center gap-1 text-xs font-medium text-amber-600 hover:text-amber-700 bg-amber-50 px-3 py-1.5 rounded-full transition-colors"
                    title="移除最後一個回合的對話"
                  >
                    <Undo className="w-3.2 h-3.2" />
                    移除最後一回合
                  </button>
                </div>
                <div className="space-y-4 max-h-[300px] overflow-y-auto pr-2">
                  {transcripts.map((t, i) => (
                    <div key={i} className={cn(
                      "flex gap-3 group relative",
                      t.role === 'ai' ? "flex-row" : "flex-row-reverse"
                    )}>
                      <div className={cn(
                        "w-8 h-8 rounded-full flex items-center justify-center shrink-0",
                        t.role === 'ai' ? "bg-[#5A5A40]/10" : "bg-blue-50"
                      )}>
                        {t.role === 'ai' ? <Bot className="w-4 h-4 text-[#5A5A40]" /> : <User className="w-4 h-4 text-blue-600" />}
                      </div>
                      <div className={cn(
                        "rounded-2xl px-4 py-3 text-sm max-w-[80%]",
                        t.role === 'ai' 
                          ? "bg-gray-50 text-gray-700 rounded-tl-none" 
                          : "bg-[#5A5A40] text-white rounded-tr-none"
                      )}>
                        {t.text}
                      </div>
                      <button 
                        onClick={() => removeTranscript(i)}
                        className="opacity-0 group-hover:opacity-100 absolute top-0 -translate-y-1/2 p-1.5 bg-white shadow-md border border-gray-100 rounded-full text-red-400 hover:text-red-600 hover:scale-110 transition-all z-10"
                        style={{ [t.role === 'ai' ? 'left' : 'right']: '100%' }}
                        title="刪除此段內容"
                      >
                        <Trash2 className="w-3.2 h-3.2" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {step === 'evaluation' && (
          <div className="max-w-3xl mx-auto animate-in fade-in slide-in-from-bottom-4 duration-500">
            <div className="bg-white rounded-3xl p-8 shadow-sm border border-gray-100 mb-8">
              <div className="flex items-center justify-between mb-8 pb-6 border-b border-gray-100">
                <h2 className="text-3xl font-serif text-[#5A5A40]">評估分析報告</h2>
                <button
                  onClick={() => setStep('select')}
                  className="flex items-center gap-2 text-sm font-medium text-gray-600 hover:text-gray-900 transition-colors bg-gray-50 px-4 py-2 rounded-full"
                >
                  <ArrowLeft className="w-4 h-4" />
                  返回首頁
                </button>
              </div>

              {isEvaluating ? (
                <div className="flex flex-col items-center justify-center py-12 text-gray-500">
                  <Loader2 className="w-10 h-10 animate-spin text-[#5A5A40] mb-4" />
                  <p className="text-lg">正在為您的對話進行專業分析...</p>
                </div>
              ) : (
                <div className="markdown-body">
                  <ReactMarkdown>{evaluationResult}</ReactMarkdown>
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
