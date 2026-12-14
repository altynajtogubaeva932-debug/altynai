import React, { useEffect, useRef, useState } from "react";
import { Loader2, Send, Volume2 } from "lucide-react";

export interface ChatTurn {
  id: string;
  role: "user" | "avatar";
  text: string;
  time: string;
  audioBase64?: string | null;
}

interface ConversationDeckProps {
  messages: ChatTurn[];
  isThinking: boolean;
  isReplayingId: string | null;
  onSendQuestion: (question: string) => void;
  onReplayAudio: (turn: ChatTurn) => void;
}

export const ConversationDeck: React.FC<ConversationDeckProps> = ({
  messages,
  isThinking,
  isReplayingId,
  onSendQuestion,
  onReplayAudio,
}) => {
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isThinking]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = draft.trim();
    if (!q || isThinking) return;
    setDraft("");
    onSendQuestion(q);
  };

  return (
    <aside
      id="transcript-panel"
      className="flex flex-col h-full min-h-[420px] lg:min-h-0 rounded-xl bg-[#131C26] border border-white/10 overflow-hidden"
    >
      {/* Header */}
      <div className="px-5 py-4 border-b border-white/8 flex items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-white">
            Сұхбат журналы
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Дауыспен немесе жазбаша сұрақ қойыңыз
          </p>
        </div>
        <span className="font-mono-tab text-xs text-slate-400">
          {messages.length} жазба
        </span>
      </div>

      {/* Transcript Stream */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-5 py-4 space-y-4 max-h-[420px] lg:max-h-[480px]"
      >
        {messages.length === 0 ? (
          <div className="py-10 px-2 text-center space-y-3">
            <blockquote className="font-serif-kaz italic text-base text-slate-200 leading-relaxed">
              «Өнер алды — қызыл тіл»
            </blockquote>
            <p className="text-sm text-slate-400 leading-relaxed max-w-xs mx-auto">
              Тікелей бейнеқоңырау шалып дауыстап сұраңыз немесе төменгі өріске
              сұрағыңызды жазып жіберіңіз.
            </p>
          </div>
        ) : (
          messages.map((turn) => {
            const isAvatar = turn.role === "avatar";
            return (
              <div
                key={turn.id}
                className={`flex flex-col gap-1.5 ${
                  isAvatar ? "items-start" : "items-end"
                }`}
              >
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  <span className={isAvatar ? "text-[#D4A843] font-medium" : "text-sky-400 font-medium"}>
                    {isAvatar ? "Сөзмерген" : "Сіз"}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tab">{turn.time}</span>
                </div>

                <div
                  className={`max-w-[92%] rounded-xl px-4 py-3 text-sm leading-relaxed ${
                    isAvatar
                      ? "bg-[#1A2634] text-slate-100 border border-white/8"
                      : "bg-sky-500/15 text-sky-50 border border-sky-400/25"
                  }`}
                >
                  <p className={isAvatar ? "font-serif-kaz text-[15px]" : ""}>
                    {turn.text}
                  </p>

                  {isAvatar && (
                    <div className="mt-2.5 pt-2 border-t border-white/8 flex items-center justify-end">
                      <button
                        type="button"
                        onClick={() => onReplayAudio(turn)}
                        disabled={isReplayingId === turn.id}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#D4A843] hover:text-[#E5BC5E] transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isReplayingId === turn.id ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Дыбысталуда</span>
                          </>
                        ) : (
                          <>
                            <Volume2 className="w-3.5 h-3.5" />
                            <span>Қайта тыңдау</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}

        {isThinking && (
          <div className="flex items-center gap-2.5 text-xs text-slate-300 py-2">
            <Loader2 className="w-4 h-4 animate-spin text-[#D4A843]" />
            <span>Сөзмерген жауап дайындауда...</span>
          </div>
        )}
      </div>

      {/* Input Form */}
      <form
        onSubmit={handleSubmit}
        className="p-4 border-t border-white/8 bg-[#0F1720]"
      >
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Сұрағыңызды жазыңыз..."
            aria-label="Сұрақ жазу өрісі"
            className="flex-1 min-h-[42px] px-3.5 py-2 rounded-lg bg-[#16202C] border border-white/10 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4A843]"
          />
          <button
            type="submit"
            disabled={!draft.trim() || isThinking}
            aria-label="Сұрақ жіберу"
            className="min-h-[42px] px-4 py-2 rounded-lg bg-[#D4A843] hover:bg-[#E0B85A] text-[#0B1117] text-sm font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Send className="w-4 h-4" />
            <span>Жіберу</span>
          </button>
        </div>
      </form>
    </aside>
  );
};
