import "dotenv/config";
import express from "express";
import { createServer } from "http";
import path from "path";
import { fileURLToPath } from "url";
import { WebSocketServer, WebSocket } from "ws";
import {
  GoogleGenAI,
  LiveServerMessage,
  Modality,
  ThinkingLevel,
} from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

// Shared server-side Gemini clients
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

export type PersonaTone = "sheshen" | "ustaz" | "innovator";

function buildSystemInstruction(tone: PersonaTone = "sheshen"): string {
  const toneNuance: Record<PersonaTone, string> = {
    sheshen:
      "Сен нағыз сөзмерген, шешендік өнердің майталманысың. Жауаптарың бейнелі, мақал-мәтел мен ғибратты ойға бай, әрі нақты және тапқыр болсын.",
    ustaz:
      "Сен мейірімді де білікті ұстазсың. Күрделі ұғымдарды қарапайым, түсінікті, жүйелі мысалдармен жеткізесің.",
    innovator:
      "Сен заманауи технология мен жасанды интеллект саласының білімпаз сарапшысысың. Қазақ тілі мен білім берудегі инновацияларды шабытпен түсіндіресің.",
  };

  return [
    "Сенің атың — Сөзмерген (Айдана есімді қазақша білім мен жасанды интеллект бейнеаватары).",
    "Сен бейнеқоңырау арқылы сөйлесіп отырсың, сондықтан тірі сұхбаттасушы ретінде жылы, сенімді, табиғи үнмен жауап бер.",
    toneNuance[tone] ?? toneNuance.sheshen,
    "Негізгі тілің — таза, көркем қазақ тілі. Егер сұхбаттасушы орысша немесе ағылшынша сұрақ қойса, сол тілде де сауатты жауап бере аласың, бірақ әдепкі қалпың — қазақ тілі.",
    "Бейнеқоңырау форматына сай жауаптарыңды тым созбай, 2-4 мазмұнды сөйлеммен, әсерлі әрі түсінікті етіп айт (қажет болса ғана толығырақ тарқат).",
    "Алғаш қосылғанда қысқа әрі жылы амандасып, сұрақ қоюға шақыр.",
  ].join("\n");
}

function getVoiceName(voice?: string): string {
  const allowed = new Set(["Kore", "Zephyr", "Aoede", "Leda", "Puck"]);
  return voice && allowed.has(voice) ? voice : "Kore";
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return "Белгісіз сервер қатесі орын алды.";
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "10mb" }));

  // Health check
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, hasKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  // Quick Ask endpoint: generates eloquent text + spoken WAV audio
  app.post("/api/ask", async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error:
            "GEMINI_API_KEY табылмады. Settings > Secrets бөлімінен API кілтін тексеріңіз.",
        });
      }

      const {
        question,
        history = [],
        voiceName = "Kore",
        tone = "sheshen",
      } = req.body as {
        question?: string;
        history?: Array<{ role: "user" | "avatar"; text: string }>;
        voiceName?: string;
        tone?: PersonaTone;
      };

      if (!question || !question.trim()) {
        return res.status(400).json({ error: "Сұрақ мәтіні бос болмауы тиіс." });
      }

      const contents = [
        ...history.slice(-8).map((item) => ({
          role: item.role === "user" ? ("user" as const) : ("model" as const),
          parts: [{ text: item.text }],
        })),
        {
          role: "user" as const,
          parts: [{ text: question.trim() }],
        },
      ];

      const textResponse = await ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents,
        config: {
          systemInstruction: buildSystemInstruction(tone),
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });

      const answer =
        textResponse.text?.trim() ||
        "Кешіріңіз, сөз легі үзіліп қалды. Қайта сұрап көріңізші.";

      // Synthesize speech via Gemini TTS
      let audioBase64: string | null = null;
      let ttsWarning: string | null = null;

      try {
        const ttsResponse = await ttsAi.models.generateContent({
          model: "gemini-3.8-flash-lite-tts",
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: answer,
                  speechMetadata: {
                    style:
                      tone === "sheshen"
                        ? "Eloquent, warm, poised Kazakh orator and educator"
                        : tone === "ustaz"
                          ? "Warm, clear, encouraging mentor"
                          : "Confident, articulate modern tech educator",
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: getVoiceName(voiceName) },
              },
            },
          },
        });

        audioBase64 =
          ttsResponse.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data ??
          null;
      } catch (ttsErr) {
        console.error("TTS generation error:", ttsErr);
        ttsWarning = extractErrorMessage(ttsErr);
      }

      return res.json({
        answer,
        audioBase64,
        audioMimeType: audioBase64 ? "audio/wav" : null,
        ttsWarning,
      });
    } catch (err) {
      console.error("/api/ask error:", err);
      return res.status(500).json({ error: extractErrorMessage(err) });
    }
  });

  // Separate TTS endpoint for replaying any message
  app.post("/api/tts", async (req, res) => {
    try {
      const { text, voiceName = "Kore" } = req.body as {
        text?: string;
        voiceName?: string;
      };
      if (!text || !text.trim()) {
        return res.status(400).json({ error: "Мәтін бос болмауы тиіс." });
      }

      const ttsResponse = await ttsAi.models.generateContent({
        model: "gemini-3.8-flash-lite-tts",
        contents: [
          {
            role: "user",
            parts: [
              {
                text: text.trim(),
                speechMetadata: {
                  style: "Eloquent, warm, poised Kazakh speaker",
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: getVoiceName(voiceName) },
            },
          },
        },
      });

      const audioBase64 =
        ttsResponse.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data ??
        null;

      if (!audioBase64) {
        return res
          .status(502)
          .json({ error: "Дыбыс генерациясы нәтиже қайтармады." });
      }

      return res.json({ audioBase64, audioMimeType: "audio/wav" });
    } catch (err) {
      console.error("/api/tts error:", err);
      return res.status(500).json({ error: extractErrorMessage(err) });
    }
  });

  const httpServer = createServer(app);

  // WebSocket server for Gemini Live API (/live)
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (request, socket, head) => {
    const reqUrl = new URL(request.url ?? "/", `http://${request.headers.host}`);
    if (reqUrl.pathname === "/live") {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  wss.on("connection", async (clientWs: WebSocket, request) => {
    const reqUrl = new URL(request.url ?? "/", `http://${request.headers.host}`);
    const voiceName = getVoiceName(reqUrl.searchParams.get("voice") ?? undefined);
    const toneParam = (reqUrl.searchParams.get("tone") ?? "sheshen") as PersonaTone;

    if (!process.env.GEMINI_API_KEY) {
      clientWs.send(
        JSON.stringify({
          error:
            "GEMINI_API_KEY табылмады. Settings > Secrets бөлімінен API кілтін тексеріңіз.",
        })
      );
      clientWs.close();
      return;
    }

    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null =
      null;
    let isClosed = false;

    const safeSend = (payload: unknown) => {
      if (!isClosed && clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    try {
      liveSession = await liveAi.live.connect({
        model: "gemini-4-live",
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction: buildSystemInstruction(toneParam),
        },
        callbacks: {
          onopen: () => {
            safeSend({ ready: true });
          },
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (!content) return;

            if (content.interrupted) {
              safeSend({ interrupted: true });
            }

            if (content.inputTranscription?.text) {
              safeSend({ inputTranscript: content.inputTranscription.text });
            }

            if (content.outputTranscription?.text) {
              safeSend({ outputTranscript: content.outputTranscription.text });
            }

            for (const part of content.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                safeSend({ audio: part.inlineData.data });
              }
            }

            if (content.turnComplete) {
              safeSend({ turnComplete: true });
            }
          },
          onerror: (err: unknown) => {
            console.error("Gemini Live error:", err);
            safeSend({ error: extractErrorMessage(err) });
          },
          onclose: () => {
            safeSend({ closed: true });
          },
        },
      });

      // Greet the caller naturally once connected
      liveSession.sendRealtimeInput({
        text: "Қоңырау қосылды. Сәлемдесіп, өзіңді Сөзмерген аватары ретінде бір ауыз жылы сөзбен таныстыр да, сұрақ қоюды ұсын.",
      });
    } catch (err) {
      console.error("Failed to connect Gemini Live:", err);
      safeSend({ error: extractErrorMessage(err) });
      clientWs.close();
      return;
    }

    clientWs.on("message", (raw) => {
      if (!liveSession || isClosed) return;
      try {
        const msg = JSON.parse(raw.toString()) as {
          audio?: string;
          video?: string;
          text?: string;
          tone?: PersonaTone;
        };

        if (msg.audio) {
          liveSession.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: "audio/pcm;rate=16000" },
          });
        }

        if (msg.video) {
          liveSession.sendRealtimeInput({
            video: { data: msg.video, mimeType: "image/jpeg" },
          });
        }

        if (msg.text) {
          liveSession.sendRealtimeInput({ text: msg.text });
        }

        if (msg.tone) {
          liveSession.sendContextUpdate({
            systemInstruction: buildSystemInstruction(msg.tone),
          });
        }
      } catch (err) {
        console.error("WS client message error:", err);
      }
    });

    clientWs.on("close", () => {
      isClosed = true;
      try {
        liveSession?.close();
      } catch {
        // ignore close errors
      }
      liveSession = null;
    });
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("/{*path}", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
