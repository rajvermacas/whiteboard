//! Writes Hindi the way people type it in English letters: "ठीक कर दो" becomes
//! "theek kar do". Text that is already in English letters stays as it is.

/// Spelled by habit rather than by rule.
const USUAL: &[(&str, &str)] = &[
    ("में", "mein"),
    ("मैं", "main"),
    ("नहीं", "nahi"),
    ("यह", "yeh"),
    ("वह", "woh"),
    ("हूँ", "hoon"),
    ("हूं", "hoon"),
];

fn is_devanagari(c: char) -> bool {
    matches!(c, '\u{0900}'..='\u{097F}') && !matches!(c, '।' | '॥')
}

pub fn romanize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut word = String::new();
    for c in text.chars().chain(['\0']) {
        if is_devanagari(c) {
            word.push(c);
            continue;
        }
        if !word.is_empty() {
            out += &romanize_word(&word);
            word.clear();
        }
        match c {
            '\0' => {}
            '।' | '॥' => out.push('.'),
            c => out.push(c),
        }
    }
    out
}

fn consonant(c: char) -> Option<&'static str> {
    Some(match c {
        'क' | '\u{0958}' => "k",
        'ख' | '\u{0959}' => "kh",
        'ग' | '\u{095A}' => "g",
        'घ' => "gh",
        'च' => "ch",
        'छ' => "chh",
        'ज' => "j",
        'झ' => "jh",
        'ट' | 'त' => "t",
        'ठ' | 'थ' => "th",
        'ड' | 'द' => "d",
        'ढ' | 'ध' => "dh",
        'ङ' | 'ञ' | 'ण' | 'न' => "n",
        'प' => "p",
        'फ' => "ph",
        'ब' => "b",
        'भ' => "bh",
        'म' => "m",
        'य' | '\u{095F}' => "y",
        'र' | '\u{095C}' => "r",
        '\u{095D}' => "rh",
        'ल' | 'ळ' => "l",
        'व' => "v",
        'श' | 'ष' => "sh",
        'स' => "s",
        'ह' => "h",
        '\u{095B}' => "z",
        '\u{095E}' => "f",
        _ => return None,
    })
}

fn vowel(c: char) -> Option<&'static str> {
    Some(match c {
        'अ' => "a",
        'आ' | 'ा' => "aa",
        'इ' | 'ि' => "i",
        'ई' | 'ी' => "ee",
        'उ' | 'ु' => "u",
        'ऊ' | 'ू' => "oo",
        'ऋ' | 'ृ' => "ri",
        'ए' | 'े' | 'ऍ' | 'ॅ' => "e",
        'ऐ' | 'ै' => "ai",
        'ओ' | 'ो' | 'ऑ' | 'ॉ' => "o",
        'औ' | 'ौ' => "au",
        _ => return None,
    })
}

/// One letter group. An empty vowel means none follows, and `is_implied` marks
/// the "a" that Hindi doesn't write and often doesn't say.
struct Sound {
    consonant: &'static str,
    vowel: &'static str,
    is_implied: bool,
    is_nasal: bool,
}

fn sounds(word: &str) -> Vec<Sound> {
    let mut out: Vec<Sound> = Vec::new();
    for c in word.chars() {
        let last = out.last_mut();
        if let Some(consonant) = consonant(c) {
            out.push(Sound {
                consonant,
                vowel: "a",
                is_implied: true,
                is_nasal: false,
            });
        } else if let Some(vowel) = vowel(c) {
            match last {
                Some(s) if s.is_implied && !matches!(c, 'अ'..='औ') => {
                    s.vowel = vowel;
                    s.is_implied = false;
                }
                _ => out.push(Sound {
                    consonant: "",
                    vowel,
                    is_implied: false,
                    is_nasal: false,
                }),
            }
        } else if let Some(s) = last {
            match c {
                '्' => (s.vowel, s.is_implied) = ("", false),
                'ं' | 'ँ' => s.is_nasal = true,
                // The dot that turns one consonant into another.
                '\u{093C}' => {
                    s.consonant = match s.consonant {
                        "j" => "z",
                        "ph" => "f",
                        "d" => "r",
                        "dh" => "rh",
                        same => same,
                    }
                }
                _ => {}
            }
        }
    }
    out
}

fn romanize_word(word: &str) -> String {
    if let Some((_, usual)) = USUAL.iter().find(|(hindi, _)| *hindi == word) {
        return (*usual).to_owned();
    }
    if let Some(digits) = word
        .chars()
        .map(|c| matches!(c, '०'..='९').then(|| char::from(b'0' + (c as u32 - '०' as u32) as u8)))
        .collect()
    {
        return digits;
    }
    let mut sounds = sounds(word);
    let end = sounds.len().saturating_sub(1);
    // The implied "a" is silent at the end of a word, as in "kar", and between
    // two syllables that have vowels, as in "galti".
    for i in (1..sounds.len()).rev() {
        let s = &sounds[i];
        let follows_vowel = !sounds[i - 1].vowel.is_empty();
        let precedes_vowel = i < end && !sounds[i + 1].vowel.is_empty();
        let ends_cluster = !follows_vowel && matches!(s.consonant, "r" | "y" | "v");
        let is_silent = if i == end {
            !ends_cluster
        } else {
            follows_vowel && precedes_vowel && !sounds[i + 1].consonant.is_empty()
        };
        if s.is_implied && !s.is_nasal && is_silent {
            sounds[i].vowel = "";
        }
    }
    // Long vowels are doubled only in words like "kaam" and "theek".
    let vowels = sounds.iter().filter(|s| !s.vowel.is_empty()).count();
    let is_closed = sounds.last().is_some_and(|s| s.vowel.is_empty());
    let is_doubled = (vowels == 1 && is_closed) || word == "आ";

    let mut out = String::new();
    for (i, s) in sounds.iter().enumerate() {
        out += match s.consonant {
            "v" if i == 0 => "w",
            same => same,
        };
        out += match s.vowel {
            "aa" if !is_doubled => "a",
            "ee" if !is_doubled => "i",
            "oo" if !is_doubled => "u",
            "e" if s.is_nasal && i == end => "ei",
            same => same,
        };
        if s.is_nasal {
            let next = sounds.get(i + 1).map_or("", |s| s.consonant);
            out += if next.starts_with(['p', 'b', 'm']) {
                "m"
            } else {
                "n"
            };
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::romanize;

    #[test]
    fn hindi_is_spelled_as_people_type_it() {
        for (hindi, roman) in [
            ("इसे ठीक कर दो।", "ise theek kar do."),
            ("इस कोड में एक गलती है", "is kod mein ek galti hai"),
            (
                "मुझे कल सुबह दस बजे याद दिलाना",
                "mujhe kal subah das baje yaad dilana",
            ),
            (
                "क्या तुम्हें मेरी बात समझ में आ रही है?",
                "kya tumhein meri baat samajh mein aa rahi hai?",
            ),
            ("मैं यह काम नहीं करूँगा", "main yeh kaam nahi karunga"),
            ("वापस ज़रूर लड़का मित्र दोस्त", "wapas zarur larka mitra dost"),
            ("हिंदी लंबा कंप्यूटर", "hindi lamba kampyutar"),
            ("१० बजे", "10 baje"),
            ("कोई गाओ हुआ", "koi gao hua"),
        ] {
            assert_eq!(romanize(hindi), roman);
        }
    }

    #[test]
    fn english_is_left_alone() {
        let mixed = "Login page में bug है, उसको fix कर दो.";
        assert_eq!(romanize(mixed), "Login page mein bug hai, usko fix kar do.");
        assert_eq!(romanize("It's done – 100%."), "It's done – 100%.");
    }
}
