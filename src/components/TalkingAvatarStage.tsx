import React, { useEffect, useRef, useState } from "react";
import {
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
} from "lucide-react";
import { AvatarAudioOutput } from "../utils/audioEngine";

export type CallStatus = "idle" | "connecting" | "connected" | "error";

interface TalkingAvatarStageProps {
  avatarSrc: string;
  callStatus: CallStatus;
  isSpeaking: boolean;
  isThinking: boolean;
  isMicMuted: boolean;
  isCamEnabled: boolean;
  isSpeakerMuted: boolean;
  callDurationSeconds: number;
  liveCaption: string;
  userVideoStream: MediaStream | null;
  audioOutput: AvatarAudioOutput;
  micLevel: number;
  onToggleCall: () => void;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onToggleSpeaker: () => void;
}

const VERTEX_SHADER = `
  attribute vec2 a_pos;
  attribute vec2 a_uv;
  varying vec2 v_uv;
  void main() {
    gl_Position = vec4(a_pos, 0.0, 1.0);
    v_uv = a_uv;
  }
`;

// Image dimensions: 1672 x 941
// Measured facial landmarks (top-down UV):
// Left eye: (0.4958, 0.227), Right eye: (0.5514, 0.236), Mouth: (0.5250, 0.345)
const FRAGMENT_SHADER = `
  precision mediump float;
  uniform sampler2D u_tex;
  uniform float u_time;
  uniform float u_mouthOpen;
  uniform float u_mouthWide;
  uniform float u_blink;
  uniform float u_audioLevel;
  uniform vec2 u_res;
  uniform float u_texAspect;
  varying vec2 v_uv;

  vec2 coverUv(vec2 uv, vec2 res, float texAspect) {
    float viewAspect = res.x / max(res.y, 1.0);
    vec2 centered = uv - 0.5;
    if (viewAspect > texAspect) {
      centered.y *= texAspect / viewAspect;
    } else {
      centered.x *= viewAspect / texAspect;
    }
    return centered + 0.5;
  }

  float ellipseMask(vec2 p, vec2 center, vec2 radii, float angle) {
    vec2 d = p - center;
    float c = cos(angle);
    float s = sin(angle);
    vec2 r = vec2(c * d.x + s * d.y, -s * d.x + c * d.y);
    return length(r / radii);
  }

  void main() {
    vec2 uv = coverUv(v_uv, u_res, u_texAspect);

    // Subtle organic breathing and speaking cadence head motion
    float headMask = 1.0 - smoothstep(0.18, 0.42, length((uv - vec2(0.525, 0.31)) * vec2(1.15, 0.82)));
    float idleBreath = sin(u_time * 1.45) * 0.0014;
    float speakNod = sin(u_time * 5.6) * 0.0030 * u_audioLevel;
    float speakSway = cos(u_time * 2.8) * 0.0022 * u_audioLevel;

    uv += vec2(speakSway, idleBreath + speakNod) * headMask;

    // Gentle blinking around measured eye coordinates
    vec2 eyeL = vec2(0.4958, 0.227);
    vec2 eyeR = vec2(0.5514, 0.236);
    float dEyeL = ellipseMask(uv, eyeL, vec2(0.016, 0.010), 0.06);
    float dEyeR = ellipseMask(uv, eyeR, vec2(0.016, 0.010), 0.06);

    float blinkShade = 1.0;
    if (u_blink > 0.01) {
      float mL = 1.0 - smoothstep(0.45, 1.0, dEyeL);
      float mR = 1.0 - smoothstep(0.45, 1.0, dEyeR);
      float mEye = max(mL, mR);
      if (mEye > 0.001) {
        float targetY = mL > mR ? eyeL.y : eyeR.y;
        uv.y = mix(uv.y, targetY - 0.003, mEye * u_blink * 0.82);
        blinkShade = 1.0 - (mEye * u_blink * 0.16);
      }
    }

    // Real-time lip-sync jaw & mouth aperture deformation
    vec2 mouthCenter = vec2(0.5250, 0.3455);
    float angle = 0.07;
    vec2 dM = uv - mouthCenter;
    float c = cos(angle);
    float s = sin(angle);
    vec2 mLocal = vec2(c * dM.x + s * dM.y, -s * dM.x + c * dM.y);

    // Jaw region (lower lips + chin) drops gently with u_mouthOpen
    float jawRegion = 1.0 - smoothstep(0.0, 1.0, length(mLocal / vec2(0.055, 0.058)));
    float lowerHalf = smoothstep(-0.003, 0.014, mLocal.y);
    float upperLift = smoothstep(0.004, -0.012, mLocal.y);

    float openAmt = clamp(u_mouthOpen, 0.0, 1.0);
    float wideAmt = clamp(u_mouthWide, 0.0, 1.0);

    // Displace texture coordinates vertically around mouth seam
    vec2 sampleUv = uv;
    sampleUv.y -= jawRegion * lowerHalf * openAmt * 0.0125;
    sampleUv.y += jawRegion * upperLift * openAmt * 0.0035;
    sampleUv.x -= sign(mLocal.x) * jawRegion * wideAmt * 0.0022 * (1.0 - abs(mLocal.y) * 18.0);

    vec4 texColor = texture2D(u_tex, clamp(sampleUv, 0.001, 0.999));
    texColor.rgb *= blinkShade;

    // Inner oral cavity blending when lips open
    if (openAmt > 0.04) {
      float cavityRx = 0.0145 + wideAmt * 0.003;
      float cavityRy = 0.002 + openAmt * 0.0085;
      vec2 cavityCenter = vec2(0.0, openAmt * 0.0038);
      float cavDist = length((mLocal - cavityCenter) / vec2(cavityRx, cavityRy));
      float cavMask = (1.0 - smoothstep(0.55, 1.0, cavDist)) * smoothstep(0.04, 0.25, openAmt);

      // Natural warm oral shadow + subtle upper teeth glint
      float teethMask = smoothstep(-0.004, -0.001, mLocal.y - cavityCenter.y) *
                        (1.0 - smoothstep(0.0005, 0.004, mLocal.y - cavityCenter.y)) *
                        (1.0 - smoothstep(0.4, 0.85, abs(mLocal.x) / cavityRx));
      vec3 cavityColor = mix(vec3(0.11, 0.045, 0.045), vec3(0.86, 0.82, 0.78), teethMask * 0.55 * openAmt);
      texColor.rgb = mix(texColor.rgb, cavityColor, cavMask * 0.88);
    }

    // Subtle holographic AI aura shimmer on the left hand hologram when speaking
    float holoDist = length((uv - vec2(0.20, 0.50)) / vec2(0.16, 0.26));
    float holoMask = 1.0 - smoothstep(0.4, 1.0, holoDist);
    float holoBoost = 1.0 + holoMask * (0.04 * sin(u_time * 3.0) + 0.16 * u_audioLevel);
    texColor.rgb *= holoBoost;

    gl_FragColor = texColor;
  }
`;

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60)
    .toString()
    .padStart(2, "0");
  const s = (sec % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

export const TalkingAvatarStage: React.FC<TalkingAvatarStageProps> = ({
  avatarSrc,
  callStatus,
  isSpeaking,
  isThinking,
  isMicMuted,
  isCamEnabled,
  isSpeakerMuted,
  callDurationSeconds,
  liveCaption,
  userVideoStream,
  audioOutput,
  micLevel,
  onToggleCall,
  onToggleMic,
  onToggleCam,
  onToggleSpeaker,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const selfVideoRef = useRef<HTMLVideoElement | null>(null);
  const [webglReady, setWebglReady] = useState(false);
  const [bars, setBars] = useState<number[]>([0, 0, 0, 0, 0, 0, 0, 0]);

  const speakingRef = useRef(isSpeaking);
  speakingRef.current = isSpeaking;

  useEffect(() => {
    if (selfVideoRef.current) {
      selfVideoRef.current.srcObject = isCamEnabled ? userVideoStream : null;
    }
  }, [isCamEnabled, userVideoStream]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const gl = canvas.getContext("webgl", { alpha: false, antialias: true });
    if (!gl) return;

    const compileShader = (type: number, source: string) => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, source);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compileShader(gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) return;

    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;

    gl.useProgram(program);

    const quad = new Float32Array([
      -1, -1, 0, 1,
       1, -1, 1, 1,
      -1,  1, 0, 0,
       1,  1, 1, 0,
    ]);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

    const aPos = gl.getAttribLocation(program, "a_pos");
    const aUv = gl.getAttribLocation(program, "a_uv");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 16, 8);

    const uTex = gl.getUniformLocation(program, "u_tex");
    const uTime = gl.getUniformLocation(program, "u_time");
    const uMouthOpen = gl.getUniformLocation(program, "u_mouthOpen");
    const uMouthWide = gl.getUniformLocation(program, "u_mouthWide");
    const uBlink = gl.getUniformLocation(program, "u_blink");
    const uAudioLevel = gl.getUniformLocation(program, "u_audioLevel");
    const uRes = gl.getUniformLocation(program, "u_res");
    const uTexAspect = gl.getUniformLocation(program, "u_texAspect");

    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    let texAspect = 1672 / 941;
    let imageLoaded = false;

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      texAspect = img.naturalWidth / Math.max(1, img.naturalHeight);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      imageLoaded = true;
      setWebglReady(true);
    };
    img.src = avatarSrc;

    let rafId = 0;
    let smoothMouth = 0;
    let smoothWide = 0;
    let smoothAudio = 0;
    let nextBlinkAt = 2.6;
    let lastBarUpdate = 0;
    const startTime = performance.now();

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const render = (now: number) => {
      rafId = requestAnimationFrame(render);
      if (!imageLoaded) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const displayW = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      const displayH = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      if (canvas.width !== displayW || canvas.height !== displayH) {
        canvas.width = displayW;
        canvas.height = displayH;
      }
      gl.viewport(0, 0, displayW, displayH);

      const t = (now - startTime) / 1000;
      const metrics = audioOutput.sampleMetrics();

      // Combine real analyser output with smooth syllable cadence when audio plays
      const activeSpeech = metrics.rms > 0.015 || metrics.speechBand > 0.02 || speakingRef.current;
      const rawEnergy = activeSpeech
        ? Math.max(metrics.rms, metrics.speechBand * 0.85)
        : 0;

      const syllablePulse = activeSpeech
        ? 0.55 + 0.45 * Math.sin(t * 14.5 + Math.sin(t * 4.2) * 1.4)
        : 0;
      const targetMouth = prefersReducedMotion
        ? 0
        : Math.min(1, rawEnergy * 1.35 * (0.4 + 0.6 * syllablePulse));
      const targetWide = prefersReducedMotion
        ? 0
        : Math.min(1, metrics.speechBand * 0.9);

      smoothMouth += (targetMouth - smoothMouth) * 0.34;
      smoothWide += (targetWide - smoothWide) * 0.25;
      smoothAudio += (rawEnergy - smoothAudio) * 0.22;

      // Natural blink scheduler
      let blinkVal = 0;
      if (!prefersReducedMotion) {
        if (t > nextBlinkAt) {
          const elapsed = t - nextBlinkAt;
          if (elapsed < 0.19) {
            blinkVal = Math.sin((elapsed / 0.19) * Math.PI);
          } else {
            nextBlinkAt = t + 3.4 + (Math.sin(t * 7.3) * 0.5 + 0.5) * 2.4;
          }
        }
      }

      gl.useProgram(program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(uTex, 0);
      gl.uniform1f(uTime, prefersReducedMotion ? 0 : t);
      gl.uniform1f(uMouthOpen, smoothMouth);
      gl.uniform1f(uMouthWide, smoothWide);
      gl.uniform1f(uBlink, blinkVal);
      gl.uniform1f(uAudioLevel, prefersReducedMotion ? 0 : smoothAudio);
      gl.uniform2f(uRes, displayW, displayH);
      gl.uniform1f(uTexAspect, texAspect);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      if (now - lastBarUpdate > 65) {
        lastBarUpdate = now;
        setBars(metrics.bars);
      }
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      gl.deleteTexture(texture);
      gl.deleteBuffer(buf);
      gl.deleteProgram(program);
    };
  }, [avatarSrc, audioOutput]);

  const statusText =
    callStatus === "connected"
      ? isSpeaking
        ? "Сөйлеп тұр"
        : isThinking
          ? "Ойлануда"
          : "Сізді тыңдап тұр"
      : callStatus === "connecting"
        ? "Байланыс орнатылуда"
        : callStatus === "error"
          ? "Байланыс үзілді"
          : "Қоңырауға дайын";

  return (
    <div className="relative w-full aspect-video rounded-xl overflow-hidden bg-[#0E1621] border border-white/10 shadow-2xl">
      {/* Fallback image always mounted underneath */}
      <img
        src={avatarSrc}
        alt="Сөзмерген — қазақша ЖИ бейнеаватары"
        referrerPolicy="no-referrer"
        className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-300 ${
          webglReady ? "opacity-0" : "opacity-100"
        }`}
      />

      {/* WebGL animated talking avatar canvas */}
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full block"
        aria-label="Сөзмерген сөйлейтін бейнеаватар экраны"
      />

      {/* Top HUD bar inside video frame */}
      <div className="absolute inset-x-0 top-0 p-4 flex items-center justify-between bg-gradient-to-b from-[#0B1117]/80 via-[#0B1117]/35 to-transparent pointer-events-none">
        <div className="flex items-center gap-3">
          {callStatus === "connected" && (
            <span
              className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse shrink-0"
              aria-hidden="true"
            />
          )}
          <div className="flex items-center gap-2 text-xs sm:text-sm font-medium text-slate-100">
            <span>Сөзмерген</span>
            <span aria-hidden="true" className="text-slate-400">
              ·
            </span>
            <span
              className={
                callStatus === "connected"
                  ? "text-[#D4A843]"
                  : callStatus === "error"
                    ? "text-rose-400"
                    : "text-slate-300"
              }
            >
              {statusText}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-4">
          {/* Live audio spectrum bars while speaking */}
          <div
            className="flex items-end gap-0.5 h-4"
            aria-hidden="true"
          >
            {bars.map((val, i) => (
              <span
                key={i}
                className="w-1 rounded-sm bg-[#D4A843] transition-[height] duration-75"
                style={{
                  height: `${Math.max(3, Math.round(val * 16))}px`,
                  opacity: val > 0.05 ? 0.95 : 0.25,
                }}
              />
            ))}
          </div>

          {callStatus === "connected" && (
            <span className="font-mono-tab text-xs sm:text-sm text-slate-200 bg-black/45 px-2.5 py-1 rounded-md border border-white/10">
              {formatDuration(callDurationSeconds)}
            </span>
          )}
        </div>
      </div>

      {/* Ringing / Connecting Overlay */}
      {callStatus === "connecting" && (
        <div className="absolute inset-0 bg-[#0B1117]/45 backdrop-blur-[2px] flex flex-col items-center justify-center gap-3 pointer-events-none">
          <div className="w-16 h-16 rounded-full border-2 border-[#D4A843]/70 flex items-center justify-center bg-[#0B1117]/75">
            <Phone className="w-7 h-7 text-[#D4A843] animate-bounce" />
          </div>
          <p className="text-base font-semibold text-white">
            Сөзмергенмен байланыс орнатылуда...
          </p>
          <p className="text-xs text-slate-300">
            Микрофон мен дыбысты дайындауда
          </p>
        </div>
      )}

      {/* User Self-View PiP when call is active */}
      {(callStatus === "connected" || isCamEnabled) && (
        <div className="absolute right-4 bottom-20 w-28 sm:w-36 aspect-video rounded-lg overflow-hidden bg-[#131C26]/90 border border-white/15 shadow-lg">
          {isCamEnabled && userVideoStream ? (
            <video
              ref={selfVideoRef}
              autoPlay
              muted
              playsInline
              className="w-full h-full object-cover scale-x-[-1]"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-slate-300">
              <span className="text-xs font-medium">Сіз</span>
              {callStatus === "connected" && !isMicMuted && (
                <div className="w-12 h-1 rounded-full bg-slate-700 overflow-hidden">
                  <div
                    className="h-full bg-sky-400 transition-all duration-75"
                    style={{ width: `${Math.min(100, Math.round(micLevel * 100))}%` }}
                  />
                </div>
              )}
            </div>
          )}
          <div className="absolute left-2 bottom-1 text-[11px] font-medium text-white/90 drop-shadow">
            Сіз {isMicMuted ? "· Үнсіз" : ""}
          </div>
        </div>
      )}

      {/* Bottom Scrim: Live Subtitles + Call Control Dock */}
      <div className="absolute inset-x-0 bottom-0 pt-14 pb-4 px-4 bg-gradient-to-t from-[#0B1117]/95 via-[#0B1117]/65 to-transparent flex flex-col items-center gap-3">
        {liveCaption && (
          <div className="max-w-2xl px-4 py-2 rounded-lg bg-black/55 backdrop-blur-sm border border-white/10 text-center">
            <p className="font-serif-kaz text-sm sm:text-base text-slate-50 leading-relaxed line-clamp-2">
              {liveCaption}
            </p>
          </div>
        )}

        {/* Call Controls */}
        <div className="flex items-center gap-2.5 sm:gap-3 bg-[#131C26]/90 backdrop-blur-md px-3 py-2 rounded-xl border border-white/10 shadow-xl">
          <button
            type="button"
            onClick={onToggleMic}
            disabled={callStatus !== "connected"}
            title={isMicMuted ? "Микрофонды қосу" : "Микрофонды өшіру"}
            className={`min-h-[40px] px-3 py-2 rounded-lg flex items-center gap-2 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-[#D4A843] ${
              isMicMuted
                ? "bg-rose-500/20 text-rose-200 border border-rose-400/30 hover:bg-rose-500/30"
                : "bg-white/5 text-slate-100 hover:bg-white/10"
            }`}
          >
            {isMicMuted ? (
              <MicOff className="w-4 h-4" />
            ) : (
              <Mic className="w-4 h-4 text-sky-400" />
            )}
            <span className="hidden sm:inline">
              {isMicMuted ? "Микрофон өшірулі" : "Микрофон"}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleCam}
            title={isCamEnabled ? "Камераны өшіру" : "Камераны қосу"}
            className={`min-h-[40px] px-3 py-2 rounded-lg flex items-center gap-2 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#D4A843] ${
              isCamEnabled
                ? "bg-sky-500/20 text-sky-200 border border-sky-400/30 hover:bg-sky-500/30"
                : "bg-white/5 text-slate-100 hover:bg-white/10"
            }`}
          >
            {isCamEnabled ? (
              <Video className="w-4 h-4 text-sky-400" />
            ) : (
              <VideoOff className="w-4 h-4 text-slate-400" />
            )}
            <span className="hidden sm:inline">Камера</span>
          </button>

          <button
            type="button"
            onClick={onToggleSpeaker}
            title={isSpeakerMuted ? "Дыбысты қосу" : "Дыбысты өшіру"}
            className={`min-h-[40px] px-3 py-2 rounded-lg flex items-center gap-2 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#D4A843] ${
              isSpeakerMuted
                ? "bg-amber-500/20 text-amber-200 border border-amber-400/30"
                : "bg-white/5 text-slate-100 hover:bg-white/10"
            }`}
          >
            {isSpeakerMuted ? (
              <VolumeX className="w-4 h-4 text-amber-400" />
            ) : (
              <Volume2 className="w-4 h-4 text-slate-200" />
            )}
            <span className="hidden sm:inline">
              {isSpeakerMuted ? "Үнсіз" : "Дыбыс"}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleCall}
            className={`min-h-[40px] px-4 sm:px-5 py-2 rounded-lg flex items-center gap-2 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-white ${
              callStatus === "connected" || callStatus === "connecting"
                ? "bg-rose-600 hover:bg-rose-500 text-white"
                : "bg-[#D4A843] hover:bg-[#E0B85A] text-[#0B1117]"
            }`}
          >
            {callStatus === "connected" || callStatus === "connecting" ? (
              <>
                <PhoneOff className="w-4 h-4" />
                <span>Аяқтау</span>
              </>
            ) : (
              <>
                <Phone className="w-4 h-4" />
                <span>Қоңырау шалу</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
