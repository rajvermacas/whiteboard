// Hindi dictation: the browser records, and the hindi-asr helper (TinyASR's Hindi model, built by hindi-asr/setup.sh)
// writes down what was said, in Roman letters and never translated. Nothing stands in for it when it fails.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const DIR = path.join(__dirname, 'hindi-asr');
const BIN = path.join(DIR, 'target/release/hindi-asr');
const MODELS = ['hi-mr-ur.tzf', 'silero_vad.onnx'].map(f => path.join(DIR, 'models', f));

// pcm: a Buffer of 16 kHz mono 32-bit float samples
function transcribe(pcm, timeout = 60000) {
  if ([BIN, ...MODELS].some(f => !fs.existsSync(f))) return Promise.reject(new Error('Hindi dictation is not set up: run hindi-asr/setup.sh once'));
  return new Promise((resolve, reject) => {
    const p = spawn(BIN, MODELS, { timeout });
    let out = '', err = '';
    p.stdout.setEncoding('utf8').on('data', d => { out += d; });
    p.stderr.setEncoding('utf8').on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', (code, signal) => code === 0 ? resolve(out.trim()) : reject(new Error('Hindi dictation failed: ' + (err.trim() || signal || 'exit ' + code))));
    p.stdin.on('error', () => {});   // it ended before reading everything: 'close' says why
    p.stdin.end(pcm);
  });
}

module.exports = { transcribe };
