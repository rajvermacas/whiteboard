//! Writes down Hindi speech in Roman letters with TinyASR: 16 kHz mono f32 (little-endian)
//! samples on stdin, the text on stdout. Nothing is translated.
//!
//! Usage: hindi-asr <tinyasr-hi.tzf> <silero_vad.onnx>

mod romanize;

use std::{env, error::Error, fs, io::Read};
use tinyasr::{DEFAULT_BEAM, Files, Models, Transcription};

const RATE: usize = 16_000;
/// Below this a recording may be one quiet word, which is easily missed.
const SHORT: usize = RATE * 2;

fn write(models: &Models, samples: &[f32]) -> Result<String, Box<dyn Error>> {
    let mut run = Transcription::new(models, "hi", DEFAULT_BEAM)?;
    run.push(samples);
    run.finish();
    let mut text = String::new();
    for word in run.flatten() {
        if !word.join && !text.is_empty() {
            text.push(' ');
        }
        text += &word.text;
    }
    Ok(romanize::romanize(&text))
}

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<String> = env::args().skip(1).collect();
    let [asr, vad] = args.as_slice() else {
        return Err("usage: hindi-asr <tinyasr-hi.tzf> <silero_vad.onnx>".into());
    };
    let read = |path: &str| fs::read(path).map_err(|e| format!("{path}: {e}"));
    let (asr, vad) = (read(asr)?, read(vad)?);
    let models = Models::load(Files {
        asr: &asr,
        vad: &vad,
    })?;

    let mut bytes = Vec::new();
    std::io::stdin().read_to_end(&mut bytes)?;
    if bytes.len() % 4 != 0 {
        return Err("the audio is not 32-bit samples".into());
    }
    let samples: Vec<f32> = bytes
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect();

    let mut text = write(&models, &samples)?;
    if text.is_empty() && samples.len() < SHORT {
        // Once more, louder and with silence around it.
        let silence = [0.0; RATE / 2];
        let peak = samples.iter().fold(0.0f32, |peak, s| peak.max(s.abs()));
        let gain = (0.3 / peak.max(0.001)).max(1.0);
        let louder: Vec<f32> = samples.iter().map(|s| s * gain).collect();
        text = write(&models, &[&silence, &louder[..], &silence].concat())?;
    }
    println!("{text}");
    Ok(())
}
