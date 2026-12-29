"use strict";

const path = require("path");
const { spawn } = require("child_process");

// Decode a strictly bounded piece in the viewer. No microphone, system audio,
// arbitrary URL input, cloud transcription or original file leaves the page.
async function audioSegment(video,a,signal,until,fresh) {
  const rate = 16000;
  function encode(samples,start,end,source) {
    const pcm = new Int16Array(samples.length);
    let power = 0;
    for (let i=0;i<samples.length;i++) {
      const f = Math.max(-1,Math.min(1,samples[i]));
      power += f*f;
      pcm[i] = Math.round(f*32767);
    }
    const bytes = new Uint8Array(pcm.buffer);
    let raw = "";
    for (let i=0;i<bytes.length;i+=16000) raw += String.fromCharCode(...bytes.subarray(i,i+16000));
    return {pcm:btoa(raw),start,end,source,rms:Math.round(Math.sqrt(power/samples.length)*100000)/100000};
  }
  async function live() {
    if (typeof video.captureStream !== "function" || video.paused || video.playbackRate !== 1 ||
      Math.abs(video.currentTime-a.start) > .75) return {code:"needs_live_playback"};
    let stream, input, node, audio, timer;
    function close() {
      if (node) { node.onaudioprocess = null; node.disconnect(); }
      input?.disconnect();
      stream?.getTracks().forEach(t => t.stop());
      if (audio && audio.state !== "closed") void audio.close().catch(() => {});
      clearTimeout(timer);
    }
    signal.addEventListener("abort",close,{once:true});
    try {
      stream = video.captureStream();
      const track = stream.getAudioTracks()[0];
      if (!track || track.muted) return {code:"audio_restricted"};
      audio = new AudioContext({sampleRate:rate});
      if (audio.state !== "running") {
        void audio.resume().catch(() => {});
        if (!await until(() => audio.state === "running" || video.paused || video.currentTime >= a.end)) return {code:"playback_denied"};
      }
      if (audio.state !== "running" || !fresh() || video.paused || video.currentTime >= a.end) return {code:"playback_denied"};
      input = audio.createMediaStreamSource(stream);
      node = audio.createScriptProcessor(2048,1,1);
      const start = video.currentTime, chunks = [];
      let size = 0, drift = false;
      node.onaudioprocess = e => {
        if (signal.aborted || video.paused || drift || video.seeking || track.muted || !fresh() || video.playbackRate !== 1 ||
            Math.abs(video.currentTime-start-size/rate) > .6) { drift = true; return; }
        const part = e.inputBuffer.getChannelData(0).slice();
        chunks.push(part); size += part.length;
      };
      input.connect(node); node.connect(audio.destination);
      if (!await until(() => drift || video.paused || video.currentTime >= a.end || size >= 45*rate) || drift || size < .2*rate)
        return {code:"audio_discontinuous"};
      const end = Math.min(start+size/rate,video.currentTime,a.end);
      const samples = new Float32Array(size);
      let at = 0;
      for (const part of chunks) { samples.set(part,at); at += part.length; }
      return encode(samples.subarray(0,Math.round((end-start)*rate)),start,end,"live_player_clock");
    } catch (_) { return {code:"audio_restricted"}; }
    finally { signal.removeEventListener("abort",close); close(); }
  }
  const url = video.currentSrc;
  if (!url || video.readyState < 1 || !fresh()) return {code:"audio_restricted"};
  if (!Number.isFinite(video.duration) || video.duration > 240 || !/^https?:/.test(url) || new URL(url).origin !== location.origin)
    return live();
  const max = 32*1024*1024;
  try {
    const response = await fetch(url,{mode:"same-origin",credentials:"same-origin",redirect:"error",signal,referrerPolicy:"no-referrer"});
    if (!response.ok || !response.body || !/^(?:audio|video)\//i.test(response.headers.get("content-type") || ""))
      return {code:"audio_restricted"};
    const reader = response.body.getReader(), blocks = [];
    if (Number(response.headers.get("content-length")) > max) { await reader.cancel(); return live(); }
    let n = 0;
    while (!signal.aborted && fresh()) {
      const {value,done} = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > max) { await reader.cancel(); return live(); }
      blocks.push(value);
    }
    if (!n || !fresh() || signal.aborted) return {code:"audio_restricted"};
    const buf = new Uint8Array(n);
    let off = 0;
    for (const b of blocks) { buf.set(b,off); off += b.byteLength; }
    const offline = new OfflineAudioContext(1,rate,rate);
    const decoded = await offline.decodeAudioData(buf.buffer);
    if (Math.abs(decoded.duration-video.duration) > 1.5 || !fresh() || signal.aborted) return {code:"audio_discontinuous"};
    const first = Math.round(a.start*rate), last = Math.min(Math.round(a.end*rate),decoded.length);
    if (first >= last || last-first > rate*45) return {code:"out_of_range"};
    const mix = new Float32Array(last-first);
    for (let c=0;c<decoded.numberOfChannels;c++) {
      const samples = decoded.getChannelData(c);
      for (let i=first;i<last;i++) mix[i-first] += samples[i]/decoded.numberOfChannels;
    }
    return encode(mix,first/rate,last/rate,"decoded_samples");
  } catch (_) { return {code:signal.aborted ? "network_timeout" : "audio_restricted"}; }
}

function wavFromSegment(data) {
  if (typeof data !== "string" || data.length > 1920004 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  const pcm = Buffer.from(data,"base64");
  if (pcm.length < 2 || pcm.length % 2 || pcm.length > 1440000) return null;
  const h = Buffer.alloc(44);
  h.write("RIFF",0); h.writeUInt32LE(36+pcm.length,4); h.write("WAVEfmt ",8); h.writeUInt32LE(16,16);
  h.writeUInt16LE(1,20); h.writeUInt16LE(1,22); h.writeUInt32LE(16000,24); h.writeUInt32LE(32000,28);
  h.writeUInt16LE(2,32); h.writeUInt16LE(16,34); h.write("data",36); h.writeUInt32LE(pcm.length,40);
  return Buffer.concat([h,pcm]);
}

// Fixed offline recognizer. No data is interpolated into executable code.
// WAV bytes are piped via stdin and never saved in settings or a temp file.
const recognizer = [
  "$ErrorActionPreference='Stop'",
  "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
  "Add-Type -AssemblyName System.Speech",
  "$list=[System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()",
  "$lang=$env:ASTRONOTE_LANGUAGE",
  "$pick=$list | Where-Object {$_.Culture.Name -eq $lang} | Select-Object -First 1",
  "if(!$lang){$pick=$list | Select-Object -First 1}",
  "$stream=[IO.MemoryStream]::new()",
  "[Console]::OpenStandardInput().CopyTo($stream)",
  "$stream.Position=0",
  "if(!$pick){[Console]::WriteLine((@{languages=@($list | ForEach-Object {$_.Culture.Name})} | ConvertTo-Json -Compress));exit 0}",
  "$engine=[System.Speech.Recognition.SpeechRecognitionEngine]::new($pick)",
  "try {",
  " $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())",
  " $engine.SetInputToWaveStream($stream)",
  " $rows=@()",
  " $null=Register-ObjectEvent -InputObject $engine -EventName SpeechRecognized -SourceIdentifier asrResult",
  " $null=Register-ObjectEvent -InputObject $engine -EventName RecognizeCompleted -SourceIdentifier asrDone",
  " $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)",
  " $done=Wait-Event -SourceIdentifier asrDone -Timeout 40",
  " if(!$done -or $done.SourceEventArgs.Error){exit 1}",
  " foreach($e in @(Get-Event -SourceIdentifier asrResult -ErrorAction SilentlyContinue | Select-Object -First 100)){",
  "   $r=$e.SourceEventArgs.Result",
  "   $rows+=@{start=$r.Audio.AudioPosition.TotalSeconds;duration=$r.Audio.Duration.TotalSeconds;text=$r.Text;confidence=$r.Confidence}",
  " }",
  " [Console]::WriteLine((@{language=$pick.Culture.Name;results=$rows} | ConvertTo-Json -Depth 4 -Compress))",
  "} finally { $engine.Dispose();$stream.Dispose() }"
].join("\n");

function recognizeSpeech(wave,language,signal) {
  if (process.platform !== "win32" || !wave || !wave.length || signal.aborted ||
      language && !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/.test(language)) return Promise.resolve({code:"speech_unavailable"});
  return new Promise(resolve => {
    let stdout = "", child, settled = false;
    const timer = setTimeout(() => finish({code:"speech_timeout"}),45000);
    const stop = () => finish({code:"stopped"});
    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort",stop);
      if (child && child.exitCode === null && !child.signalCode) {
        // Never return audio, raw errors or late recognition on cancellation.
        let sent;
        try { sent = child.kill(); } catch (_) { sent = false; }
        if (!sent) result = {code:result.code || "speech_unavailable",cleanup:"unconfirmed"};
      }
      stdout = "";
      resolve(result);
    }
    try {
      const exe = path.join(process.env.SystemRoot || "C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe");
      const env = {ASTRONOTE_LANGUAGE:language || ""};
      for (const key of ["SystemRoot","WINDIR","TEMP","TMP","USERPROFILE","LOCALAPPDATA","APPDATA","ProgramData","ProgramFiles","SystemDrive"]) {
        if (process.env[key]) env[key] = process.env[key];
      }
      child = spawn(exe,["-NoLogo","-NoProfile","-NonInteractive","-Command",recognizer],{
        windowsHide:true,shell:false,stdio:["pipe","pipe","ignore"],env
      });
      signal.addEventListener("abort",stop,{once:true});
      child.once("error",() => finish({code:"speech_unavailable"}));
      child.stdin.on("error",() => finish({code:"speech_unavailable"}));
      child.stdout.on("error",() => finish({code:"speech_unavailable"}));
      child.stdout.setEncoding("utf8");
      child.stdout.on("data",chunk => {
        if (settled) return;
        stdout += chunk;
        if (stdout.length > 48000) finish({code:"speech_unavailable"});
      });
      child.once("close",code => {
        if (settled) return;
        if (code === 0) {
          try {
            const data = JSON.parse(stdout.trim());
            if (Array.isArray(data.results)) return finish(data);
            if (Array.isArray(data.languages)) return finish({code:"speech_language",languages:data.languages});
          } catch (_) {
            return finish({code:"speech_unavailable",reason:"invalid_response"});
          }
          return finish({code:"speech_unavailable",reason:"invalid_response"});
        }
        finish({code:"speech_unavailable"});
      });
      child.stdin.end(wave);
    } catch (_) { finish({code:"speech_unavailable"}); }
  });
}

module.exports = { audioSegment, wavFromSegment, recognizeSpeech };
