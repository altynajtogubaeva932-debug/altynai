import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, BookOpen, MessageSquareQuote, Sparkles } from "lucide-react";
import {
  CallStatus,
  TalkingAvatarStage,
} from "./components/TalkingAvatarStage";
import { ChatTurn, ConversationDeck } from "./components/ConversationDeck";
import {
  AvatarAudioOutput,
  float32ToBase64Pcm16,
} from "./utils/audioEngine";

const AVATAR_IMAGE_PATH =
  "/assets/aistudio/____________________________________________93273717.png";

type PersonaTone = "sheshen" | "ustaz" | "innovator";

const TONE_OPTIONS: Array<{ id: PersonaTone; label: string }> = [
  { id: "sheshen", label: "Шешендік" },
  { id: "ustaz", label: "Ұстаздық" },
  { id: "innovator", label: "Инноватор" },
];

const VOICE_OPTIONS: Array<{ id: string; label: string }> = [
  { id: "Kore", label: "Қоңыр дауыс" },
  { id: "Zephyr", label: "Жібек үн" },
  { id: "Aoede", label: "Сыңғыр дауыс" },
  { id: "Leda", label: "Байсалды үн" },
];

const QUICK_TOPICS: Array<{ title: string; question: string }> = [
  {
    title: "Қазақ тілі және ЖИ",
    question:
      "Қазақ тілі мен жасанды интеллектті ұштастыру болашақта қандай мүмкіндіктер ашады?",
  },
  {
    title: "Шешендік өнер",
    question:
      "Қазақтың шешендік сөз өнері мен сөзмергендік қасиетінің бүгінгі маңызы қандай?",
  },
  {
    title: "Білім берудегі инновация",
    question:
      "Заманауи білім алуда жасанды интеллектті қалай сауатты әрі тиімді қолдануға болады?",
  },
  {
    title: "Абай даналығы",
    question:
      "Абай Құнанбайұлының «Толық адам» ілімі мен бүгінгі технология дәуірі қалай үндеседі?",
  },
];

function nowTimeStr(): string {
  const d = new Date();
  return `${d.getHours().toString().padStart(2, "0")}:${d
    .getMinutes()
    .toString()
    .padStart(2, "0")}`;
}

export default function App() {
  const [callStatus, setCallStatus] = useState<CallStatus>("idle");
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [isCamEnabled, setIsCamEnabled] = useState(false);
  const [isSpeakerMuted, setIsSpeakerMuted] = useState(false);
  const [callDuration, setCallDuration] = useState(0);
  const [liveCaption, setLiveCaption] = useState("");
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [tone, setTone] = useState<PersonaTone>("sheshen");
  const [voiceName, setVoiceName] = useState<string>("Kore");
  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [micLevel, setMicLevel] = useState(0);
  const [userVideoStream, setUserVideoStream] = useState<MediaStream | null>(
    null
  );
  const [isReplayingId, setIsReplayingId] = useState<string | null>(null);

  const audioOutputRef = useRef<AvatarAudioOutput | null>(null);
  if (!audioOutputRef.current) {
    audioOutputRef.current = new AvatarAudioOutput();
  }

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const videoIntervalRef = useRef<number | null>(null);
  const hiddenVideoRef = useRef<HTMLVideoElement | null>(null);
  const stopRingRef = useRef<(() => void) | null>(null);

  const isMicMutedRef = useRef(isMicMuted);
  isMicMutedRef.current = isMicMuted;

  const currentInputTranscriptRef = useRef("");
  const currentOutputTranscriptRef = useRef("");

  // Call duration timer
  useEffect(() => {
    if (callStatus !== "connected") {
      setCallDuration(0);
      return;
    }
    const id = window.setInterval(() => {
      setCallDuration((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [callStatus]);

  const stopCamera = useCallback(() => {
    if (videoIntervalRef.current !== null) {
      window.clearInterval(videoIntervalRef.current);
      videoIntervalRef.current = null;
    }
    if (camStreamRef.current) {
      camStreamRef.current.getTracks().forEach((t) => t.stop());
      camStreamRef.current = null;
    }
    setUserVideoStream(null);
    setIsCamEnabled(false);
  }, []);

  const cleanupLiveCall = useCallback(() => {
    stopRingRef.current?.();
    stopRingRef.current = null;

    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }
    if (inputAudioCtxRef.current && inputAudioCtxRef.current.state !== "closed") {
      void inputAudioCtxRef.current.close();
      inputAudioCtxRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    audioOutputRef.current?.stopAll();
    setIsSpeaking(false);
    setMicLevel(0);
    stopCamera();
  }, [stopCamera]);

  useEffect(() => {
    return () => {
      cleanupLiveCall();
      audioOutputRef.current?.dispose();
    };
  }, [cleanupLiveCall]);

  const flushTranscriptTurn = useCallback(
    (role: "user" | "avatar", text: string) => {
      const cleaned = text.trim();
      if (!cleaned) return;
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role,
          text: cleaned,
          time: nowTimeStr(),
        },
      ]);
    },
    []
  );

  const startLiveCall = useCallback(async () => {
    setErrorBanner(null);
    setCallStatus("connecting");
    setLiveCaption("");
    currentInputTranscriptRef.current = "";
    currentOutputTranscriptRef.current = "";

    const audioOut = audioOutputRef.current!;
    audioOut.ensureContext();
    stopRingRef.current = audioOut.playDialTone();

    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      micStreamRef.current = micStream;

      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${proto}//${location.host}/live?voice=${encodeURIComponent(
        voiceName
      )}&tone=${encodeURIComponent(tone)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        // Setup 16kHz mic audio capture
        const inputCtx = new AudioContext({ sampleRate: 16000 });
        inputAudioCtxRef.current = inputCtx;
        const source = inputCtx.createMediaStreamSource(micStream);
        const processor = inputCtx.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;

        // Avoid mic loopback echo by connecting processor through zero-gain node
        const silentGain = inputCtx.createGain();
        silentGain.gain.value = 0;

        processor.onaudioprocess = (event) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          if (isMicMutedRef.current) {
            setMicLevel(0);
            return;
          }
          const samples = event.inputBuffer.getChannelData(0);
          let sum = 0;
          for (let i = 0; i < samples.length; i += 8) {
            sum += samples[i] * samples[i];
          }
          const rms = Math.sqrt(sum / (samples.length / 8));
          setMicLevel(Math.min(1, rms * 5));

          const base64 = float32ToBase64Pcm16(samples);
          ws.send(JSON.stringify({ audio: base64 }));
        };

        source.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(inputCtx.destination);
      };

      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data) as {
          ready?: boolean;
          audio?: string;
          inputTranscript?: string;
          outputTranscript?: string;
          turnComplete?: boolean;
          interrupted?: boolean;
          error?: string;
          closed?: boolean;
        };

        if (msg.ready) {
          stopRingRef.current?.();
          stopRingRef.current = null;
          setCallStatus("connected");
        }

        if (msg.error) {
          stopRingRef.current?.();
          stopRingRef.current = null;
          setErrorBanner(msg.error);
          setCallStatus("error");
          cleanupLiveCall();
          return;
        }

        if (msg.interrupted) {
          audioOut.stopAll();
          setIsSpeaking(false);
          if (currentOutputTranscriptRef.current.trim()) {
            flushTranscriptTurn("avatar", currentOutputTranscriptRef.current);
            currentOutputTranscriptRef.current = "";
          }
        }

        if (msg.inputTranscript) {
          currentInputTranscriptRef.current += msg.inputTranscript;
        }

        if (msg.outputTranscript) {
          if (currentInputTranscriptRef.current.trim()) {
            flushTranscriptTurn("user", currentInputTranscriptRef.current);
            currentInputTranscriptRef.current = "";
          }
          currentOutputTranscriptRef.current += msg.outputTranscript;
          setLiveCaption(currentOutputTranscriptRef.current.trim());
        }

        if (msg.audio) {
          setIsSpeaking(true);
          audioOut.queuePcm24kChunk(msg.audio, () => {
            if (!audioOut.isPlaying()) {
              setIsSpeaking(false);
            }
          });
        }

        if (msg.turnComplete) {
          if (currentInputTranscriptRef.current.trim()) {
            flushTranscriptTurn("user", currentInputTranscriptRef.current);
            currentInputTranscriptRef.current = "";
          }
          if (currentOutputTranscriptRef.current.trim()) {
            flushTranscriptTurn("avatar", currentOutputTranscriptRef.current);
            currentOutputTranscriptRef.current = "";
          }
        }

        if (msg.closed) {
          setCallStatus("idle");
          cleanupLiveCall();
        }
      };

      ws.onerror = () => {
        stopRingRef.current?.();
        stopRingRef.current = null;
        setErrorBanner(
          "Бейнеқоңырау байланысында ақау орын алды. Қайта қосылып көріңіз немесе төменде жазбаша сұрақ қойыңыз."
        );
        setCallStatus("error");
        cleanupLiveCall();
      };

      ws.onclose = () => {
        stopRingRef.current?.();
        stopRingRef.current = null;
        setCallStatus((prev) => (prev === "error" ? "error" : "idle"));
        cleanupLiveCall();
      };
    } catch (err) {
      stopRingRef.current?.();
      stopRingRef.current = null;
      const msg =
        err instanceof Error
          ? err.message
          : "Микрофонға рұқсат берілмеді немесе құрылғы табылмады.";
      setErrorBanner(
        `Микрофон іске қосылмады (${msg}). Жазбаша сұрақ қою арқылы да сөйлесе аласыз.`
      );
      setCallStatus("idle");
      cleanupLiveCall();
    }
  }, [cleanupLiveCall, flushTranscriptTurn, tone, voiceName]);

  const handleToggleCall = useCallback(() => {
    if (callStatus === "connected" || callStatus === "connecting") {
      cleanupLiveCall();
      setCallStatus("idle");
    } else {
      void startLiveCall();
    }
  }, [callStatus, cleanupLiveCall, startLiveCall]);

  const handleToggleCam = useCallback(async () => {
    if (isCamEnabled) {
      stopCamera();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 360, facingMode: "user" },
      });
      camStreamRef.current = stream;
      setUserVideoStream(stream);
      setIsCamEnabled(true);

      // Prepare offscreen video + canvas for 1 FPS frames sent to Gemini Live
      const vid = document.createElement("video");
      vid.srcObject = stream;
      vid.muted = true;
      vid.playsInline = true;
      await vid.play();
      hiddenVideoRef.current = vid;

      const capCanvas = document.createElement("canvas");
      capCanvas.width = 320;
      capCanvas.height = 180;
      const ctx = capCanvas.getContext("2d");

      videoIntervalRef.current = window.setInterval(() => {
        if (
          wsRef.current?.readyState === WebSocket.OPEN &&
          ctx &&
          hiddenVideoRef.current &&
          hiddenVideoRef.current.readyState >= 2
        ) {
          ctx.drawImage(hiddenVideoRef.current, 0, 0, 320, 180);
          const dataUrl = capCanvas.toDataURL("image/jpeg", 0.65);
          const base64 = dataUrl.split(",")[1];
          if (base64) {
            wsRef.current.send(JSON.stringify({ video: base64 }));
          }
        }
      }, 1200);
    } catch {
      setErrorBanner("Камераға қол жеткізу мүмкін болмады. Дыбыстық қоңырау жалғаса береді.");
    }
  }, [isCamEnabled, stopCamera]);

  const handleToggleSpeaker = useCallback(() => {
    const next = !isSpeakerMuted;
    setIsSpeakerMuted(next);
    audioOutputRef.current?.setMuted(next);
  }, [isSpeakerMuted]);

  const handleToneChange = useCallback(
    (nextTone: PersonaTone) => {
      setTone(nextTone);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ tone: nextTone }));
      }
    },
    []
  );

  // Send a question (routes via active Live call OR via /api/ask + TTS)
  const handleSendQuestion = useCallback(
    async (question: string) => {
      setErrorBanner(null);

      // If live call is active, send text directly into the live conversation
      if (callStatus === "connected" && wsRef.current?.readyState === WebSocket.OPEN) {
        flushTranscriptTurn("user", question);
        wsRef.current.send(JSON.stringify({ text: question }));
        return;
      }

      // Otherwise use /api/ask (Gemini text + Gemini TTS) so avatar talks right away
      const userTurn: ChatTurn = {
        id: `${Date.now()}-u`,
        role: "user",
        text: question,
        time: nowTimeStr(),
      };
      setMessages((prev) => [...prev, userTurn]);
      setIsThinking(true);

      const audioOut = audioOutputRef.current!;
      audioOut.ensureContext();

      try {
        const res = await fetch("/api/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            question,
            history: messages.slice(-6).map((m) => ({
              role: m.role,
              text: m.text,
            })),
            voiceName,
            tone,
          }),
        });

        const data = (await res.json()) as {
          answer?: string;
          audioBase64?: string | null;
          ttsWarning?: string | null;
          error?: string;
        };

        if (!res.ok) {
          throw new Error(data.error || "Сервер жауап бере алмады.");
        }

        const answerText = data.answer ?? "";
        const avatarTurn: ChatTurn = {
          id: `${Date.now()}-a`,
          role: "avatar",
          text: answerText,
          time: nowTimeStr(),
          audioBase64: data.audioBase64 ?? null,
        };

        setMessages((prev) => [...prev, avatarTurn]);
        setLiveCaption(answerText);

        if (data.audioBase64) {
          setIsSpeaking(true);
          await audioOut.playWavBase64(data.audioBase64, () => {
            setIsSpeaking(false);
          });
        } else if (data.ttsWarning) {
          setErrorBanner(`Дыбыстау ескертуі: ${data.ttsWarning}`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Қате орын алды.";
        setErrorBanner(msg);
      } finally {
        setIsThinking(false);
      }
    },
    [callStatus, flushTranscriptTurn, messages, tone, voiceName]
  );

  const handleReplayAudio = useCallback(
    async (turn: ChatTurn) => {
      const audioOut = audioOutputRef.current!;
      audioOut.ensureContext();
      setIsReplayingId(turn.id);
      setLiveCaption(turn.text);

      try {
        let base64 = turn.audioBase64;
        if (!base64) {
          const res = await fetch("/api/tts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: turn.text, voiceName }),
          });
          const data = (await res.json()) as {
            audioBase64?: string;
            error?: string;
          };
          if (!res.ok || !data.audioBase64) {
            throw new Error(data.error || "Дыбысты ойнату мүмкін болмады.");
          }
          base64 = data.audioBase64;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === turn.id ? { ...m, audioBase64: base64 } : m
            )
          );
        }

        setIsSpeaking(true);
        await audioOut.playWavBase64(base64, () => {
          setIsSpeaking(false);
          setIsReplayingId(null);
        });
      } catch (err) {
        setIsReplayingId(null);
        setIsSpeaking(false);
        setErrorBanner(
          err instanceof Error ? err.message : "Дыбысты ойнату сәтсіз аяқталды."
        );
      }
    },
    [voiceName]
  );

  return (
    <div className="min-h-screen bg-[#0B1117] text-[#F1F5F9] flex flex-col">
      {/* Three-Zone Top Bar */}
      <header className="border-b border-white/8 bg-[#0B1117]/95 backdrop-blur-sm sticky top-0 z-30">
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
          <a
            href="#call-stage"
            className="text-xl font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            Сөзмерген
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-300">
            <a
              href="#call-stage"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Бейнебайланыс
            </a>
            <a
              href="#persona-controls"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Сөйлеу мәнері
            </a>
            <a
              href="#quick-topics"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Сұрақ үлгілері
            </a>
            <a
              href="#transcript-panel"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Сұхбат журналы
            </a>
          </nav>

          <button
            type="button"
            onClick={handleToggleCall}
            className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              callStatus === "connected" || callStatus === "connecting"
                ? "bg-rose-600 hover:bg-rose-500 text-white"
                : "bg-[#D4A843] hover:bg-[#E0B85A] text-[#0B1117]"
            }`}
          >
            {callStatus === "connected" || callStatus === "connecting"
              ? "Қоңырауды аяқтау"
              : "Қоңырау шалу"}
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-[1400px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-8">
        {/* Error Notice */}
        {errorBanner && (
          <div
            role="alert"
            className="flex items-start justify-between gap-4 px-4 py-3 rounded-xl bg-rose-950/60 border border-rose-500/35 text-rose-100 text-sm"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{errorBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="text-xs font-medium text-rose-300 hover:text-white shrink-0 cursor-pointer"
            >
              Жабу
            </button>
          </div>
        )}

        {/* Primary Two-Zone Interactive Video Call Stage */}
        <section
          id="call-stage"
          className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch"
        >
          {/* Left Stage: Video Avatar + Controls */}
          <div className="lg:col-span-8 flex flex-col gap-5">
            <TalkingAvatarStage
              avatarSrc={AVATAR_IMAGE_PATH}
              callStatus={callStatus}
              isSpeaking={isSpeaking}
              isThinking={isThinking}
              isMicMuted={isMicMuted}
              isCamEnabled={isCamEnabled}
              isSpeakerMuted={isSpeakerMuted}
              callDurationSeconds={callDuration}
              liveCaption={liveCaption}
              userVideoStream={userVideoStream}
              audioOutput={audioOutputRef.current}
              micLevel={micLevel}
              onToggleCall={handleToggleCall}
              onToggleMic={() => setIsMicMuted((m) => !m)}
              onToggleCam={handleToggleCam}
              onToggleSpeaker={handleToggleSpeaker}
            />

            {/* Tone & Voice Calibration Bar */}
            <div
              id="persona-controls"
              className="rounded-xl bg-[#131C26] border border-white/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-slate-400">
                  Сөзмерген сөйлеу мәнері
                </span>
                <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#0B1117] border border-white/8">
                  {TONE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleToneChange(opt.id)}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        tone === opt.id
                          ? "bg-[#D4A843] text-[#0B1117]"
                          : "text-slate-300 hover:text-white"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="voice-select"
                  className="text-xs font-medium text-slate-400"
                >
                  Дауыс тембрі
                </label>
                <select
                  id="voice-select"
                  value={voiceName}
                  onChange={(e) => setVoiceName(e.target.value)}
                  disabled={callStatus === "connected"}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#0B1117] border border-white/10 text-xs sm:text-sm text-white focus:outline-none focus:border-[#D4A843] disabled:opacity-50"
                >
                  {VOICE_OPTIONS.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Right Deck: Q&A Transcript & Quick Ask */}
          <div className="lg:col-span-4">
            <ConversationDeck
              messages={messages}
              isThinking={isThinking}
              isReplayingId={isReplayingId}
              onSendQuestion={handleSendQuestion}
              onReplayAudio={handleReplayAudio}
            />
          </div>
        </section>

        {/* Quick-Ask Starters */}
        <section id="quick-topics" className="space-y-4 pt-2">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 border-b border-white/8 pb-3">
            <div>
              <h2 className="text-lg font-semibold text-white">
                Дайын сұрақтардан бастаңыз
              </h2>
              <p className="text-sm text-slate-400 mt-0.5">
                Кез келген тақырыпты таңдасаңыз, Сөзмерген бірден дауыстап жауап
                береді
              </p>
            </div>
            <span className="text-xs text-slate-400">
              Қоңырау барысында да, жазбаша да жұмыс істейді
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {QUICK_TOPICS.map((topic, idx) => (
              <button
                key={topic.title}
                type="button"
                disabled={isThinking}
                onClick={() => handleSendQuestion(topic.question)}
                className="group text-left p-5 rounded-xl bg-[#131C26] border border-white/8 hover:border-[#D4A843]/50 hover:bg-[#17222E] transition-colors flex flex-col justify-between gap-4 cursor-pointer disabled:opacity-50"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>0{idx + 1} · {topic.title}</span>
                    {idx === 0 ? (
                      <Sparkles className="w-3.5 h-3.5 text-[#D4A843]" />
                    ) : idx === 1 ? (
                      <MessageSquareQuote className="w-3.5 h-3.5 text-[#D4A843]" />
                    ) : (
                      <BookOpen className="w-3.5 h-3.5 text-[#D4A843]" />
                    )}
                  </div>
                  <p className="font-serif-kaz text-sm text-slate-100 leading-relaxed">
                    {topic.question}
                  </p>
                </div>

                <span className="text-xs font-medium text-[#D4A843] group-hover:underline">
                  Сұрақты қою
                </span>
              </button>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t border-white/8 py-5 px-4 sm:px-6 lg:px-8 text-xs text-slate-500">
        <div className="max-w-[1400px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>Сөзмерген — Жасанды интеллект пен қазақ тіліндегі бейнесұхбат</span>
          <span>Бейнеқоңырау · Дауыстық сұрақ-жауап</span>
        </div>
      </footer>
    </div>
  );
}
