// Hindi dictation (⚙ → I speak → Hindi): the browser records the microphone, and the server writes the speech down in
// Roman letters with TinyASR (hindi.js). Hex is not involved. One of these is made for each hold; dictate.js drives it.
const HINDI_RATE = 16000, HINDI_MIN_MS = 300;   // a shorter hold is a tap: too short to say or to decode anything
function hindiDictation() {
  let stream = null, rec = null, since = 0;
  const chunks = [];
  const release = () => stream.getTracks().forEach(t => t.stop());
  const finish = () => new Promise((resolve, reject) => {
    rec.onstop = () => { release(); resolve(); };
    rec.onerror = e => { release(); reject(e.error || new Error('The microphone recording failed')); };
    rec.stop();
  });
  return {
    async start() {
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
      catch (e) { throw new Error(e.name === 'NotAllowedError' ? 'The browser may not use the microphone: allow it for this page' : 'No microphone: ' + e.message); }
      try {
        rec = new MediaRecorder(stream);
        rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
        rec.start(); since = performance.now();
      } catch (e) { release(); throw e; }
    },
    async stop() {
      const held = performance.now() - since;
      if (rec.state === 'inactive') { release(); throw new Error('The microphone stopped while you were speaking'); }
      await finish();
      if (held < HINDI_MIN_MS) return { text: '' };
      // decoding with a context of this rate also resamples to it
      const audio = await new OfflineAudioContext(1, 1, HINDI_RATE).decodeAudioData(await new Blob(chunks, { type: rec.mimeType }).arrayBuffer());
      const pcm = audio.getChannelData(0).slice();
      for (let c = 1; c < audio.numberOfChannels; c++) audio.getChannelData(c).forEach((s, i) => { pcm[i] += s; });
      if (audio.numberOfChannels > 1) pcm.forEach((s, i) => { pcm[i] = s / audio.numberOfChannels; });
      return dictationPost('hindi', new Blob([pcm], { type: 'application/octet-stream' }));
    },
    async cancel() { if (rec.state !== 'inactive') await finish(); else release(); },
  };
}
